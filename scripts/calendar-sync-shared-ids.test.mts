import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backend, calendar, freshSync, nextEventId, settle, storedMappings, SYNC_KEY, useCalendarSyncHarness, type FakeEvent, type StoredMapping } from './calendar-sync-harness.mts'

// Contacts, assignments and classes number their ids independently, so one id
// (p4 here) can name a contact and an assignment at the same time.

useCalendarSyncHarness()

type Sync = Awaited<ReturnType<typeof freshSync>>

const contact = { id: 'p4', name: 'Ana Torres', birthday: '2027-03-15' }

function seedEvent(fields: Partial<FakeEvent> & Pick<FakeEvent, 'title' | 'startDate' | 'notes' | 'calendar'>): string {
  const id = nextEventId('seed')
  calendar.events.set(id, { id, isAllDay: true, lastModified: '2026-01-05T10:00:00Z', recurrence: '', ...fields })
  return id
}

function seedBirthday(lastModified = '2026-01-05T10:00:00Z'): string {
  return seedEvent({ title: 'Birthday: Ana Torres', startDate: contact.birthday, notes: 'cortex:birthday:p4', calendar: 'Birthdays (Cortex)', recurrence: 'FREQ=YEARLY', lastModified })
}

function mapping(cortexType: string, cortexId: string): StoredMapping | undefined {
  return storedMappings().find((m) => m.cortexType === cortexType && m.cortexId === cortexId)
}

async function syncedBirthday(sync: Sync): Promise<string> {
  const id = seedBirthday()
  await sync.reconcileBirthdays([contact])
  await settle()
  return id
}

test('a finished assignment that shares a contact\'s id leaves that contact\'s birthday in the calendar', async () => {
  const sync = await freshSync()
  const birthday = await syncedBirthday(sync)

  await sync.reconcileAssignments([{ id: 'p4', name: 'Quiz 4', courseId: 'c-eda', deadline: '2026-02-13', done: true }], [])
  await settle()

  assert.ok(calendar.events.has(birthday), 'the birthday event is still there')
  assert.equal(mapping('birthday', 'p4')?.calendarEventId, birthday)
})

test('an open assignment that shares a contact\'s id gets a deadline event of its own', async () => {
  const sync = await freshSync()
  const birthday = await syncedBirthday(sync)

  await sync.reconcileAssignments([{ id: 'p4', name: 'Quiz 4', courseId: 'c-eda', deadline: '2027-01-20', done: false }], [{ id: 'c-eda', name: 'EDA' }])
  await settle()

  assert.equal(calendar.events.get(birthday)?.title, 'Birthday: Ana Torres')
  const deadline = mapping('assignment', 'p4')?.calendarEventId
  assert.ok(deadline && deadline !== birthday, 'the assignment has its own event')
  assert.equal(mapping('birthday', 'p4')?.calendarEventId, birthday)
})

test('a birthday edited in Calendar leaves the assignment mapping with the same id as it was', async () => {
  const sync = await freshSync()
  const birthday = seedBirthday('2026-11-20T00:00:00.000Z')
  const inAMonth = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10)
  const deadline = seedEvent({ title: 'EDA · Quiz 4', startDate: inAMonth, notes: 'cortex:assignment:p4', calendar: 'Exams (Cortex)' })
  const assignmentMapping = { cortexId: 'p4', cortexType: 'assignment', calendarEventId: deadline, lastSyncedHash: 'assignment-hash', calendarLastModified: '2026-12-01T00:00:00.000Z' }
  backend.values.set(SYNC_KEY, {
    lastPolled: '',
    mappings: [
      assignmentMapping,
      { cortexId: 'p4', cortexType: 'birthday', calendarEventId: birthday, lastSyncedHash: 'old-birthday-hash', calendarLastModified: '2026-10-01T00:00:00.000Z' },
    ],
  })

  // Stored as the 10th, while the calendar event now shows the 15th.
  const changes = await sync.detectExternalChanges({
    contacts: [{ ...contact, birthday: '2027-03-10' }],
    assignments: [{ id: 'p4', name: 'Quiz 4', courseId: 'c-eda', deadline: inAMonth, done: false }],
  })
  await settle()

  assert.deepEqual(changes.map((c) => `${c.cortexType}:${c.field}`), ['birthday:birthday'])
  assert.deepEqual(mapping('assignment', 'p4'), assignmentMapping)
  assert.equal(mapping('birthday', 'p4')?.calendarLastModified, '2026-11-20T00:00:00.000Z')
})
