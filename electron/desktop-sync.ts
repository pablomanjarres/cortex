import { execFile } from 'node:child_process'
import { isIPv4 } from 'node:net'
import path from 'node:path'
import { promisify } from 'node:util'
import { decide, digest } from './desktop-merge.js'

interface Peer { ID: string; Online: boolean; TailscaleIPs: string[] }
export function peerOrigin(peers: Peer[], id: string): string | null {
  const peer = peers.find(p => p.ID === id && id && p.Online)
  const ip = peer?.TailscaleIPs.find(address => {
    const [first, second] = address.split('.').map(Number)
    return isIPv4(address) && first === 100 && second >= 64 && second <= 127
  })
  return ip ? 'http://' + ip + ':3456' : null
}

export async function resolvePeer(id: string) {
  const cli = path.join(process.env.ProgramFiles!, 'Tailscale', 'tailscale.exe')
  const { stdout } = await promisify(execFile)(cli, ['status', '--json'], { windowsHide: true, timeout: 5000 })
  const status = JSON.parse(stdout)
  if (status.BackendState !== 'Running') return null
  return peerOrigin(Object.values(status.Peer ?? {}), id)
}

export const validKey = (key: string) => /^(cortex-[a-zA-Z0-9_.-]{1,193}|finances)$/.test(key)
  // Each desktop scans its own Projects folder into this one.
  && key !== 'cortex-cache-projects' && !key.startsWith('cortex-backup') && !key.includes('.bak') && !key.includes('.tmp')
export const validMedia = (id: unknown): id is string => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,199}$/.test(id)

// Large records only the other desktop rebuilds: copied on full passes, never kept for merging.
const bulky = new Set(['cortex-cloud-costs', 'cortex-founder-research'])

export interface Baseline {
  peer: string
  /** Digest of the last value both sides accepted, per record. */
  hashes: Record<string, string>
  /** That value itself, so two edits of one record can be merged. */
  values: Record<string, unknown>
  /** Media both sides have held. One that is missing later was deleted and is not copied again. */
  media: string[]
  conflicts: string[]
}
export type Choice = 'here' | 'there'
export interface Pass {
  /** Copy the bulky records too. */
  full: boolean
  /** The copy someone picked for a record that changed on both sides. */
  choices?: Record<string, Choice>
  /** The other desktop runs a build from before the routes in desktop-peer-http. */
  older?: boolean
}

interface RecordStore {
  keys(): string[]
  /** `recovered` marks an older backup standing in for a file that could not be read. */
  read(key: string): Promise<{ text: string | null; rev: string | null; recovered?: boolean }>
  save(key: string, data: unknown, rev: string | null): Promise<boolean>
}
interface MediaStore {
  list(): Promise<string[]>
  read(id: string): Promise<Buffer>
  save(id: string, bytes: Buffer): Promise<void>
}
export interface DesktopStore { records: RecordStore; media: MediaStore }

async function open(url: string, body?: unknown, timeout = 20_000) {
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(timeout),
    ...(body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  })
  // 403 and 409 are answers: the record is managed there, or it changed there first.
  if (!response.ok && response.status !== 403 && response.status !== 409) throw Object.assign(new Error('Desktop sync HTTP ' + response.status), { code: 'HTTP' })
  return response
}
const request = async (...args: Parameters<typeof open>) => (await open(...args)).json()

/** Media ids at the peer. Null when it has no desktop sync routes yet, or is not paired back. */
export async function peerMedia(origin: string): Promise<string[] | null> {
  const response = await open(origin + '/api/desktop-sync/media')
  // An unknown route answers with the dashboard page.
  return response.ok && response.headers.get('content-type')?.includes('json') ? (await response.json()).filter(validMedia) : null
}

