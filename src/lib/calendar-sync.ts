// Bidirectional calendar sync engine
// Manages mappings between Cortex entities (assignments, birthdays) and Calendar.app events
// Calendar.app syncs upstream to Google Calendar automatically

import { readStoreLatest, updateStoreValue } from './store'
import { localDate } from './date-utils'

// ─── Types ────────────────────────────────────────────────────────────────────

interface CalendarEventPayload {
  title: string
  startDate: string
  endDate?: string
  isAllDay: boolean
  calendar?: string
  notes?: string
  recurrence?: string
  skipDates?: string[] // "YYYY-MM-DD" occurrences of the series to leave out
  calendarColor?: string
  createCalendarIfMissing?: boolean
}

// The update payload is the Electron bridge's own, so the HTTP fallback below
// accepts exactly what IPC does (span included) instead of a copy that drifts.
type CalendarUpdatePayload = Parameters<NonNullable<Window['electronAPI']>['calendar']['updateEvent']>[1]

interface CalendarEventResult {
  id: string
  title: string
  startDate: string
  endDate: string
  calendar: string
  isAllDay: boolean
  notes: string
  lastModified: string
  recurrence: string
}

export interface CalendarMapping {
  cortexId: string
  cortexType: 'assignment' | 'birthday' | 'class'
  calendarEventId: string
  lastSyncedHash: string
  calendarLastModified: string
}

export interface CalendarSyncState {
  mappings: CalendarMapping[]
  lastPolled: string
  /** Set once the one-time span-bug repair below has run. */
  spanRepairDone?: boolean
}

// ── Sync health breadcrumbs ──────────────────────────────────────────────────
// The renderer console is invisible in the installed app, so sync failures
// used to vanish (the assignment leg was dead for 13 days with zero signal).
// Every catch below records its last error here; probes can read the key.
const HEALTH_KEY = 'cortex-calendar-sync-health'
export function reportSyncHealth(context: string, error?: unknown): void {
  const entry = {
    context,
    at: new Date().toISOString(),
    ...(error !== undefined ? { error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) } : {}),
  }
  // A functional update, so a record made just before is kept, not overwritten.
  try {
    updateStoreValue<Record<string, unknown>>(HEALTH_KEY, {}, (prev) => ({ ...prev, [error !== undefined ? 'lastError' : 'lastOk']: entry }))
  } catch { /* health reporting must never throw */ }
}

// The shapes sync needs from each store; use-calendar-sync reads the stores with these.
export interface AssignmentLike {
  id: string
  name: string
  courseId: string
  deadline?: string
  done: boolean
  notes?: string
}

export interface ContactLike {
  id: string
  name: string
  birthday: string
}

export interface CourseLike {
  id: string
  name: string
}

// A recurring weekly class meeting (e.g. "Cálculo 3, Mon/Wed 10:00–11:30, all term").
export interface ClassLike {
  id: string
  courseName: string
  days: number[]    // weekday indexes, 0 = Monday … 6 = Sunday
  startTime: string // "HH:MM" (24h, local)
  endTime: string   // "HH:MM"
  room?: string
  termStart: string // "YYYY-MM-DD" — first week of classes
  termEnd: string   // "YYYY-MM-DD" — last week of classes (recurrence stops here)
  skipDates?: string[] // "YYYY-MM-DD" days with no class, e.g. public holidays
}

// ─── Constants ────────────────────────────────────────────────────────────────

const STORE_KEY = 'cortex-calendar-sync'
const DEFAULT_STATE: CalendarSyncState = { mappings: [], lastPolled: '' }

// Classes sync into their own calendar so they show up purple (EventKit colors
// per-calendar, not per-event). The helper creates it on demand with this color.
const CLASSES_CALENDAR = 'Classes (Cortex)'
const CLASSES_COLOR = '#8B5CF6' // tailwind purple-500
const EXAMS_CALENDAR = 'Exams (Cortex)'
const EXAMS_COLOR = '#EF4444' // tailwind red-500
const BIRTHDAYS_CALENDAR = 'Birthdays (Cortex)'
const BIRTHDAYS_COLOR = '#FBBF24' // tailwind amber-400 (yellow)
const BYDAY_TOKENS = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'] // index 0=Mon … 6=Sun

/** Filler words that shouldn't earn an initial in a course code. */
const CODE_STOPWORDS = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'y', 'e', 'a', 'of', 'the', 'and', 'in'])

