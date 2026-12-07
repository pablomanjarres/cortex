import assert from 'node:assert/strict'
import { after, before, beforeEach, test } from 'node:test'

type CalendarSync = typeof import('../src/lib/calendar-sync.ts')

interface StoredMapping {
  cortexId: string
  cortexType: string
  calendarEventId: string
  lastSyncedHash: string
  calendarLastModified: string
}

interface FakeEvent {
  id: string
  title: string
  startDate: string // series start, YYYY-MM-DD
  calendar: string
  isAllDay: boolean
  notes: string
  lastModified: string
  recurrence: string
}

const SYNC_KEY = 'cortex-calendar-sync'
const BIRTHDAYS = 'Birthdays (Cortex)'

// ─── Fake data store (the Electron IPC surface store.ts talks to) ──────────────

const backend = { values: new Map<string, unknown>(), revs: new Map<string, string>(), writes: 0 }
let revCounter = 0
let notifyDataChanged: ((payload: { key: string; source: string; rev: string | null }) => void) | null = null

const dataApi = {
  read: async (key: string) => structuredClone(backend.values.get(key) ?? null),
  readWithRev: async (key: string) => ({
    data: structuredClone(backend.values.get(key) ?? null),
    rev: backend.revs.get(key) ?? null,
  }),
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
function writeFromOtherClient<T>(key: string, change: (prev: T) => T): void {
  const next = change(structuredClone(backend.values.get(key)) as T)
  const rev = String(++revCounter)
  backend.values.set(key, next)
  backend.revs.set(key, rev)
  backend.writes++
  notifyDataChanged?.({ key, source: 'http', rev })
}

function storedMappings(): StoredMapping[] {
  const state = backend.values.get(SYNC_KEY) as { mappings?: StoredMapping[] } | undefined
  return state?.mappings ?? []
}

function mappingFor(cortexId: string): StoredMapping | undefined {
  return storedMappings().find((m) => m.cortexId === cortexId)
}

/** Waits until the store's debounced writes have landed and gone quiet. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) {
    const before = backend.writes
    await new Promise((resolve) => setTimeout(resolve, 350))
    if (backend.writes === before) return
  }
  throw new Error('store writes never settled')
}

// ─── Fake calendar (EventKit stand-in with yearly recurrence) ──────────────────

const calendar = { events: new Map<string, FakeEvent>(), created: 0, updated: 0, deleted: 0, failReads: false }
let eventCounter = 0

function seedEvent(fields: Partial<FakeEvent> & Pick<FakeEvent, 'title' | 'startDate' | 'notes'>): string {
  const id = `seed-${++eventCounter}`
  calendar.events.set(id, {
    id,
    calendar: BIRTHDAYS,
    isAllDay: true,
    lastModified: '2026-01-05T10:00:00Z',
    recurrence: 'FREQ=YEARLY',
    ...fields,
  })
  return id
}

function eventsMarked(contactId: string): FakeEvent[] {
  return [...calendar.events.values()].filter((e) => e.notes === `cortex:birthday:${contactId}`)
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
  createEvent: async (payload: { title: string; startDate: string; calendar?: string; isAllDay: boolean; notes?: string; recurrence?: string }) => {
    const id = `created-${++eventCounter}`
    calendar.events.set(id, {
      id,
      title: payload.title,
      startDate: payload.startDate,
      calendar: payload.calendar ?? 'Default',
      isAllDay: payload.isAllDay,
      notes: payload.notes ?? '',
      lastModified: new Date().toISOString(),
      recurrence: payload.recurrence ?? '',
    })
    calendar.created++
    return { success: true, id }
  },
  updateEvent: async (id: string, payload: { title?: string; startDate?: string; notes?: string }) => {
    const e = calendar.events.get(id)
    if (!e) return { success: false }
    if (payload.title !== undefined) e.title = payload.title
    if (payload.startDate !== undefined) e.startDate = payload.startDate
    if (payload.notes !== undefined) e.notes = payload.notes
    calendar.updated++
    return { success: true }
  },
  deleteEvent: async (id: string) => {
    const existed = calendar.events.delete(id)
    if (existed) calendar.deleted++
    return { success: existed }
  },
  getEventsInRange: async (start: string, end: string) => {
    if (calendar.failReads) throw new Error('Calendar helper not available')
    return occurrencesInRange(start, end)
  },
  getEvent: async (id: string) => calendar.events.get(id) ?? null,
}

// ─── Harness ───────────────────────────────────────────────────────────────────

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
const originalDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
let moduleCase = 0

/** A fresh copy of the sync module: one app window that just started. */
async function freshSync(): Promise<CalendarSync> {
  return import(`../src/lib/calendar-sync.ts?case=${++moduleCase}`) as Promise<CalendarSync>
}

before(() => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      electronAPI: { data: dataApi, calendar: calendarApi },
      addEventListener: () => {},
      dispatchEvent: () => true,
    },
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
  Object.assign(calendar, { created: 0, updated: 0, deleted: 0, failReads: false })
})

// ─── Tests ─────────────────────────────────────────────────────────────────────

