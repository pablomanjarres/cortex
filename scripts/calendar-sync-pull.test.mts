import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backend, calendar, editInCalendar, mappingFor, settle, useCalendarSyncHarness, writeFromOtherClient } from './calendar-sync-harness.mts'

// East of UTC an all-day event starts on the previous UTC day, so a pull that
// read UTC dates would see every birthday and deadline one day early.
process.env.TZ = 'Europe/Vienna'

const CONTACTS = 'cortex-contacts'
const ASSIGNMENTS = 'cortex-student-assignments'

interface Contact { id: string; name: string; birthday: string }
interface Assignment { id: string; name: string; courseId: string; deadline: string; done: boolean }

const ana: Contact = { id: 'p4', name: 'Ana Torres', birthday: '1998-03-15' }

useCalendarSyncHarness()

/** The poll and the sync engine, as the app window loads them. */
async function app() {
  const poll = await import('../src/lib/use-calendar-sync.ts')
  const sync = await import('../src/lib/calendar-sync.ts')
  return { ...poll, sync }
}

function seed<T>(key: string, value: T): void {
  writeFromOtherClient<T>(key, () => value)
}

function stored<T>(key: string): T {
  return backend.values.get(key) as T
}

/** The local date `days` from today, as YYYY-MM-DD. */
function dayFromToday(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() + days)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** Syncs a contact's birthday to the calendar and returns its event. */
async function syncedBirthday(contact: Contact): Promise<string> {
  const { sync } = await app()
  await sync.syncBirthdayToCalendar(contact, 'upsert')
  await settle()
  return mappingFor(contact.id)!.calendarEventId
}

/** Syncs an assignment's deadline to the calendar and returns its event. */
async function syncedDeadline(assignment: Assignment): Promise<string> {
  const { sync } = await app()
  seed('cortex-student-courses', [{ id: 'eda', name: 'EDA' }])
  await sync.syncAssignmentToCalendar(assignment, 'EDA', 'upsert')
  await settle()
  return mappingFor(assignment.id)!.calendarEventId
}

function labDue(days: number): Assignment {
  return { id: 'a1', name: 'Lab 3', courseId: 'eda', deadline: dayFromToday(days), done: false }
}

// ─── What the pull takes from the calendar ─────────────────────────────────────

test('a birthday event renamed in the calendar keeps the contact\'s birth year', async () => {
  const { pollCalendar } = await app()
  seed(CONTACTS, [ana])
  editInCalendar(await syncedBirthday(ana), { title: 'Birthday: Ana Torres (cake at 7)' })

  await pollCalendar()
  await settle()

  assert.deepEqual(stored<Contact[]>(CONTACTS), [ana])
})

test('a birthday moved to another day in the calendar changes only its month and day', async () => {
  const { pollCalendar } = await app()
  seed(CONTACTS, [ana])
  editInCalendar(await syncedBirthday(ana), { startDate: '1998-03-20' })

  await pollCalendar()
  await settle()

  assert.deepEqual(stored<Contact[]>(CONTACTS), [{ ...ana, birthday: '1998-03-20' }])
})

test('a birthday changed in Cortex since the last sync moves the event instead of being pulled back', async () => {
  const { pollCalendar } = await app()
  seed(CONTACTS, [ana])
  const event = await syncedBirthday(ana)
  // The MCP server changes the birthday, then a calendar account sync saves the event.
  seed(CONTACTS, [{ ...ana, birthday: '1998-03-20' }])
  editInCalendar(event, {})

  await pollCalendar()
  await settle()

  assert.equal(stored<Contact[]>(CONTACTS)[0].birthday, '1998-03-20')
  assert.equal(calendar.events.get(event)?.startDate, '1998-03-20')
})

test('a deadline moved in the calendar is pulled into the assignment', async () => {
  const { pollCalendar } = await app()
  seed(ASSIGNMENTS, [labDue(20)])
  editInCalendar(await syncedDeadline(labDue(20)), { startDate: dayFromToday(22) })

  await pollCalendar()
  await settle()

  assert.deepEqual(stored<Assignment[]>(ASSIGNMENTS), [labDue(22)])
})

test('a deadline event renamed in the calendar keeps its date', async () => {
  const { pollCalendar } = await app()
  seed(ASSIGNMENTS, [labDue(20)])
  editInCalendar(await syncedDeadline(labDue(20)), { title: 'E · Lab 3 (room 18-412)' })

  await pollCalendar()
  await settle()

  assert.deepEqual(stored<Assignment[]>(ASSIGNMENTS), [labDue(20)])
})
