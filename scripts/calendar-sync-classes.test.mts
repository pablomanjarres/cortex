import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backend, calendar, freshSync, HEALTH_KEY, mappingFor, nextEventId, settle, SYNC_KEY, useCalendarSyncHarness, writeFromOtherClient } from './calendar-sync-harness.mts'

useCalendarSyncHarness()

// Meets Mondays and Thursdays all term; the term starts on a Monday.
const metodos = {
  id: 'cls-mc',
  courseName: 'Métodos Cuantitativos',
  days: [0, 3],
  startTime: '13:30',
  endTime: '15:00',
  termStart: '2027-01-18',
  termEnd: '2027-05-16',
}
// Colombian public holidays inside that term: two Mondays, Holy Thursday and Good Friday.
const HOLIDAYS = ['2027-03-22', '2027-03-25', '2027-03-26', '2027-05-10']
const MEETINGS_OFF = ['2027-03-22', '2027-03-25', '2027-05-10']

const classEvents = () => [...calendar.events.values()].filter((e) => e.notes.startsWith('cortex:class:'))

/** The hash a class was synced with before skip dates existed. */
function hashBeforeSkipDates(cls: typeof metodos): string {
  const fields = {
    title: `Class: ${cls.courseName}`,
    startISO: new Date(`${cls.termStart}T${cls.startTime}:00`).toISOString(),
    endISO: new Date(`${cls.termStart}T${cls.endTime}:00`).toISOString(),
    recurrence: 'FREQ=WEEKLY;BYDAY=MO,TH;UNTIL=20270516',
    notes: `cortex:class:${cls.id}`,
  }
  return Buffer.from(JSON.stringify(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)))).toString('base64')
}

/** A class series synced by an earlier version, with its mapping. */
function seedSyncedClass(cls: typeof metodos): string {
  const id = nextEventId('seed')
  calendar.events.set(id, {
    id,
    title: `Class: ${cls.courseName}`,
    startDate: cls.termStart,
    calendar: 'Classes (Cortex)',
    isAllDay: false,
    notes: `cortex:class:${cls.id}`,
    lastModified: '2026-12-01T00:00:00Z',
    recurrence: 'FREQ=WEEKLY',
  })
  writeFromOtherClient(SYNC_KEY, () => ({
    lastPolled: '',
    mappings: [{
      cortexId: cls.id,
      cortexType: 'class',
      calendarEventId: id,
      lastSyncedHash: hashBeforeSkipDates(cls),
      calendarLastModified: '2026-12-01T00:00:00.000Z',
    }],
  }))
  return id
}

test('a class asks the calendar to leave out the skip dates that fall on its days inside the term', async () => {
  const sync = await freshSync()
  // Before or after the term, on a Wednesday or Friday, unreadable, or repeated: none of these is a meeting.
  const skipDates = ['2027-05-10', ...HOLIDAYS, '2027-01-11', '2027-05-17', '2027-03-24', 'Mar 29', '2027-03-22']

  await sync.syncClassToCalendar({ ...metodos, skipDates }, 'upsert')
  await settle()

  assert.deepEqual(classEvents().map((e) => e.skipDates), [MEETINGS_OFF])
})

test('a class without skip dates keeps the series an earlier version synced', async () => {
  const sync = await freshSync()
  const existing = seedSyncedClass(metodos)

  await sync.reconcileClasses([metodos])
  await settle()

  assert.equal(calendar.created, 0)
  assert.equal(calendar.deleted, 0)
  assert.equal(mappingFor('cls-mc')?.calendarEventId, existing)
})

test('skip dates that never meet the class leave its series alone', async () => {
  const sync = await freshSync()
  const existing = seedSyncedClass(metodos)

  await sync.reconcileClasses([{ ...metodos, skipDates: ['2027-03-24', '2027-03-26', '2027-06-07'] }])
  await settle()

  assert.equal(calendar.created, 0)
  assert.equal(calendar.deleted, 0)
  assert.equal(mappingFor('cls-mc')?.calendarEventId, existing)
})