test('a contact whose mapping was lost reuses its birthday event instead of creating another', async () => {
  const sync = await freshSync()
  const existing = seedEvent({ title: 'Birthday: Ana Torres', startDate: '2027-03-15', notes: 'cortex:birthday:p4' })

  await sync.reconcileBirthdays([{ id: 'p4', name: 'Ana Torres', birthday: '2027-03-15' }])
  await settle()

  assert.deepEqual(eventsMarked('p4').map((e) => e.id), [existing])
  assert.equal(mappingFor('p4')?.calendarEventId, existing)
  assert.equal(calendar.updated, 0, 'an event that already matches is left as it is')
})

test('with several copies already in the calendar, the sync adopts one and creates none', async () => {
  const sync = await freshSync()
  const copies = [
    seedEvent({ title: 'Birthday: Ana Torres', startDate: '2027-03-15', notes: 'cortex:birthday:p4' }),
    seedEvent({ title: 'Birthday: Ana Torres', startDate: '2027-03-15', notes: 'cortex:birthday:p4', lastModified: '2026-02-11T10:00:00Z' }),
  ]

  await sync.reconcileBirthdays([{ id: 'p4', name: 'Ana Torres', birthday: '2027-03-15' }])
  await settle()

  assert.equal(calendar.created, 0)
  assert.ok(copies.includes(mappingFor('p4')?.calendarEventId ?? ''), 'the mapping points at one of the existing copies')
})

test('an adopted event with an outdated title is renamed to the contact\'s current name', async () => {
  const sync = await freshSync()
  const existing = seedEvent({ title: 'Birthday: Mila Ortiz', startDate: '2027-05-21', notes: 'cortex:birthday:p7' })

  await sync.reconcileBirthdays([{ id: 'p7', name: 'Camila Ortiz Ramos', birthday: '2027-05-21' }])
  await settle()

  assert.deepEqual(eventsMarked('p7').map((e) => [e.id, e.title]), [[existing, 'Birthday: Camila Ortiz Ramos']])
  assert.equal(mappingFor('p7')?.calendarEventId, existing)
})

test('a contact id that prefixes another contact\'s id still gets its own event', async () => {
  const sync = await freshSync()
  const other = seedEvent({ title: 'Birthday: Luis Mora', startDate: '2027-10-04', notes: 'cortex:birthday:p10' })

  await sync.reconcileBirthdays([{ id: 'p1', name: 'Juan Rios', birthday: '2027-10-04' }])
  await settle()

  assert.equal(eventsMarked('p1').length, 1)
  assert.notEqual(mappingFor('p1')?.calendarEventId, other)
  assert.equal(calendar.events.get(other)?.title, 'Birthday: Luis Mora', 'the other contact\'s event is untouched')
})

test('when the calendar cannot be read, no birthday event is created', async () => {
  const sync = await freshSync()
  seedEvent({ title: 'Birthday: Ana Torres', startDate: '2027-03-15', notes: 'cortex:birthday:p4' })
  calendar.failReads = true

  await sync.reconcileBirthdays([{ id: 'p4', name: 'Ana Torres', birthday: '2027-03-15' }])
  await settle()

  assert.equal(calendar.created, 0)
  assert.equal(eventsMarked('p4').length, 1)
})

test('a save from this window keeps mappings another client added meanwhile', async () => {
  const sync = await freshSync()
  await sync.syncBirthdayToCalendar({ id: 'c1', name: 'Bea Ruiz', birthday: '2001-03-02' }, 'upsert')
  await settle()

  // A phone client makes c2's event and records it through the HTTP API.
  const phoneEvent = seedEvent({ title: 'Birthday: Caro Diaz', startDate: '1999-07-15', notes: 'cortex:birthday:c2' })
  writeFromOtherClient<{ mappings: StoredMapping[]; lastPolled: string }>(SYNC_KEY, (state) => ({
    ...state,
    mappings: [...state.mappings, {
      cortexId: 'c2',
      cortexType: 'birthday',
      calendarEventId: phoneEvent,
      lastSyncedHash: 'phone-hash',
      calendarLastModified: '2026-12-01T00:00:00.000Z',
    }],
  }))

  await sync.syncBirthdayToCalendar({ id: 'c3', name: 'Dani Vega', birthday: '2003-11-30' }, 'upsert')
  await settle()

  assert.deepEqual(storedMappings().map((m) => m.cortexId).sort(), ['c1', 'c2', 'c3'])
})

test('a sync right after another one sees the mapping it just saved', async () => {
  const sync = await freshSync()
  const assignment = { id: 'a1', name: 'Lab 3', courseId: 'c-eda', deadline: '2027-03-15', done: false }

  await sync.syncAssignmentToCalendar(assignment, 'EDA', 'upsert')
  // Renamed before the first save has been flushed to the store.
  await sync.syncAssignmentToCalendar({ ...assignment, name: 'Lab 3 (graded)' }, 'EDA', 'upsert')
  await settle()

  assert.equal(calendar.created, 1, 'the second sync updates the event the first one made')
  assert.equal(calendar.updated, 1)
  assert.equal(storedMappings().length, 1)
})