/**
 * "Organización de Computadores" → "OC", "Cálculo 3" → "C3".
 * The all-day row is narrow: a full course name in front eats the width before
 * the assignment name is visible, which is what made these unreadable.
 */
export function courseCode(courseName: string): string {
  const words = String(courseName || '').trim().split(/[\s_-]+/).filter(Boolean)
  if (words.length === 0) return '?'
  const significant = words.filter((w) => !CODE_STOPWORDS.has(w.toLowerCase()))
  const source = significant.length > 0 ? significant : words
  // Digits carry meaning ("Cálculo 3" → C3), so keep them whole.
  const code = source.map((w) => (/^\d+$/.test(w) ? w : [...w][0].toUpperCase())).join('')
  return code.slice(0, 4) || '?'
}

/** Deadline event title: short course code, then the assignment. */
export function deadlineTitle(courseName: string, assignmentName: string): string {
  return `${courseCode(courseName)} · ${assignmentName}`
}

type MarkerKind = 'assignment' | 'birthday' | 'class'

/** Pulls the entity id Cortex stamps into a deadline, birthday or class event's notes. */
function markerId(kind: MarkerKind, notes: string | undefined): string | null {
  const m = new RegExp(`cortex:${kind}:(\\S+)`).exec(notes || '')
  return m ? m[1] : null
}

/**
 * The events in `calendar` that carry this entity's marker, each once: a range
 * read returns one entry per occurrence of a recurring event. Throws when the
 * read gave no list, so a failed read never looks like an empty calendar.
 */
function markedEvents(events: unknown, calendar: string, kind: MarkerKind, id: string): CalendarEventResult[] {
  if (!Array.isArray(events)) throw new Error(`Calendar lookup for ${kind} ${id} returned no event list`)
  const found = new Map<string, CalendarEventResult>()
  for (const evt of events as CalendarEventResult[]) {
    if (evt.calendar === calendar && markerId(kind, evt.notes) === id && !found.has(evt.id)) found.set(evt.id, evt)
  }
  return [...found.values()]
}

// A class day (0 = Monday … 6 = Sunday) for a weekday as Date.getDay() counts it.
export const classDayOf = (jsDay: number): number => (jsDay + 6) % 7

// First calendar date on/after termStart whose weekday is one of `days`.
function firstClassDate(termStart: string, days: number[]): string {
  const start = new Date(termStart + 'T00:00:00')
  for (let i = 0; i < 7; i++) {
    const d = new Date(start)
    d.setDate(start.getDate() + i)
    if (days.includes(classDayOf(d.getDay()))) return localDate(d)
  }
  return termStart
}

/**
 * The skip dates that remove a meeting: real dates inside the term that fall
 * on one of the class's weekdays, sorted and without repeats. Any other entry
 * can't change the series, so it doesn't count.
 */
export function classSkipDates(cls: Pick<ClassLike, 'days' | 'termStart' | 'termEnd' | 'skipDates'>): string[] {
  const meetings = new Set<string>()
  for (const date of cls.skipDates ?? []) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < cls.termStart || date > cls.termEnd) continue
    const day = new Date(`${date}T00:00:00`)
    if (localDate(day) !== date) continue // e.g. 2027-02-30
    if (cls.days.includes(classDayOf(day.getDay()))) meetings.add(date)
  }
  return [...meetings].sort()
}

// ─── Hash ─────────────────────────────────────────────────────────────────────

function syncHash(fields: Record<string, string | undefined>): string {
  const json = JSON.stringify(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)))
  // btoa alone throws InvalidCharacterError on non-Latin1 input (em-dashes and
  // similar in assignment titles), which killed every sync for those items —
  // encode to UTF-8 bytes first. Formula change invalidates stored hashes once,
  // causing a single harmless re-update of already-mapped events.
  return btoa(String.fromCharCode(...new TextEncoder().encode(json)))
}

// ─── State Management ─────────────────────────────────────────────────────────

// Several clients write this table (the desktop window and browser/phone
// clients on the HTTP API), so it is read fresh on every sync, with this
// window's unflushed updates applied, and each change is saved as a functional
// update to its own entry. Writing back a cached copy of the whole table would
// erase entries another client added.
let _syncLock = false

