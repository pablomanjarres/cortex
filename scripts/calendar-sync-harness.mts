// Shared fakes for the calendar sync tests: the Electron data store that
// store.ts talks to, and an EventKit stand-in with yearly recurrence.
import { after, before, beforeEach } from 'node:test'

type CalendarSync = typeof import('../src/lib/calendar-sync.ts')

export interface StoredMapping {
  cortexId: string
  cortexType: string
  calendarEventId: string
  lastSyncedHash: string
  calendarLastModified: string
}

export interface FakeEvent {
  id: string
  title: string
  startDate: string // series start, YYYY-MM-DD or ISO
  endDate?: string
  calendar: string
  isAllDay: boolean
  notes: string
  lastModified: string
  recurrence: string
  skipDates?: string[]
}

export const SYNC_KEY = 'cortex-calendar-sync'
export const HEALTH_KEY = 'cortex-calendar-sync-health'

// ─── Fake data store (the Electron IPC surface store.ts talks to) ──────────────

export const backend = { values: new Map<string, unknown>(), revs: new Map<string, string>(), writes: 0 }
let revCounter = 0
let notifyDataChanged: ((payload: { key: string; source: string; rev: string | null }) => void) | null = null

const dataApi = {
  read: async (key: string) => structuredClone(backend.values.get(key) ?? null),
  readWithRev: async (key: string) => ({ data: structuredClone(backend.values.get(key) ?? null), rev: backend.revs.get(key) ?? null }),
  write: async (key: string, value: unknown, baseRev?: string | null) => {
    const current = backend.revs.get(key) ?? null
    if (baseRev != null && baseRev !== current) {
      return { ok: false, conflict: true, rev: current, data: structuredClone(backend.values.get(key) ?? null) }
    }
    const rev = String(++revCounter)
    backend.values.set(key, structuredClone(value))
    backend.revs.set(key, rev)
    backend.writes++
    return { ok: true, rev }
  },
  onDataChanged: (cb: typeof notifyDataChanged) => {
    notifyDataChanged = cb
    return () => { notifyDataChanged = null }
  },
}

/** Another client (e.g. a phone on the HTTP API) writes the key directly. */
export function writeFromOtherClient<T>(key: string, change: (prev: T) => T): void {
  const next = change(structuredClone(backend.values.get(key)) as T)
  const rev = String(++revCounter)
  backend.values.set(key, next)
  backend.revs.set(key, rev)
  backend.writes++
  notifyDataChanged?.({ key, source: 'http', rev })
}

export function storedMappings(): StoredMapping[] {
  const state = backend.values.get(SYNC_KEY) as { mappings?: StoredMapping[] } | undefined
  return state?.mappings ?? []
}

export function mappingFor(cortexId: string): StoredMapping | undefined {
  return storedMappings().find((m) => m.cortexId === cortexId)
}

/** Waits until the store's debounced writes have landed and gone quiet. */
export async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const before = backend.writes
    await new Promise((resolve) => setTimeout(resolve, 350))
    if (backend.writes === before) return
  }
  throw new Error('store writes never settled')
}

// ─── Fake calendar (EventKit stand-in with yearly recurrence) ──────────────────

// missedDates: what the next creates report as not removed, like a helper that found no occurrence.
// noAccess: the helper without calendar permission, where every read and write fails.
export const calendar = { events: new Map<string, FakeEvent>(), created: 0, updated: 0, deleted: 0, failReads: false, noAccess: false, missedDates: [] as string[] }
let eventCounter = 0

export function nextEventId(prefix: string): string {
  return `${prefix}-${++eventCounter}`
}

/**
 * An edit made in Calendar.app a minute from now, after any sync. EventKit
 * stamps the save to the second.
 */
export function editInCalendar(id: string, fields: Partial<FakeEvent>): void {
  const event = calendar.events.get(id)
  if (!event) throw new Error(`No calendar event ${id}`)
  const savedAt = new Date(Date.now() + 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z')
  Object.assign(event, fields, { lastModified: savedAt })
}

/** Local midnight as an ISO instant, the way the EventKit helper reports all-day starts. */
function localMidnightIso(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number)
  return new Date(y, m - 1, d).toISOString()
}