test('adding holidays replaces the series once, then leaves it alone', async () => {
  const sync = await freshSync()
  await sync.syncClassToCalendar(metodos, 'upsert')
  await settle()
  const before = mappingFor('cls-mc')?.calendarEventId

  await sync.syncClassToCalendar({ ...metodos, skipDates: HOLIDAYS }, 'upsert')
  await settle()
  await sync.syncClassToCalendar({ ...metodos, skipDates: [...HOLIDAYS].reverse() }, 'upsert')
  await settle()

  assert.equal(calendar.created, 2)
  assert.equal(calendar.deleted, 1)
  assert.equal(calendar.events.has(before ?? ''), false)
  assert.deepEqual(classEvents().map((e) => e.skipDates), [MEETINGS_OFF])
})

test('clearing the skip dates brings back every meeting', async () => {
  const sync = await freshSync()
  await sync.syncClassToCalendar({ ...metodos, skipDates: HOLIDAYS }, 'upsert')
  await settle()

  await sync.syncClassToCalendar({ ...metodos, skipDates: [] }, 'upsert')
  await settle()

  assert.equal(calendar.created, 2)
  assert.deepEqual(classEvents().map((e) => e.skipDates), [undefined])
})

test('meetings the calendar could not remove are recorded in the sync health', async () => {
  const sync = await freshSync()
  calendar.missedDates = ['2027-03-25']

  await sync.syncClassToCalendar({ ...metodos, skipDates: HOLIDAYS }, 'upsert')
  await settle()

  const health = backend.values.get(HEALTH_KEY) as { lastError?: { context: string; error: string } } | undefined
  assert.equal(health?.lastError?.context, 'class-skip')
  assert.match(health?.lastError?.error ?? '', /2027-03-25/)
  assert.ok(mappingFor('cls-mc'), 'the series itself was saved, so it stays mapped')
})

test('a class whose mapping was lost replaces its old series instead of adding a second', async () => {
  const sync = await freshSync()
  const orphan = seedSyncedClass(metodos)
  writeFromOtherClient(SYNC_KEY, () => ({ lastPolled: '', mappings: [] }))

  await sync.syncClassToCalendar({ ...metodos, skipDates: HOLIDAYS }, 'upsert')
  await settle()

  assert.equal(calendar.events.has(orphan), false)
  assert.deepEqual(classEvents().map((e) => e.skipDates), [MEETINGS_OFF])
  assert.equal(mappingFor('cls-mc')?.calendarEventId, classEvents()[0].id)
})

test('without calendar access a class stays mapped, and has one series once access is back', async () => {
  const sync = await freshSync()
  const old = seedSyncedClass(metodos)
  const withHolidays = { ...metodos, skipDates: HOLIDAYS }

  calendar.noAccess = true
  await sync.syncClassToCalendar(withHolidays, 'upsert')
  await settle()
  assert.equal(mappingFor('cls-mc')?.calendarEventId, old)

  calendar.noAccess = false
  await sync.syncClassToCalendar(withHolidays, 'upsert')
  await settle()

  assert.equal(calendar.events.has(old), false)
  assert.deepEqual(classEvents().map((e) => e.skipDates), [MEETINGS_OFF])
})

test('a calendar that cannot be read leaves the class series alone', async () => {
  const sync = await freshSync()
  const old = seedSyncedClass(metodos)
  calendar.failReads = true

  await sync.syncClassToCalendar({ ...metodos, skipDates: HOLIDAYS }, 'upsert')
  await settle()

  assert.equal(calendar.created, 0)
  assert.equal(calendar.deleted, 0)
  assert.equal(mappingFor('cls-mc')?.calendarEventId, old)
  const health = backend.values.get(HEALTH_KEY) as { lastError?: { context: string } } | undefined
  assert.equal(health?.lastError?.context, 'class-sync')
})

test('a class deleted without calendar access stays mapped, and its series goes once access is back', async () => {
  const sync = await freshSync()
  const old = seedSyncedClass(metodos)

  calendar.noAccess = true
  await sync.syncClassToCalendar(metodos, 'delete')
  await settle()
  assert.equal(mappingFor('cls-mc')?.calendarEventId, old)

  calendar.noAccess = false
  await sync.reconcileClasses([{ ...metodos, id: 'cls-other' }])
  await settle()

  assert.equal(calendar.events.has(old), false)
  assert.equal(mappingFor('cls-mc'), undefined)
})

test('a deleted class whose series is already gone loses its mapping', async () => {
  const sync = await freshSync()
  const old = seedSyncedClass(metodos)
  calendar.events.delete(old)

  await sync.syncClassToCalendar(metodos, 'delete')
  await settle()

  assert.equal(mappingFor('cls-mc'), undefined)
})