function normalizeState(value: CalendarSyncState | null | undefined): CalendarSyncState {
  if (!value || typeof value !== 'object' || !Array.isArray(value.mappings)) return { ...DEFAULT_STATE, mappings: [] }
  return value
}

/**
 * One-time repair for the `.thisEvent` span bug.
 *
 * Every birthday update made under that bug detached an occurrence instead of
 * moving the series — and still recorded a current `lastSyncedHash`. So the
 * hash check short-circuits and the sync never retries, leaving the yearly
 * series stuck on the old date forever. Clearing those hashes makes the next
 * pass re-issue the update, which now moves the whole series and restores the
 * FREQ=YEARLY rule.
 *
 * Only birthdays are affected: assignments and exams are one-off events, where
 * the old span behaved correctly. Safe to apply twice: once the flag is set it
 * changes nothing.
 */
function repairSpanBugHashes(state: CalendarSyncState): CalendarSyncState {
  if (state.spanRepairDone) return state
  return {
    ...state,
    spanRepairDone: true,
    mappings: state.mappings.map((m) =>
      m.cortexType === 'birthday' ? { ...m, lastSyncedHash: '' } : m,
    ),
  }
}

async function getState(): Promise<CalendarSyncState> {
  const state = normalizeState(await readStoreLatest<CalendarSyncState>(STORE_KEY, DEFAULT_STATE))
  if (state.spanRepairDone) return state
  // Saved as a functional update like every other change to this table, so a
  // mapping another client added in the meantime is repaired, not erased.
  updateStoreValue(STORE_KEY, DEFAULT_STATE, (prev) => repairSpanBugHashes(normalizeState(prev)))
  return repairSpanBugHashes(state)
}

// Contacts, assignments and classes number their ids independently (an
// assignment and a contact can both be "p4"), so a mapping is identified by
// its type and id together, never by the id alone.
type CortexType = CalendarMapping['cortexType']

function mappingKey(m: Pick<CalendarMapping, 'cortexType' | 'cortexId'>): string {
  return `${m.cortexType}:${m.cortexId}`
}

function isMapping(m: CalendarMapping, cortexType: CortexType, cortexId: string): boolean {
  return m.cortexType === cortexType && m.cortexId === cortexId
}

function saveMapping(mapping: CalendarMapping): void {
  updateStoreValue(STORE_KEY, DEFAULT_STATE, (prev) => upsertMapping(normalizeState(prev), mapping))
}

function dropMapping(cortexType: CortexType, cortexId: string): void {
  updateStoreValue(STORE_KEY, DEFAULT_STATE, (prev) => removeMapping(normalizeState(prev), cortexType, cortexId))
}

function findMapping(state: CalendarSyncState, cortexType: CortexType, cortexId: string): CalendarMapping | undefined {
  return state.mappings.find((m) => isMapping(m, cortexType, cortexId))
}

function upsertMapping(state: CalendarSyncState, mapping: CalendarMapping): CalendarSyncState {
  const idx = state.mappings.findIndex((m) => isMapping(m, mapping.cortexType, mapping.cortexId))
  const mappings = [...state.mappings]
  if (idx >= 0) mappings[idx] = mapping
  else mappings.push(mapping)
  return { ...state, mappings }
}

function removeMapping(state: CalendarSyncState, cortexType: CortexType, cortexId: string): CalendarSyncState {
  return { ...state, mappings: state.mappings.filter((m) => !isMapping(m, cortexType, cortexId)) }
}

// ─── Calendar API abstraction (works via Electron IPC or HTTP) ────────────────

let calendarAccess: Promise<boolean> | null = null
/**
 * Only the Mac can write to Apple Calendar. The Windows desktop serves a saved copy, to its own
 * window and to browser pages alike, so the desktop answers. An unreachable one is asked again.
 */
export function canWriteCalendar(): Promise<boolean> {
  const desktop = typeof window === 'undefined' ? undefined : window.electronAPI
  if (desktop?.calendar) return Promise.resolve(desktop.platform !== 'win32')
  return calendarAccess ??= fetch('/api/calendar/access')
    .then(async (res) => (await res.json()).writable !== false)
    .catch(() => { calendarAccess = null; return false })
}

