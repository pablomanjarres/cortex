import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import test, { type TestContext } from 'node:test'
import { handleDesktopPeerRequest } from '../electron/desktop-peer-http.ts'
import { peerMedia, peerOrigin, syncMedia, syncRecords, validKey, validMedia, type Baseline, type DesktopStore, type Pass } from '../electron/desktop-sync.ts'

/** One desktop's records and media, with a revision that changes on every write. */
function desktop(records: Record<string, unknown>, media: Record<string, string> = {}) {
  const rows = new Map(Object.entries(records).map(([key, value]) => [key, { value, rev: '1' }]))
  const files = new Map(Object.entries(media))
  const set = (key: string, value: unknown) => { rows.set(key, { value, rev: String(Number(rows.get(key)?.rev ?? 0) + 1) }) }
  const save = async (key: string, value: unknown, rev: string | null) => {
    if ((rows.get(key)?.rev ?? null) !== rev) return false
    set(key, value)
    return true
  }
  const store: DesktopStore = {
    records: {
      keys: () => [...rows.keys()],
      read: async key => ({ text: rows.has(key) ? JSON.stringify(rows.get(key)!.value) : null, rev: rows.get(key)?.rev ?? null }),
      save,
    },
    media: {
      list: async () => [...files.keys()],
      read: async id => Buffer.from(files.get(id)!),
      save: async (id, bytes) => { files.set(id, bytes.toString()) },
    },
  }
  return { rows, files, set, save, store, get: (key: string) => rows.get(key)?.value }
}
type Desktop = ReturnType<typeof desktop>

const readBody = async (req: http.IncomingMessage) => {
  let body = ''
  for await (const chunk of req) body += chunk
  return body
}