function occurrencesInRange(start: string, end: string) {
  const out = []
  for (const e of calendar.events.values()) {
    const seriesStart = e.startDate.slice(0, 10)
    const dates = e.recurrence.includes('YEARLY')
      ? Array.from({ length: Number(end.slice(0, 4)) - Number(start.slice(0, 4)) + 1 },
        (_, i) => `${Number(start.slice(0, 4)) + i}${seriesStart.slice(4)}`)
      : [seriesStart]
    for (const day of dates) {
      if (day < seriesStart || day < start || day >= end) continue
      out.push({ ...e, startDate: localMidnightIso(day), endDate: localMidnightIso(day) })
    }
  }
  return out
}

const calendarApi = {
  createEvent: async (payload: { title: string; startDate: string; endDate?: string; calendar?: string; isAllDay: boolean; notes?: string; recurrence?: string; skipDates?: string[] }) => {
    if (calendar.noAccess) return { success: false, id: '' }
    const id = nextEventId('created')
    calendar.events.set(id, {
      id,
      title: payload.title,
      startDate: payload.startDate,
      endDate: payload.endDate,
      calendar: payload.calendar ?? 'Default',
      isAllDay: payload.isAllDay,
      notes: payload.notes ?? '',
      lastModified: new Date().toISOString(),
      recurrence: payload.recurrence ?? '',
      ...(payload.skipDates ? { skipDates: payload.skipDates } : {}),
    })
    calendar.created++
    return { success: true, id, ...(calendar.missedDates.length ? { missedDates: calendar.missedDates } : {}) }
  },
  updateEvent: async (id: string, payload: { title?: string; startDate?: string; notes?: string }) => {
    const e = calendar.noAccess ? undefined : calendar.events.get(id)
    if (!e) return { success: false }
    if (payload.title !== undefined) e.title = payload.title
    if (payload.startDate !== undefined) e.startDate = payload.startDate
    if (payload.notes !== undefined) e.notes = payload.notes
    calendar.updated++
    return { success: true }
  },
  deleteEvent: async (id: string) => {
    if (calendar.noAccess) return { success: false }
    const existed = calendar.events.delete(id)
    if (existed) calendar.deleted++
    return { success: existed }
  },
  getEventsInRange: async (start: string, end: string) => {
    if (calendar.failReads) throw new Error('Calendar helper not available')
    if (calendar.noAccess) throw new Error('Calendar access not granted')
    return occurrencesInRange(start, end)
  },
  getEvent: async (id: string) => (calendar.noAccess ? null : calendar.events.get(id) ?? null),
}

// ─── Harness ───────────────────────────────────────────────────────────────────

let moduleCase = 0

/** A fresh copy of the sync module: one app window that just started. */
export async function freshSync(): Promise<CalendarSync> {
  return import(`../src/lib/calendar-sync.ts?case=${++moduleCase}`) as Promise<CalendarSync>
}

/** Installs the fake window for the calling test file and resets both fakes before each test. */
export function useCalendarSyncHarness(): void {
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')

  before(() => {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: { electronAPI: { data: dataApi, calendar: calendarApi }, addEventListener: () => {}, dispatchEvent: () => true },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: { addEventListener: () => {}, visibilityState: 'visible' },
    })
  })

  after(() => {
    if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow)
    else Reflect.deleteProperty(globalThis, 'window')
    if (originalDocument) Object.defineProperty(globalThis, 'document', originalDocument)
    else Reflect.deleteProperty(globalThis, 'document')
  })

  beforeEach(async () => {
    await settle() // let the previous test's writes land before wiping state
    backend.values.clear()
    backend.revs.clear()
    calendar.events.clear()
    Object.assign(calendar, { created: 0, updated: 0, deleted: 0, failReads: false, noAccess: false, missedDates: [] })
  })
}
