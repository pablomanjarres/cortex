// Two desktops for the sync tests: records and media in memory, and a real local server for the other one.
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import type { TestContext } from 'node:test'
import { handleDesktopPeerRequest } from '../electron/desktop-peer-http.ts'
import { peerMedia, syncMedia, syncRecords, type Baseline, type DesktopStore, type Pass } from '../electron/desktop-sync.ts'

/** One desktop's records and media, with a revision that changes on every write. */
export function desktop(records: Record<string, unknown>, media: Record<string, string> = {}) {
  const rows = new Map(Object.entries(records).map(([key, value]) => [key, { value, rev: '1' }]))
  const files = new Map(Object.entries(media))
  const damaged = new Set<string>()
  const set = (key: string, value: unknown) => { rows.set(key, { value, rev: String(Number(rows.get(key)?.rev ?? 0) + 1) }) }
  const save = async (key: string, value: unknown, rev: string | null) => {
    if ((rows.get(key)?.rev ?? null) !== rev) return false
    set(key, value)
    return true
  }
  const store: DesktopStore = {
    records: {
      keys: () => [...rows.keys()],
      read: async key => ({ text: rows.has(key) ? JSON.stringify(rows.get(key)!.value) : null, rev: rows.get(key)?.rev ?? null, recovered: damaged.has(key) }),
      save,
    },
    media: {
      list: async () => [...files.keys()],
      read: async id => Buffer.from(files.get(id)!),
      save: async (id, bytes) => { files.set(id, bytes.toString()) },
    },
  }
  return { rows, files, damaged, set, save, store, get: (key: string) => rows.get(key)?.value }
}
type Desktop = ReturnType<typeof desktop>

const readBody = async (req: http.IncomingMessage) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return body
}

export async function listen(t: TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  t.after(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** The other desktop, answering the routes sync uses. An older build only has the plain data routes. */
export const serve = (t: TestContext, other: Desktop, build: { older?: boolean; stranger?: boolean; lost?: string } = {}) => listen(t, async (req, res) => {
  const url = new URL(req.url!, 'http://peer')
  const json = (value: unknown) => { res.end(JSON.stringify(value)) }
  if (!build.older && await handleDesktopPeerRequest(req, res, url, {
    readBody,
    isPaired: () => !build.stranger,
    save: async (key, data, rev) => {
      if (key === build.lost) res.destroy()
      return key !== build.lost && await other.save(key, data, rev) ? { ok: true } : { ok: false, conflict: true }
    },
    listMedia: async () => [...other.files.keys()],
  })) return
  if (url.pathname === '/api/data/keys') return json([...other.rows.keys()])
  if (url.pathname === '/api/data/batch') {
    const keys = url.searchParams.get('keys')!.split(',')
    return json({
      values: Object.fromEntries(keys.map(key => [key, other.get(key) ?? null])),
      revs: Object.fromEntries(keys.map(key => [key, other.rows.get(key)?.rev ?? null])),
      recovered: keys.filter(key => other.damaged.has(key)),
    })
  }
  if (url.pathname === '/api/data') {
    const { key, data, baseRev } = JSON.parse(await readBody(req))
    if (key !== 'cortex-project-time') return json({ ok: await other.save(key, data, baseRev) })
    res.statusCode = 403
    return json({ error: 'managed key' })
  }
  if (url.pathname === '/api/media' && req.method === 'POST') {
    const { id, base64 } = JSON.parse(await readBody(req))
    if (!base64) { res.statusCode = 400; return res.end('Missing id or base64') }
    other.files.set(id, Buffer.from(base64, 'base64').toString())
    return json(true)
  }
  if (url.pathname === '/api/media') return json('data:image/png;base64,' + Buffer.from(other.files.get(url.searchParams.get('id')!)!).toString('base64'))
  res.setHeader('Content-Type', 'text/html')
  res.end('<!doctype html>')
})

/** A desktop paired with the one at `origin`, syncing the way the tray does. */
export function pair(origin: string, here: Desktop) {
  const state: Baseline = { peer: 'mac', hashes: {}, values: {}, media: [], conflicts: [] }
  const failed = new Set<string>()
  const sync = async (choices?: Pass['choices']) => {
    const media = await peerMedia(origin)
    await syncRecords(origin, here.store.records, state, { full: true, choices, older: !media })
    if (media) await syncMedia(origin, media, here.store.media, state, failed)
  }
  return { state, failed, sync }
}