async function listen(t: TestContext, handler: http.RequestListener) {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  t.after(() => server.close())
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

/** The other desktop, answering the routes sync uses. An older build only has the plain data routes. */
const serve = (t: TestContext, other: Desktop, build = { older: false }) => listen(t, async (req, res) => {
  const url = new URL(req.url!, 'http://peer')
  const json = (value: unknown) => { res.end(JSON.stringify(value)) }
  if (!build.older && await handleDesktopPeerRequest(req, res, url, {
    readBody,
    save: async (key, data, rev) => await other.save(key, data, rev) ? { ok: true } : { ok: false, conflict: true },
    listMedia: async () => [...other.files.keys()],
  })) return
  if (url.pathname === '/api/data/keys') return json([...other.rows.keys()])
  if (url.pathname === '/api/data/batch') {
    const keys = url.searchParams.get('keys')!.split(',')
    return json({
      values: Object.fromEntries(keys.map(key => [key, other.get(key) ?? null])),
      revs: Object.fromEntries(keys.map(key => [key, other.rows.get(key)?.rev ?? null])),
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
    other.files.set(id, Buffer.from(base64, 'base64').toString())
    return json(true)
  }
  if (url.pathname === '/api/media') return json('data:image/png;base64,' + Buffer.from(other.files.get(url.searchParams.get('id')!)!).toString('base64'))
  res.setHeader('Content-Type', 'text/html')
  res.end('<!doctype html>')
})

/** A desktop paired with the one at `origin`, syncing the way the tray does. */
function pair(origin: string, here: Desktop) {
  const state: Baseline = { peer: 'mac', hashes: {}, values: {}, media: [], conflicts: [] }
  const sync = async (choices?: Pass['choices']) => {
    const media = await peerMedia(origin)
    await syncRecords(origin, here.store.records, state, { full: true, choices, older: !media })
    if (media) await syncMedia(origin, media, here.store.media, state)
  }
  return { state, sync }
}

test('only the paired online peer can supply an address', () => {
  const peer = { ID: 'device', Online: true, TailscaleIPs: ['100.64.1.2'] }
  assert.equal(peerOrigin([peer], 'device'), 'http://100.64.1.2:3456')
  assert.equal(peerOrigin([peer], 'other'), null)
  assert.equal(peerOrigin([{ ...peer, Online: false }], 'device'), null)
  assert.equal(peerOrigin([{ ...peer, TailscaleIPs: ['192.168.1.1'] }], 'device'), null)
  assert.equal(validKey('../notes'), false)
  assert.equal(validKey('cortex-habits 2'), false)
  assert.equal(validKey('cortex-habits'), true)
  assert.equal(validMedia('.DS_Store'), false)
  assert.equal(validMedia('cap-1-0.png'), true)
})

test('edits made apart reach both desktops, work timer included', async t => {
  const mac = desktop({ 'cortex-goals': [{ id: 1, done: false }], 'cortex-project-time': { sessions: [] }, 'cortex-books': ['a'] })
  const laptop = desktop({})
  const { state, sync } = pair(await serve(t, mac), laptop)
  await sync()
  assert.deepEqual(laptop.get('cortex-goals'), [{ id: 1, done: false }])

  // The Mac is off for a while. Both sides change, some of it in the same record.
  laptop.set('cortex-project-time', { sessions: [{ id: 's1' }] })
  laptop.set('cortex-goals', [{ id: 1, done: true }])
  laptop.set('cortex-thoughts', ['new here'])
  mac.set('cortex-goals', [{ id: 2, done: false }, { id: 1, done: false }])
  mac.set('cortex-books', ['a', 'b'])
  await sync()
  for (const side of [mac, laptop]) {
    assert.deepEqual(side.get('cortex-project-time'), { sessions: [{ id: 's1' }] })
    assert.deepEqual(side.get('cortex-goals'), [{ id: 2, done: false }, { id: 1, done: true }])
    assert.deepEqual(side.get('cortex-thoughts'), ['new here'])
    assert.deepEqual(side.get('cortex-books'), ['a', 'b'])
  }
  assert.deepEqual(state.conflicts, [])
})

test('a real conflict keeps both copies until someone picks one', async t => {
  const mac = desktop({ 'cortex-note': 'old', 'cortex-plan': 'old' }), laptop = desktop({})
  const { state, sync } = pair(await serve(t, mac), laptop)
  await sync()
  for (const key of ['cortex-note', 'cortex-plan']) { mac.set(key, 'mac'); laptop.set(key, 'laptop') }
  await sync()
  assert.deepEqual(state.conflicts.sort(), ['cortex-note', 'cortex-plan'])
  assert.deepEqual([mac.get('cortex-note'), laptop.get('cortex-note')], ['mac', 'laptop'])
  await sync({ 'cortex-note': 'here', 'cortex-plan': 'there' })
  assert.deepEqual(state.conflicts, [])
  assert.deepEqual([mac.get('cortex-note'), laptop.get('cortex-note')], ['laptop', 'laptop'])
  assert.deepEqual([mac.get('cortex-plan'), laptop.get('cortex-plan')], ['mac', 'mac'])
})

test('new media copies both ways and deleted media does not come back', async t => {
  const mac = desktop({ 'cortex-goals': [] }, { 'cap-1.png': 'one', 'mat-2.pdf': 'two' })
  const laptop = desktop({}, { 'cap-3.png': 'three', '.hidden': 'x' })
  const { sync } = pair(await serve(t, mac), laptop)
  await sync()
  assert.deepEqual([...mac.files.keys()].sort(), ['cap-1.png', 'cap-3.png', 'mat-2.pdf'])
  assert.equal(laptop.files.get('mat-2.pdf'), 'two')
  assert.equal(mac.files.get('cap-3.png'), 'three')
  mac.files.delete('cap-1.png')
  laptop.files.delete('mat-2.pdf')
  await sync()
  assert.equal(mac.files.has('cap-1.png'), false)
  assert.equal(laptop.files.has('mat-2.pdf'), false)
})

test('an older build still gets ordinary records, and the rest once it is updated', async t => {
  const mac = desktop({ 'cortex-goals': ['a'], 'cortex-project-time': { sessions: [] } }), laptop = desktop({})
  const build = { older: true }
  const { state, sync } = pair(await serve(t, mac, build), laptop)
  await sync()
  laptop.set('cortex-goals', ['a', 'b'])
  laptop.set('cortex-project-time', { sessions: [{ id: 's1' }] })
  laptop.files.set('cap-1.png', 'one')
  await sync()
  assert.deepEqual(mac.get('cortex-goals'), ['a', 'b'])
  assert.deepEqual(mac.get('cortex-project-time'), { sessions: [] })
  assert.deepEqual(state.conflicts, [])
  build.older = false
  await sync()
  assert.deepEqual(mac.get('cortex-project-time'), { sessions: [{ id: 's1' }] })
  assert.equal(mac.files.get('cap-1.png'), 'one')
})

test('a peer that disappears stops the pass without touching local records', async t => {
  const laptop = desktop({ 'cortex-goals': ['mine'] })
  const { state, sync } = pair(await listen(t, (_req, res) => { res.destroy() }), laptop)
  const before = structuredClone(state)
  await assert.rejects(sync())
  assert.deepEqual(laptop.get('cortex-goals'), ['mine'])
  assert.deepEqual(state, before)
})

test('web pages and incomplete writes cannot reach managed records', async t => {
  const mac = desktop({ 'cortex-project-time': { sessions: [] } })
  const origin = await serve(t, mac)
  const post = (body: unknown, headers: Record<string, string> = {}) =>
    fetch(origin + '/api/desktop-sync/record', { method: 'POST', headers, body: JSON.stringify(body) })
  const write = { key: 'cortex-project-time', data: { sessions: ['x'] }, baseRev: '1' }
  assert.equal((await post(write, { Origin: 'https://example.com' })).status, 403)
  assert.equal((await post({ key: write.key, data: write.data })).status, 400)
  assert.equal((await post({ ...write, baseRev: '9' })).status, 409)
  assert.equal((await fetch(origin + '/api/desktop-sync/other')).status, 404)
  assert.deepEqual(mac.get('cortex-project-time'), { sessions: [] })
  assert.equal((await post(write)).status, 200)
})