async function calendarAPI() {
  if (window.electronAPI?.calendar) {
    return {
      create: window.electronAPI.calendar.createEvent,
      update: window.electronAPI.calendar.updateEvent,
      delete: window.electronAPI.calendar.deleteEvent,
      getEventsInRange: window.electronAPI.calendar.getEventsInRange,
      getEvent: window.electronAPI.calendar.getEvent,
    }
  }
  // HTTP fallback for browser/PWA
  return {
    create: async (payload: CalendarEventPayload) => {
      const res = await fetch('/api/calendar/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      return res.json()
    },
    update: async (eventId: string, payload: CalendarUpdatePayload) => {
      const res = await fetch(`/api/calendar/update/${encodeURIComponent(eventId)}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      return res.json()
    },
    delete: async (eventId: string) => {
      const res = await fetch(`/api/calendar/delete/${encodeURIComponent(eventId)}`, { method: 'POST' })
      return res.json()
    },
    getEventsInRange: async (start: string, end: string) => {
      const res = await fetch(`/api/calendar/events?start=${start}&end=${end}`)
      return res.json()
    },
    getEvent: async () => {
      return null as CalendarEventResult | null
    },
  }
}

// ─── Push: Cortex → Calendar ──────────────────────────────────────────────────

export async function syncAssignmentToCalendar(
  assignment: AssignmentLike,
  courseName: string,
  action: 'upsert' | 'delete'
): Promise<void> {
  if (!(await canWriteCalendar()) || _syncLock) return
  _syncLock = true
  try {
    const api = await calendarAPI()
    const state = await getState()

    if (action === 'delete') {
      const mapping = findMapping(state, 'assignment', assignment.id)
      if (mapping) {
        await api.delete(mapping.calendarEventId)
        dropMapping('assignment', assignment.id)
      }
      return
    }

    // Skip assignments without deadlines
    if (!assignment.deadline) {
      // If there was a mapping and deadline was removed, delete the event
      const existing = findMapping(state, 'assignment', assignment.id)
      if (existing) {
        await api.delete(existing.calendarEventId)
        dropMapping('assignment', assignment.id)
      }
      return
    }

    const title = deadlineTitle(courseName, assignment.name)
    const hash = syncHash({ title, deadline: assignment.deadline })
    const existing = findMapping(state, 'assignment', assignment.id)

    // Nothing changed
    if (existing && existing.lastSyncedHash === hash) return

    const payload: CalendarEventPayload = {
      title,
      startDate: assignment.deadline,
      isAllDay: true,
      calendar: EXAMS_CALENDAR,
      calendarColor: EXAMS_COLOR,
      createCalendarIfMissing: true,
      notes: `cortex:assignment:${assignment.id}`,
    }

    if (existing) {
      // Update existing event
      await api.update(existing.calendarEventId, payload)
      saveMapping({ ...existing, lastSyncedHash: hash, calendarLastModified: new Date().toISOString() })
    } else {
      // Create new event
      const result = await api.create(payload)
      if (result.success && result.id) {
        saveMapping({
          cortexId: assignment.id,
          cortexType: 'assignment',
          calendarEventId: result.id,
          lastSyncedHash: hash,
          calendarLastModified: new Date().toISOString(),
        })
      }
    }
  } catch (e) {
    console.error('[Cortex] Calendar sync error (assignment):', e)
    reportSyncHealth('assignment-sync', e)
  } finally {
    _syncLock = false
  }
}

/** The contact's next birthday occurrence: the stored date, or its next anniversary on/after today. */
function nextBirthdayOccurrence(birthday: string): Date {
  const [y, m, d] = birthday.slice(0, 10).split('-').map(Number)
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const stored = new Date(y, m - 1, d)
  if (stored >= today) return stored
  const thisYear = new Date(today.getFullYear(), m - 1, d)
  return thisYear >= today ? thisYear : new Date(today.getFullYear() + 1, m - 1, d)
}

/**
 * Finds the birthday events Cortex already made for this contact, oldest first.
 * The few days around the next occurrence are enough to find them. Throws when
 * the read fails, so a broken read never leads to creating another event.
 */
async function findBirthdayEvents(
  api: Awaited<ReturnType<typeof calendarAPI>>,
  contact: ContactLike
): Promise<CalendarEventResult[]> {
  const day = nextBirthdayOccurrence(contact.birthday)
  const events = await api.getEventsInRange(localDate(addDays(day, -2)), localDate(addDays(day, 3)))
  return markedEvents(events, BIRTHDAYS_CALENDAR, 'birthday', contact.id).sort((a, b) =>
    (a.lastModified || '').localeCompare(b.lastModified || '') || a.id.localeCompare(b.id))
}

export async function syncBirthdayToCalendar(
  contact: ContactLike,
  action: 'upsert' | 'delete'
): Promise<void> {
  if (!(await canWriteCalendar()) || _syncLock) return
  _syncLock = true
  try {
    const api = await calendarAPI()
    const state = await getState()

    if (action === 'delete') {
      const mapping = findMapping(state, 'birthday', contact.id)
      if (mapping) {
        await api.delete(mapping.calendarEventId)
        dropMapping('birthday', contact.id)
      }
      return
    }

    if (!contact.birthday) {
      const existing = findMapping(state, 'birthday', contact.id)
      if (existing) {
        await api.delete(existing.calendarEventId)
        dropMapping('birthday', contact.id)
      }
      return
    }

    const title = `Birthday: ${contact.name}`
    const hash = syncHash({ title, birthday: contact.birthday })
    const existing = findMapping(state, 'birthday', contact.id)

    if (existing && existing.lastSyncedHash === hash) return

    const payload: CalendarEventPayload = {
      title,
      startDate: contact.birthday,
      isAllDay: true,
      calendar: BIRTHDAYS_CALENDAR,
      calendarColor: BIRTHDAYS_COLOR,
      createCalendarIfMissing: true,
      notes: `cortex:birthday:${contact.id}`,
      recurrence: 'FREQ=YEARLY',
    }

    if (existing) {
      await api.update(existing.calendarEventId, payload)
      saveMapping({ ...existing, lastSyncedHash: hash, calendarLastModified: new Date().toISOString() })
      return
    }

    // No mapping: adopt the event Cortex already made (from another client, or
    // before the mapping was lost) instead of creating a duplicate.
    const [found] = await findBirthdayEvents(api, contact)
    if (found) {
      const occurrence = localDate(new Date(found.startDate)).slice(5, 10)
      const upToDate = found.title === title && occurrence === contact.birthday.slice(5, 10)
      if (!upToDate) await api.update(found.id, payload)
      saveMapping({
        cortexId: contact.id,
        cortexType: 'birthday',
        calendarEventId: found.id,
        lastSyncedHash: hash,
        calendarLastModified: new Date().toISOString(),
      })
    } else {
      const result = await api.create(payload)
      if (result.success && result.id) {
        saveMapping({
          cortexId: contact.id,
          cortexType: 'birthday',
          calendarEventId: result.id,
          lastSyncedHash: hash,
          calendarLastModified: new Date().toISOString(),
        })
      }
    }
  } catch (e) {
    console.error('[Cortex] Calendar sync error (birthday):', e)
    reportSyncHealth('birthday-sync', e)
  } finally {
    _syncLock = false
  }
}

/**
 * The series Cortex already made for this class, found by the marker in their
 * notes anywhere in the term. Throws when the read fails, so a calendar that
 * can't be read never gets a second series.
 */
async function findClassSeries(
  api: Awaited<ReturnType<typeof calendarAPI>>,
  cls: ClassLike
): Promise<string[]> {
  const dayAfterTerm = addDays(new Date(`${cls.termEnd}T00:00:00`), 1)
  const events = await api.getEventsInRange(cls.termStart, localDate(dayAfterTerm))
  return markedEvents(events, CLASSES_CALENDAR, 'class', cls.id).map((evt) => evt.id)
}

/**
 * Removes a class's mapped series and drops the mapping once it is gone. A
 * failed delete means the series is already gone only when the calendar can
 * still be read; otherwise the read throws and the mapping stays, so a later
 * sync removes the series.
 */
async function removeClassSeries(
  api: Awaited<ReturnType<typeof calendarAPI>>,
  classId: string,
  eventId: string
): Promise<void> {
  const removed = await api.delete(eventId)
  if (!removed?.success) {
    const today = new Date()
    await api.getEventsInRange(localDate(today), localDate(addDays(today, 1)))
  }
  dropMapping('class', classId)
}

export async function syncClassToCalendar(
  cls: ClassLike,
  action: 'upsert' | 'delete'
): Promise<void> {
  if (!(await canWriteCalendar()) || _syncLock) return
  _syncLock = true
  try {
    const api = await calendarAPI()
    const state = await getState()

    if (action === 'delete') {
      const mapping = findMapping(state, 'class', cls.id)
      if (mapping) await removeClassSeries(api, cls.id, mapping.calendarEventId)
      return
    }

    // A class needs at least one weekday, a start time, and a term to recur over.
    const validDays = (cls.days || []).filter((d) => d >= 0 && d <= 6)
    if (validDays.length === 0 || !cls.startTime || !cls.termStart || !cls.termEnd || !cls.courseName.trim()) {
      const existing = findMapping(state, 'class', cls.id)
      if (existing) await removeClassSeries(api, cls.id, existing.calendarEventId)
      return
    }

    const first = firstClassDate(cls.termStart, validDays)
    const startISO = new Date(`${first}T${cls.startTime}:00`).toISOString()
    const endISO = new Date(`${first}T${cls.endTime || cls.startTime}:00`).toISOString()
    const byday = [...validDays].sort((a, b) => a - b).map((d) => BYDAY_TOKENS[d]).join(',')
    const until = cls.termEnd.replace(/-/g, '')
    const recurrence = `FREQ=WEEKLY;BYDAY=${byday};UNTIL=${until}`

    const title = `Class: ${cls.courseName.trim()}${cls.room ? ` · ${cls.room}` : ''}`
    const notes = `cortex:class:${cls.id}${cls.room ? `\nRoom: ${cls.room}` : ''}`
    const skipDates = classSkipDates({ ...cls, days: validDays })
    // Only classes that skip a meeting hash it, so series synced before skip
    // dates existed keep their hash and aren't replaced.
    const hash = syncHash({ title, startISO, endISO, recurrence, notes, ...(skipDates.length ? { skipDates: skipDates.join(',') } : {}) })
    const existing = findMapping(state, 'class', cls.id)
    if (existing && existing.lastSyncedHash === hash) return

    const payload: CalendarEventPayload = {
      title,
      startDate: startISO,
      endDate: endISO,
      isAllDay: false,
      calendar: CLASSES_CALENDAR,
      calendarColor: CLASSES_COLOR,
      createCalendarIfMissing: true,
      notes,
      recurrence,
      ...(skipDates.length ? { skipDates } : {}),
    }

    // Recurrence/day/time changes can't be reliably patched in place, so the
    // series is replaced. Every series carrying this class's marker goes first,
    // so one whose mapping was lost is replaced rather than duplicated.
    const found = await findClassSeries(api, cls)
    for (const id of new Set([...found, ...(existing ? [existing.calendarEventId] : [])])) {
      const removed = await api.delete(id)
      // The mapped series may already be gone; one the read just found must go.
      if (!removed?.success && found.includes(id)) throw new Error(`Could not remove an old series of ${cls.courseName.trim()}`)
    }
    const result = await api.create(payload)
    // The series is saved even when a meeting couldn't be removed; record which
    // ones still show rather than replacing the series again on every poll.
    if (result.missedDates?.length) {
      reportSyncHealth('class-skip', `${cls.courseName.trim()} still meets on ${result.missedDates.join(', ')}`)
    }
    // A failed create keeps the mapping as it was; the next sync looks again.
    if (!result.success || !result.id) throw new Error(`Could not create the series of ${cls.courseName.trim()}`)
    saveMapping({
      cortexId: cls.id,
      cortexType: 'class',
      calendarEventId: result.id,
      lastSyncedHash: hash,
      calendarLastModified: new Date().toISOString(),
    })
  } catch (e) {
    console.error('[Cortex] Calendar sync error (class):', e)
    reportSyncHealth('class-sync', e)
  } finally {
    _syncLock = false
  }
}

// ─── Pull: Calendar → Cortex ──────────────────────────────────────────────────

export interface ExternalChange {
  cortexId: string
  cortexType: 'assignment' | 'birthday' | 'class'
  field: 'deadline' | 'birthday' | 'title' | 'deleted'
  oldValue?: string
  newValue?: string
}

/** The Cortex values a pull compares the calendar with. */
export interface PullSnapshot {
  assignments: AssignmentLike[]
  contacts: ContactLike[]
}

/**
 * The birthday a calendar day says, or null when it says the stored one. A
 * birthday event shows this year's occurrence, so only its month and day can
 * move the birthday: the birth year always stays.
 */
function birthdayFromCalendar(stored: string, day: string): string | null {
  const monthDay = day.slice(5)
  if (stored.slice(5, 10) === monthDay) return null
  // In a year without 29 February, its birthday shows on the 28th or on 1 March.
  if (stored.slice(5, 10) === '02-29' && !isLeapYear(Number(day.slice(0, 4))) && (monthDay === '02-28' || monthDay === '03-01')) return null
  return `${stored.slice(0, 4)}-${monthDay}`
}

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0
}

/**
 * Finds the deadlines and birthdays moved in the calendar since Cortex last
 * synced them. Each change carries the stored value it was compared with.
 */
export async function detectExternalChanges(snapshot: PullSnapshot): Promise<ExternalChange[]> {
  if (_syncLock) return []
  _syncLock = true
  try {
    const api = await calendarAPI()
    const state = await getState()
    const changes: ExternalChange[] = []

    if (state.mappings.length === 0) return []

    // Get events in a wide range covering all possible deadlines/birthdays
    const start = localDate(new Date(Date.now() - 30 * 86400000))
    const end = localDate(new Date(Date.now() + 365 * 86400000))
    const calendarEvents = await api.getEventsInRange(start, end)

    const calEventMap = new Map<string, CalendarEventResult>()
    for (const evt of calendarEvents) {
      calEventMap.set(evt.id, evt)
    }

    const deadlines = new Map(snapshot.assignments.map((a) => [a.id, a.deadline]))
    const birthdays = new Map(snapshot.contacts.map((c) => [c.id, c.birthday]))
    const changed = new Map<string, CalendarMapping>()

    for (const mapping of state.mappings) {
      const calEvent = calEventMap.get(mapping.calendarEventId)

      if (!calEvent) {
        // Event was deleted externally
        changes.push({ cortexId: mapping.cortexId, cortexType: mapping.cortexType, field: 'deleted' })
        continue
      }

      // Only a save after Cortex last synced the event can be a change made in
      // the calendar. Compared as instants: as text, EventKit's "…:12Z" sorts
      // after Cortex's "…:12.345Z", though it is the earlier time.
      if (Date.parse(calEvent.lastModified) > Date.parse(mapping.calendarLastModified)) {
        // All-day events start at local midnight, which east of UTC is the
        // previous UTC day, so the day is read in local time.
        const day = localDate(new Date(calEvent.startDate))

        if (mapping.cortexType === 'assignment') {
          const deadline = deadlines.get(mapping.cortexId)
          if (deadline && deadline !== day) {
            changes.push({ cortexId: mapping.cortexId, cortexType: 'assignment', field: 'deadline', oldValue: deadline, newValue: day })
            changed.set(mappingKey(mapping), { ...mapping, lastSyncedHash: syncHash({ title: calEvent.title, deadline: day }), calendarLastModified: calEvent.lastModified })
          }
        } else if (mapping.cortexType === 'birthday') {
          const stored = birthdays.get(mapping.cortexId)
          const birthday = stored ? birthdayFromCalendar(stored, day) : null
          if (stored && birthday) {
            changes.push({ cortexId: mapping.cortexId, cortexType: 'birthday', field: 'birthday', oldValue: stored, newValue: birthday })
            changed.set(mappingKey(mapping), { ...mapping, lastSyncedHash: syncHash({ title: calEvent.title, birthday }), calendarLastModified: calEvent.lastModified })
          }
        }
      }
    }

    if (changed.size > 0) {
      const lastPolled = new Date().toISOString()
      updateStoreValue(STORE_KEY, DEFAULT_STATE, (prev) => {
        const current = normalizeState(prev)
        const mappings = current.mappings.map((m) => changed.get(mappingKey(m)) ?? m)
        return { ...current, mappings, lastPolled }
      })
    }

    reportSyncHealth('external-pull')
    return changes
  } catch (e) {
    console.error('[Cortex] Calendar pull error:', e)
    reportSyncHealth('external-pull', e)
    return []
  } finally {
    _syncLock = false
  }
}

// ─── Batch sync (for initial reconciliation) ─────────────────────────────────

export async function reconcileAssignments(
  assignments: AssignmentLike[],
  courses: CourseLike[]
): Promise<void> {
  const courseMap = Object.fromEntries(courses.map((c) => [c.id, c.name]))
  for (const a of assignments) {
    if (a.deadline && !a.done) {
      await syncAssignmentToCalendar(a, courseMap[a.courseId] || a.courseId, 'upsert')
    } else if (a.done) {
      // Remove calendar events for graded/done assignments (keeps deadline in app data)
      await syncAssignmentToCalendar(a, courseMap[a.courseId] || a.courseId, 'delete')
    }
  }
  await pruneOrphanDeadlineEvents(assignments)
}

/** How far either side of today the orphan sweep looks. */
const PRUNE_BACK_DAYS = 365
const PRUNE_FORWARD_DAYS = 545
/**
 * EventKit's range predicate silently returns NOTHING once a span gets large
 * (a 2.5-year query comes back empty while a 1-year one returns thousands), so
 * the sweep is walked in slices rather than issued as one wide query — a single
 * wide call would make this prune a silent no-op.
 */
const PRUNE_CHUNK_DAYS = 180

function addDays(d: Date, n: number): Date {
  const out = new Date(d)
  out.setDate(out.getDate() + n)
  return out
}

/**
 * Deletes deadline events the mapping state can't account for.
 *
 * `reconcileClasses` prunes via the mapping table, which only catches entities
 * Cortex still remembers. Assignment ids that were re-seeded under new names
 * (deb2 → db2) leave events behind with no mapping at all, so one assignment
 * shows up twice on the calendar. This sweeps the calendar itself instead:
 * anything carrying a `cortex:assignment:` marker whose id is gone, or a second
 * event for an id we already track, gets removed.
 *
 * Events without the marker are left alone — those are the user's own.
 */
export async function pruneOrphanDeadlineEvents(assignments: AssignmentLike[]): Promise<number> {
  // An empty list is far more likely to be a failed read than a real empty
  // term — never let that wipe the calendar.
  if (assignments.length === 0) return 0
  try {
    const api = await calendarAPI()
    const state = await getState()
    const mapped = new Map(
      state.mappings.filter((m) => m.cortexType === 'assignment').map((m) => [m.cortexId, m.calendarEventId])
    )
    const live = new Set(assignments.map((a) => a.id))

    const windowStart = addDays(new Date(), -PRUNE_BACK_DAYS)
    const windowEnd = addDays(new Date(), PRUNE_FORWARD_DAYS)

    // Collect first, delete after — deleting mid-scan would shift the ranges.
    const doomed = new Map<string, CalendarEventResult>()
    for (let from = windowStart; from < windowEnd; from = addDays(from, PRUNE_CHUNK_DAYS)) {
      const to = addDays(from, PRUNE_CHUNK_DAYS) > windowEnd ? windowEnd : addDays(from, PRUNE_CHUNK_DAYS)
      const events: CalendarEventResult[] = (await api.getEventsInRange(localDate(from), localDate(to))) || []
      for (const evt of events) {
        if (evt.calendar !== EXAMS_CALENDAR) continue
        const id = markerId('assignment', evt.notes)
        if (!id) continue                                  // hand-made event — not ours to delete
        const keep = mapped.get(id)
        // Stale id, or a duplicate alongside the event we actually track.
        if (live.has(id) && (!keep || keep === evt.id)) continue
        doomed.set(evt.id, evt)                            // multi-day events span chunks — dedupe by id
      }
    }

    let removed = 0
    for (const id of doomed.keys()) {
      await api.delete(id)
      removed++
    }
    return removed
  } catch (e) {
    console.error('[Cortex] Calendar sync error (deadline prune):', e)
    reportSyncHealth('deadline-prune', e)
    return 0
  }
}

export async function reconcileBirthdays(
  contacts: ContactLike[]
): Promise<void> {
  for (const c of contacts) {
    if (c.birthday) {
      await syncBirthdayToCalendar(c, 'upsert')
    }
  }
}

export async function reconcileClasses(
  classes: ClassLike[]
): Promise<void> {
  for (const cls of classes) {
    await syncClassToCalendar(cls, 'upsert')
  }
  // Prune calendar events for classes removed elsewhere (e.g. via an MCP tool that
  // writes cortex-classes directly). Only when the list is non-empty, so a transient
  // or failed empty read can never mass-delete every class event.
  if (classes.length > 0) {
    const ids = new Set(classes.map((c) => c.id))
    const state = await getState()
    const orphans = state.mappings.filter((m) => m.cortexType === 'class' && !ids.has(m.cortexId))
    for (const m of orphans) {
      await syncClassToCalendar(
        { id: m.cortexId, courseName: '', days: [], startTime: '', endTime: '', termStart: '', termEnd: '' },
        'delete'
      )
    }
  }
}
