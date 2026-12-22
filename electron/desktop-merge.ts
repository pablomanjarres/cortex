import { createHash } from 'node:crypto'

// Decides what happens to one record that two desktops may both have changed.
// The last value both accepted is the common base, even across long offline periods.

export const digest = (value: unknown) => value === undefined ? undefined :
  createHash('sha256').update(JSON.stringify(value)).digest('hex')

type Fields = Record<string, unknown>
const CLASH = Symbol('clash')
const PROJECT_TIME = 'cortex-project-time'
const isFields = (value: unknown): value is Fields => !!value && typeof value === 'object' && !Array.isArray(value)
const same = (a: unknown, b: unknown) => digest(a) === digest(b)

const fieldRows = (value: unknown) => new Map<unknown, unknown>(isFields(value) ? Object.entries(value) : [])

/** A list whose entries all carry their own id, keyed by that id. Null for any other value. */
function listRows(value: unknown): Map<unknown, unknown> | null {
  if (!Array.isArray(value)) return null
  const rows = new Map<unknown, unknown>(value.map(row => [isFields(row) ? row.id : undefined, row]))
  return rows.size === value.length && !rows.has(undefined) ? rows : null
}

function mergeRows(base: Map<unknown, unknown>, here: Map<unknown, unknown>, there: Map<unknown, unknown>) {
  // Entries added at the top here stay at the top, so newest-first lists keep their order.
  const mine = [...here.keys()]
  const shared = mine.findIndex(key => there.has(key))
  const rows = new Map<unknown, unknown>()
  for (const key of new Set([...mine.slice(0, Math.max(shared, 0)), ...there.keys(), ...mine])) {
    const value = merge(base.get(key), here.get(key), there.get(key))
    if (value === CLASH) return null
    if (value !== undefined) rows.set(key, value)
  }
  return rows
}

/** Fields and list entries merge one by one. CLASH means both sides changed the same one. */
function merge(base: unknown, here: unknown, there: unknown): unknown {
  if (same(here, there) || same(there, base)) return here
  if (same(here, base)) return there
  if (isFields(here) && isFields(there)) {
    const rows = mergeRows(fieldRows(base), fieldRows(here), fieldRows(there))
    return rows ? Object.fromEntries(rows as Map<string, unknown>) : CLASH
  }
  const left = listRows(here), right = listRows(there)
  const rows = left && right && mergeRows(listRows(base) ?? new Map(), left, right)
  return rows ? [...rows.values()] : CLASH
}

// A desktop closes its own open timer when it restarts, and marks the session for review.
// If the other desktop has stopped or switched that timer since, its answer is the real one.
function undoRestart(value: unknown, base: unknown): unknown {
  if (!isFields(value) || !isFields(base) || !isFields(base.active) || value.active !== null || !Array.isArray(value.sessions)) return value
  const { id } = base.active
  const closed = (row: unknown) => isFields(row) && row.id === id && row.needsReview === true
  return value.sessions.some(closed) ? { ...value, active: base.active, sessions: value.sessions.filter(row => !closed(row)) } : value
}

export type Plan = { action: 'same' | 'gone' | 'pull' | 'push' | 'conflict' } | { action: 'merge'; data: unknown }

/** `agreed` is the digest of the last value both sides held; `base` is that value when it was kept. */
export function decide(key: string, local: unknown, remote: unknown, agreed?: string, base?: unknown): Plan {
  const here = digest(local), there = digest(remote)
  if (here === there) return { action: 'same' }
  // Removed on one side and untouched on the other, such as an expired daily file.
  if (agreed && ((here === undefined && there === agreed) || (there === undefined && here === agreed))) return { action: 'gone' }
  if (here === agreed) return { action: 'pull' }
  if (there === agreed) return { action: 'push' }
  if (agreed && digest(base) === agreed) {
    let data = merge(base, local, remote)
    if (data === CLASH && key === PROJECT_TIME) data = merge(base, undoRestart(local, base), undoRestart(remote, base))
    if (data !== CLASH && data !== undefined) return { action: 'merge', data }
  }
  return { action: 'conflict' }
}
