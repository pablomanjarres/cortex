import { app } from 'electron'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { CalendarEvent, CalendarEventFull } from './calendar.js'

const cachePath = () => path.join(app.getPath('userData'), 'calendar-cache.enc')
const pad = (n: number) => String(n).padStart(2, '0')
const day = (date: Date, offset: number) => {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
const instant = (value: string) => Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(value) ? `${value}T00:00:00` : value)

interface Snapshot {
  start: string
  end: string
  events: CalendarEventFull[]
}

function isEvent(row: unknown): row is CalendarEventFull {
  if (typeof row !== 'object' || !row) return false
  const event = row as Record<string, unknown>
  return typeof event.isAllDay === 'boolean'
    && ['id', 'title', 'calendar', 'notes', 'lastModified', 'recurrence'].every(key => typeof event[key] === 'string')
    && typeof event.startDate === 'string' && typeof event.endDate === 'string'
    && instant(event.startDate) <= instant(event.endDate)
}

async function download(origin: string): Promise<void> {
  const { encryptAndWriteAsync, isEncryptionEnabled } = await import('./crypto.js')
  if (!isEncryptionEnabled()) throw new Error('Calendar cache requires encryption')
  // Last year through the end of the year after next. Apple Calendar answers at most four years at once.
  const year = new Date().getFullYear()
  const start = `${year - 1}-01-01`, end = `${year + 3}-01-01`
  const url = new URL('/api/calendar/events', origin)
  url.search = new URLSearchParams({ start, end }).toString()
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(60_000) })
  if (!response.ok) throw new Error(`Calendar returned ${response.status}`)
  const events: unknown = await response.json()
  if (!Array.isArray(events) || !events.every(isEvent)) throw new Error('Calendar returned invalid events')
  const fresh: Snapshot = { start, end, events }
  await encryptAndWriteAsync(cachePath(), JSON.stringify(fresh))
  current = fresh
}

let refreshing: Promise<void> | null = null
/** The saved copy once read. The Obsidian calendar asks for dozens of months in a row. */
let current: Snapshot | null = null

export function refreshCalendarCache(origin: string): Promise<void> {
  return refreshing ??= download(origin).finally(() => { refreshing = null })
}

async function snapshot(): Promise<Snapshot> {
  if (current) return current
  const { decrypt } = await import('./crypto.js')
  const read = async () => JSON.parse(decrypt(await readFile(cachePath()))) as Snapshot
  // Only wait for the network on the first launch without a local copy.
  const pending = refreshing
  try {
    const saved = await read()
    return current ??= saved
  } catch {
    if (!pending) throw new Error('Calendar has no local copy yet')
    await pending
    return current ?? await read()
  }
}

export async function cachedRange(start: string, end: string): Promise<CalendarEventFull[]> {
  const from = instant(start), until = instant(end)
  if (!(from < until)) throw new Error('Invalid calendar range')
  const cache = await snapshot()
  if (from < instant(cache.start) || until > instant(cache.end)) throw new Error('Outside the saved calendar range')
  return cache.events.filter(event => {
    const begins = instant(event.startDate)
    return begins < until && (begins >= from || instant(event.endDate) > from)
  })
}

export async function cachedToday(): Promise<CalendarEvent[]> {
  const now = new Date()
  const events = await cachedRange(day(now, 0), day(now, 1))
  const clock = (value: string) => new Date(instant(value)).toTimeString().slice(0, 5)
  return events.map(({ id, title, startDate, endDate, calendar, isAllDay }) => ({
    id, title, startTime: clock(startDate), endTime: clock(endDate), calendar, isAllDay,
  }))
}

export async function cachedEvent(id: string): Promise<CalendarEventFull | null> {
  return (await snapshot()).events.find(event => event.id === id) ?? null
}
