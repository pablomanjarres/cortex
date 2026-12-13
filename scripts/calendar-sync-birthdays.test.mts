import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calendar, freshSync, mappingFor, nextEventId, settle, storedMappings, SYNC_KEY, useCalendarSyncHarness, writeFromOtherClient, type FakeEvent, type StoredMapping } from './calendar-sync-harness.mts'

const BIRTHDAYS = 'Birthdays (Cortex)'

useCalendarSyncHarness()

function seedEvent(fields: Partial<FakeEvent> & Pick<FakeEvent, 'title' | 'startDate' | 'notes'>): string {
  const id = nextEventId('seed')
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

test('a birthday the old update bug left on its old date is moved once after the upgrade', async () => {
  const oldWindow = await freshSync()
  const contact = { id: 'p4', name: 'Ana Torres', birthday: '2027-03-18' }
  await oldWindow.syncBirthdayToCalendar(contact, 'upsert')
  await settle()

  // The old helper saved updates with span .thisEvent: the series stayed on the
  // old date while the mapping recorded the new one as synced. A store saved
  // back then has no repair flag.
  const id = mappingFor('p4')?.calendarEventId ?? ''
  const event = calendar.events.get(id)
  assert.ok(event)
  event.startDate = '2027-03-15'
  writeFromOtherClient<{ spanRepairDone?: boolean }>(SYNC_KEY, (state) => ({ ...state, spanRepairDone: undefined }))

  const upgraded = await freshSync()
  await upgraded.reconcileBirthdays([contact])
  await settle()
  assert.equal(calendar.events.get(id)?.startDate, '2027-03-18', 'the series moves to the stored birthday')
  assert.equal(calendar.updated, 1)

  await upgraded.reconcileBirthdays([contact])
  await settle()
  assert.equal(calendar.updated, 1, 'the repair runs once; after it an up-to-date birthday is left alone')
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
