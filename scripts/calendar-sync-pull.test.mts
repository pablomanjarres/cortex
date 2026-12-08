import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backend, calendar, editInCalendar, HEALTH_KEY, mappingFor, settle, useCalendarSyncHarness, writeFromOtherClient } from './calendar-sync-harness.mts'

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

test('an event saved in the same second Cortex recorded its sync is not a calendar change', async () => {
  const { sync } = await app()
  const event = await syncedDeadline(labDue(20))
  // EventKit reports save times to the second; Cortex records its syncs to the millisecond.
  calendar.events.get(event)!.lastModified = mappingFor('a1')!.calendarLastModified.replace(/\.\d{3}Z$/, 'Z')

  // Moved in Cortex since, and not sent to the calendar yet.
  const changes = await sync.detectExternalChanges({ assignments: [labDue(25)], contacts: [] })

  assert.deepEqual(changes, [])
})

test('a 29 February birthday keeps its day in a year without one', async () => {
  const { pollCalendar } = await app()
  const leo: Contact = { id: 'p7', name: 'Leo Gil', birthday: '2000-02-29' }
  seed(CONTACTS, [leo])
  editInCalendar(await syncedBirthday(leo), { title: 'Birthday: Leo Gil (party at 8)' })

  await pollCalendar()
  await settle()

  assert.deepEqual(stored<Contact[]>(CONTACTS), [leo])
})

test('a pull that read the calendar is recorded as the last good sync', async () => {
  const { pollCalendar } = await app()
  seed(CONTACTS, [ana])
  await syncedBirthday(ana)

  await pollCalendar()
  await settle()

  assert.equal(stored<{ lastOk?: { context: string } }>(HEALTH_KEY)?.lastOk?.context, 'external-pull')
})

test('a pull recorded as good keeps the error another sync recorded just before', async () => {
  const { sync } = await app()

  sync.reportSyncHealth('class-sync', new Error('Calendar helper not available'))
  sync.reportSyncHealth('external-pull')
  await settle()

  const health = stored<{ lastOk?: { context: string }; lastError?: { context: string } }>(HEALTH_KEY)
  assert.equal(health?.lastError?.context, 'class-sync')
  assert.equal(health?.lastOk?.context, 'external-pull')
})

test('a birthday edited in Cortex and not saved yet is not moved back by the poll', async () => {
  const { pollCalendar, sync } = await app()
  const { writeStore } = await import('../src/lib/store.ts')
  seed(CONTACTS, [ana])
  const event = await syncedBirthday(ana)
  // The Social page saves the contact and moves its event at once; the save is still queued.
  const edited = { ...ana, birthday: '1998-03-20' }
  writeStore(CONTACTS, [edited])
  await sync.syncBirthdayToCalendar(edited, 'upsert')

  await pollCalendar()

  assert.equal(calendar.events.get(event)?.startDate, '1998-03-20')
  await settle()
})

// ─── How pulled changes are written ────────────────────────────────────────────

test('two birthdays moved in the calendar are both pulled', async () => {
  const { pollCalendar } = await app()
  const luis: Contact = { id: 'p10', name: 'Luis Mora', birthday: '2001-07-09' }
  seed(CONTACTS, [ana, luis])
  editInCalendar(await syncedBirthday(ana), { startDate: '1998-03-20' })
  editInCalendar(await syncedBirthday(luis), { startDate: '2001-07-11' })

  await pollCalendar()
  await settle()

  assert.deepEqual(stored<Contact[]>(CONTACTS).map((c) => c.birthday), ['1998-03-20', '2001-07-11'])
})

test('a pulled birthday keeps an edit another client made to the contacts meanwhile', async () => {
  const { pollCalendar } = await app()
  const bea: Contact = { id: 'c2', name: 'Bea Ruiz', birthday: '' }
  seed(CONTACTS, [ana, bea])
  editInCalendar(await syncedBirthday(ana), { startDate: '1998-03-20' })

  await pollCalendar() // the pulled birthday is queued, not saved yet
  writeFromOtherClient<Contact[]>(CONTACTS, (contacts) => contacts.map((c) => (c.id === bea.id ? { ...c, name: 'Bea Ruiz Gil' } : c)))
  await settle()

  assert.deepEqual(stored<Contact[]>(CONTACTS), [{ ...ana, birthday: '1998-03-20' }, { ...bea, name: 'Bea Ruiz Gil' }])
})

test('a pulled change never overwrites a value edited after the pull read it', async () => {
  const { applyExternalChanges } = await app()
  seed(CONTACTS, [{ ...ana, birthday: '1999-05-05' }])
  seed(ASSIGNMENTS, [labDue(30)])

  await applyExternalChanges([
    { cortexId: ana.id, cortexType: 'birthday', field: 'birthday', oldValue: '1998-03-15', newValue: '1998-03-20' },
    { cortexId: 'a1', cortexType: 'assignment', field: 'deadline', oldValue: dayFromToday(20), newValue: dayFromToday(22) },
  ])
  await settle()

  assert.deepEqual(stored<Contact[]>(CONTACTS), [{ ...ana, birthday: '1999-05-05' }])
  assert.deepEqual(stored<Assignment[]>(ASSIGNMENTS), [labDue(30)])
})