// Never use one machine's file timestamp as the other machine's revision.
export async function syncRecords(origin: string, store: RecordStore, state: Baseline, { full, choices = {}, older = false }: Pass) {
  const remoteKeys: string[] = (await request(origin + '/api/data/keys')).filter(validKey)
  if (!remoteKeys.length) throw new Error('No records at peer')
  const keys = [...new Set([...remoteKeys, ...store.keys().filter(validKey)])].filter(key => full || !bulky.has(key))
  const conflicts = new Set(state.conflicts)
  try {
    for (let i = 0; i < keys.length; i += 100) {
      const batch = keys.slice(i, i + 100)
      const { values, revs, recovered = [] } = await request(origin + '/api/data/batch?keys=' + batch.join(','))
      for (const key of batch) {
        if (!Object.hasOwn(revs, key) || !Object.hasOwn(values, key)) throw new Error('Incomplete desktop batch')
        const { text, rev, recovered: restored } = await store.read(key)
        const local = text === null ? undefined : JSON.parse(text)
        const remote = revs[key] === null ? undefined : values[key]
        let plan = decide(key, local, remote, state.hashes[key], state.values[key])
        // A damaged file or its backup says nothing about what changed, so it never travels by itself.
        const damaged = restored || (text === null && rev !== null) || recovered.includes(key)
        if (damaged && plan.action !== 'same') plan = { action: 'conflict' }
        if (plan.action === 'gone') { conflicts.delete(key); continue }
        if (plan.action === 'conflict') {
          // Both versions stay where they are until someone picks one that exists.
          if (choices[key] === 'here' && local !== undefined) plan = { action: 'push' }
          else if (choices[key] === 'there' && remote !== undefined) plan = { action: 'pull' }
          else { conflicts.add(key); continue }
        }
        const agreed = plan.action === 'merge' ? plan.data : plan.action === 'push' ? local : remote
        if (plan.action === 'push' || plan.action === 'merge') {
          const answer = await request(origin + (older ? '/api/data' : '/api/desktop-sync/record'), { key, data: agreed, baseRev: revs[key] })
          // An older build keeps managed records to itself. They go out once it is updated.
          if (answer.error === 'managed key') continue
          if (!answer.ok) { conflicts.add(key); continue }
        }
        if ((plan.action === 'pull' || plan.action === 'merge') && !await store.save(key, agreed, rev)) { conflicts.add(key); continue }
        conflicts.delete(key)
        const hash = digest(agreed)
        if (hash) state.hashes[key] = hash
        if (!bulky.has(key)) state.values[key] = agreed
      }
    }
  } finally { state.conflicts = [...conflicts] }
}

/**
 * Copies media only one side has. Ids are never reused, so there is nothing to compare or overwrite.
 * A file that is refused or unreadable goes into `failed` and the rest carry on. Files in it are not tried.
 */
export async function syncMedia(origin: string, there: string[], store: MediaStore, state: Baseline, failed = new Set<string>()) {
  const here = (await store.list()).filter(validMedia)
  const known = new Set(state.media)
  const copy = async (ids: string[], others: string[], work: (id: string) => Promise<void>) => {
    for (const id of ids) {
      if (failed.has(id)) continue
      try {
        if (!others.includes(id) && !known.has(id)) await work(id)
        known.add(id)
      } catch (error) {
        // Only a lost connection ends the pass: it has no code, unlike a refusal or a file error.
        if (typeof (error as { code?: unknown }).code !== 'string') throw error
        failed.add(id)
      }
    }
  }
  try {
    await copy(there, here, async id => {
      const data: string | null = await request(origin + '/api/media?id=' + id, undefined, 120_000)
      if (data === null) throw Object.assign(new Error('Media is missing at peer'), { code: 'MISSING' })
      await store.save(id, Buffer.from(data.slice(data.indexOf(',') + 1), 'base64'))
    })
    await copy(here, there, async id => {
      await request(origin + '/api/media', { id, base64: (await store.read(id)).toString('base64') }, 120_000)
    })
  } finally { state.media = [...known] }
}
