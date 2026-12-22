import { execFile, execSync } from 'child_process'
import fs from 'fs'
import path from 'path'
import { app } from 'electron'
import { cachedEvent, cachedRange, cachedToday } from './calendar-cache.js'

export { refreshCalendarCache } from './calendar-cache.js'

// ─── Types ────────────────────────────────────────────────────────────────────

export interface CalendarEvent {
  id?: string
  title: string
  startTime: string
  endTime: string
  calendar: string
  isAllDay: boolean
}

export interface CalendarEventFull {
  id: string
  title: string
  startDate: string   // ISO8601
  endDate: string     // ISO8601
  calendar: string
  isAllDay: boolean
  notes: string
  lastModified: string // ISO8601
  recurrence: string
}

export interface CreateEventPayload {
  title: string
  startDate: string   // ISO8601 or YYYY-MM-DD for all-day
  endDate?: string     // ISO8601 or YYYY-MM-DD for all-day
  isAllDay: boolean
  calendar?: string    // calendar title to target
  notes?: string
  recurrence?: string  // e.g. "FREQ=YEARLY", or "FREQ=WEEKLY;BYDAY=MO,WE;UNTIL=20261128"
  skipDates?: string[] // YYYY-MM-DD occurrences of the recurring event to leave out
  calendarColor?: string          // hex (e.g. "#8B5CF6") for a calendar created on demand
  createCalendarIfMissing?: boolean // create the target calendar (with calendarColor) if it doesn't exist
}

/**
 * Which occurrences an update touches. Defaults to the whole series
 * ("futureEvents"); pass "thisEvent" to deliberately detach a single
 * occurrence. Only meaningful for recurring events.
 */
export type UpdateSpan = 'thisEvent' | 'futureEvents'

export type UpdateEventPayload = Partial<CreateEventPayload> & { span?: UpdateSpan }

export interface BirthdayEntry {
  name: string
  birthday: string // YYYY-MM-DD
}

// ─── Swift-based calendar helper (EventKit CRUD) ──────────────────────────────

const SWIFT_SOURCE = `
import EventKit
import Foundation
import CoreGraphics

// ─── Helpers ──────────────────────────────────────────────────────

let store = EKEventStore()
let sem = DispatchSemaphore(value: 0)

if #available(macOS 14.0, *) {
    store.requestFullAccessToEvents { _, _ in sem.signal() }
} else {
    store.requestAccess(to: .event) { _, _ in sem.signal() }
}
sem.wait()

// Without full access EventKit reads come back empty and writes fail, which
// looks like an empty calendar. Fail instead, so callers can tell them apart.
let status = EKEventStore.authorizationStatus(for: .event)
let hasAccess: Bool
if #available(macOS 14.0, *) { hasAccess = status == .fullAccess } else { hasAccess = status == .authorized }
if !hasAccess {
    FileHandle.standardError.write("Calendar access not granted\\n".data(using: .utf8)!)
    exit(2)
}

let isoFmt = ISO8601DateFormatter()
isoFmt.formatOptions = [.withInternetDateTime]

// JS Date.toISOString() emits fractional seconds ("2026-07-13T15:30:00.000Z"),
// which .withInternetDateTime alone rejects — timed events (classes) need this.
let isoFmtFrac = ISO8601DateFormatter()
isoFmtFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]

let dayFmt = DateFormatter()
dayFmt.dateFormat = "yyyy-MM-dd"
dayFmt.timeZone = TimeZone.current

let timeFmt = DateFormatter()
timeFmt.dateFormat = "HH:mm"

func parseDate(_ s: String) -> Date? {
    return isoFmt.date(from: s) ?? isoFmtFrac.date(from: s) ?? dayFmt.date(from: s)
}

/// 23:59:59 on the same calendar day — the inclusive end an all-day EKEvent wants.
func endOfDay(_ d: Date) -> Date {
    let next = Calendar.current.date(byAdding: .day, value: 1, to: Calendar.current.startOfDay(for: d))!
    return Calendar.current.date(byAdding: .second, value: -1, to: next)!
}

func jsonString(_ s: String) -> String {
    let escaped = s
        .replacingOccurrences(of: "\\\\", with: "\\\\\\\\")
        .replacingOccurrences(of: "\\"", with: "\\\\\\"")
        .replacingOccurrences(of: "\\n", with: "\\\\n")
        .replacingOccurrences(of: "\\r", with: "\\\\r")
        .replacingOccurrences(of: "\\t", with: "\\\\t")
    return "\\"\\(escaped)\\""
}

func eventToJson(_ e: EKEvent) -> String {
    let id = e.calendarItemIdentifier ?? ""
    let title = e.title ?? "Untitled"
    let startISO = isoFmt.string(from: e.startDate)
    let endISO = isoFmt.string(from: e.endDate)
    let cal = e.calendar.title
    let notes = e.notes ?? ""
    let lastMod = e.lastModifiedDate != nil ? isoFmt.string(from: e.lastModifiedDate!) : ""
    var recur = ""
    if let rules = e.recurrenceRules, let rule = rules.first {
        switch rule.frequency {
        case .daily: recur = "FREQ=DAILY"
        case .weekly: recur = "FREQ=WEEKLY"
        case .monthly: recur = "FREQ=MONTHLY"
        case .yearly: recur = "FREQ=YEARLY"
        @unknown default: recur = ""
        }
    }
    return "{" +
        "\\"id\\":\\(jsonString(id))," +
        "\\"title\\":\\(jsonString(title))," +
        "\\"startDate\\":\\(jsonString(startISO))," +
        "\\"endDate\\":\\(jsonString(endISO))," +
        "\\"calendar\\":\\(jsonString(cal))," +
        "\\"isAllDay\\":\\(e.isAllDay)," +
        "\\"notes\\":\\(jsonString(notes))," +
        "\\"lastModified\\":\\(jsonString(lastMod))," +
        "\\"recurrence\\":\\(jsonString(recur))" +
    "}"
}

func findCalendar(_ title: String) -> EKCalendar? {
    return store.calendars(for: .event).first { $0.title == title }
}

func cgColorFromHex(_ hex: String) -> CGColor? {
    var s = hex
    if s.hasPrefix("#") { s = String(s.dropFirst()) }
    guard s.count == 6, let v = Int(s, radix: 16) else { return nil }
    let r = CGFloat((v >> 16) & 0xFF) / 255.0
    let g = CGFloat((v >> 8) & 0xFF) / 255.0
    let b = CGFloat(v & 0xFF) / 255.0
    return CGColor(srgbRed: r, green: g, blue: b, alpha: 1.0)
}

// Find a calendar by title, creating it (in a writable source, optionally
// colored) if it doesn't exist yet. Returns nil if creation fails.
func ensureCalendar(_ title: String, _ hex: String?) -> EKCalendar? {
    if let existing = findCalendar(title) { return existing }
    let cal = EKCalendar(for: .event, eventStore: store)
    cal.title = title
    // Create in a source that ALLOWS new calendars: iCloud or local ("On My Mac").
    // Google/Exchange sources reject programmatic calendar creation, so never use
    // defaultCalendarForNewEvents' source (it's often the Google account).
    let source = store.sources.first { $0.title == "iCloud" }
        ?? store.sources.first { $0.sourceType == .local }
    guard let src = source else { return nil }
    cal.source = src
    if let hex = hex, let color = cgColorFromHex(hex) { cal.cgColor = color }
    do { try store.saveCalendar(cal, commit: true); return cal }
    catch { return nil }
}

func weekdayFromToken(_ t: String) -> EKWeekday? {
    switch t.trimmingCharacters(in: .whitespaces).uppercased() {
    case "SU": return .sunday
    case "MO": return .monday
    case "TU": return .tuesday
    case "WE": return .wednesday
    case "TH": return .thursday
    case "FR": return .friday
    case "SA": return .saturday
    default: return nil
    }
}

// Return the value after a "KEY=" token in an RFC5545-ish string, up to the next ";".
func fieldAfter(_ src: String, _ key: String) -> String? {
    guard let r = src.range(of: key) else { return nil }
    let after = src[r.upperBound...]
    return after.split(separator: ";").first.map(String.init) ?? String(after)
}

func readJsonFromStdin() -> [String: Any]? {
    let data = FileHandle.standardInput.readDataToEndOfFile()
    guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
    return json
}

/// Build an EKRecurrenceRule from the RRULE subset Cortex emits:
/// FREQ (DAILY/WEEKLY/MONTHLY, else yearly), optional BYDAY=MO,WE,FR and
/// optional UNTIL=YYYYMMDD. Shared by create and update so a rule always
/// round-trips the same way.
func recurrenceRule(_ recurrence: String) -> EKRecurrenceRule {
    var freq: EKRecurrenceFrequency = .yearly
    if recurrence.contains("DAILY") { freq = .daily }
    else if recurrence.contains("WEEKLY") { freq = .weekly }
    else if recurrence.contains("MONTHLY") { freq = .monthly }

    // Optional BYDAY=MO,WE,FR — which weekdays a weekly event repeats on.
    var days: [EKRecurrenceDayOfWeek]? = nil
    if let byday = fieldAfter(recurrence, "BYDAY=") {
        let parsed = byday.split(separator: ",").compactMap { weekdayFromToken(String($0)) }.map { EKRecurrenceDayOfWeek($0) }
        if !parsed.isEmpty { days = parsed }
    }

    // Optional UNTIL=YYYYMMDD — bounds recurrence (e.g. term end).
    var recEnd: EKRecurrenceEnd? = nil
    if let until = fieldAfter(recurrence, "UNTIL=") {
        let ymd = String(until.prefix(8))
        let uf = DateFormatter()
        uf.dateFormat = "yyyyMMdd"
        uf.timeZone = TimeZone.current
        if let untilDate = uf.date(from: ymd) { recEnd = EKRecurrenceEnd(end: untilDate) }
    }

    return EKRecurrenceRule(recurrenceWith: freq, interval: 1, daysOfTheWeek: days, daysOfTheMonth: nil, monthsOfTheYear: nil, weeksOfTheYear: nil, daysOfTheYear: nil, setPositions: nil, end: recEnd)
}

// ─── Commands ─────────────────────────────────────────────────────

let args = CommandLine.arguments
let command = args.count > 1 ? args[1] : "read-today"

switch command {

case "read-today":
    let cal = Calendar.current
    let start = cal.startOfDay(for: Date())
    let end = cal.date(byAdding: .day, value: 1, to: start)!
    let pred = store.predicateForEvents(withStart: start, end: end, calendars: nil)
    let events = store.events(matching: pred).sorted { $0.startDate < $1.startDate }
    // Legacy format for backward compatibility + JSON with IDs
    let jsonEvents = events.map { eventToJson($0) }
    print("[\\(jsonEvents.joined(separator: ","))]")

case "create":
    guard let input = readJsonFromStdin() else {
        print("{\\"success\\":false,\\"error\\":\\"Invalid JSON input\\"}")
        exit(1)
    }
    let title = input["title"] as? String ?? "Untitled"
    // Infer all-day from the start value when the caller stays silent: a bare
    // "YYYY-MM-DD" is a day, a full ISO datetime is a timed block. Defaulting to
    // true swallowed the clock on any MCP/HTTP caller that omitted the flag —
    // "Night grind 18:30-01:00" silently became a two-day all-day banner.
    let isAllDay = input["isAllDay"] as? Bool ?? !((input["startDate"] as? String ?? "").contains("T"))
    let notes = input["notes"] as? String ?? ""
    let recurrence = input["recurrence"] as? String
    let calTitle = input["calendar"] as? String
    let calColorHex = input["calendarColor"] as? String
    let createCalIfMissing = input["createCalendarIfMissing"] as? Bool ?? false

    guard let startStr = input["startDate"] as? String, let startDate = parseDate(startStr) else {
        print("{\\"success\\":false,\\"error\\":\\"Invalid startDate\\"}")
        exit(1)
    }
    let endDate: Date
    if let endStr = input["endDate"] as? String, let d = parseDate(endStr) {
        endDate = d
    } else if isAllDay {
        // EventKit reads an all-day endDate as the last day INCLUSIVE, so
        // start + 1 day renders a two-day banner for a one-day deadline.
        // End at 23:59:59 on the start day instead.
        endDate = endOfDay(startDate)
    } else {
        endDate = Calendar.current.date(byAdding: .hour, value: 1, to: startDate)!
    }

    let event = EKEvent(eventStore: store)
    event.title = title
    event.startDate = startDate
    event.endDate = endDate
    event.isAllDay = isAllDay
    event.notes = notes

    if let calTitle = calTitle, !calTitle.isEmpty {
        if let targetCal = findCalendar(calTitle) {
            event.calendar = targetCal
        } else if createCalIfMissing {
            // Must land in its own calendar — fail rather than pollute the default
            // (Google) calendar if we can't create it.
            guard let created = ensureCalendar(calTitle, calColorHex) else {
                print("{\\"success\\":false,\\"error\\":\\(jsonString("Could not create calendar: " + calTitle))}")
                exit(1)
            }
            event.calendar = created
        } else {
            event.calendar = store.defaultCalendarForNewEvents
        }
    } else {
        event.calendar = store.defaultCalendarForNewEvents
    }

    if let recurrence = recurrence {
        event.addRecurrenceRule(recurrenceRule(recurrence))
    }

    do {
        try store.save(event, span: .thisEvent)
    } catch {
        print("{\\"success\\":false,\\"error\\":\\(jsonString(error.localizedDescription))}")
        exit(1)
    }
    let id = event.calendarItemIdentifier ?? ""

    // skipDates (YYYY-MM-DD) leave single meetings out of a recurring series,
    // e.g. a class on a public holiday. Removing an occurrence with .thisEvent
    // stores it as an exception on the series. Dates with no occurrence to
    // remove are reported back as missedDates.
    var missed: [String] = []
    if recurrence != nil, let skips = input["skipDates"] as? [String], !skips.isEmpty {
        for ymd in skips {
            guard let day = dayFmt.date(from: ymd) else { missed.append(ymd); continue }
            let from = Calendar.current.startOfDay(for: day)
            let to = Calendar.current.date(byAdding: .day, value: 1, to: from)!
            let pred = store.predicateForEvents(withStart: from, end: to, calendars: [event.calendar])
            let hits = store.events(matching: pred).filter { $0.eventIdentifier == event.eventIdentifier }
            if hits.isEmpty { missed.append(ymd); continue }
            do {
                for hit in hits { try store.remove(hit, span: .thisEvent, commit: false) }
            } catch {
                missed.append(ymd)
            }
        }
        do { try store.commit() } catch { missed = skips }
    }
    let missedJson = missed.map { jsonString($0) }.joined(separator: ",")
    print("{\\"success\\":true,\\"id\\":\\(jsonString(id)),\\"missedDates\\":[\\(missedJson)]}")

case "update":
    guard args.count > 2 else {
        print("{\\"success\\":false,\\"error\\":\\"Missing event ID\\"}")
        exit(1)
    }
    let eventId = args[2]
    guard let event = store.calendarItem(withIdentifier: eventId) as? EKEvent else {
        print("{\\"success\\":false,\\"error\\":\\"Event not found\\"}")
        exit(1)
    }
    guard let input = readJsonFromStdin() else {
        print("{\\"success\\":false,\\"error\\":\\"Invalid JSON input\\"}")
        exit(1)
    }

    if let title = input["title"] as? String { event.title = title }
    if let notes = input["notes"] as? String { event.notes = notes }
    if let isAllDay = input["isAllDay"] as? Bool { event.isAllDay = isAllDay }
    if let startStr = input["startDate"] as? String, let d = parseDate(startStr) { event.startDate = d }
    if let endStr = input["endDate"] as? String, let d = parseDate(endStr) {
        event.endDate = d
    } else if let startStr = input["startDate"] as? String, let d = parseDate(startStr) {
        if event.isAllDay {
            // Same inclusive-end rule as the create path — see endOfDay().
            event.endDate = endOfDay(d)
        } else {
            event.endDate = Calendar.current.date(byAdding: .hour, value: 1, to: d)!
        }
    }

    // Replace the recurrence rule when one is supplied. Without this an event
    // the old .thisEvent bug had already detached could never be made repeating
    // again: its rule was gone, so the birthday sync would keep moving a
    // one-off and reporting success. Passing no recurrence leaves the existing
    // rule untouched.
    if let recurrence = input["recurrence"] as? String {
        for rule in event.recurrenceRules ?? [] { event.removeRecurrenceRule(rule) }
        if !recurrence.isEmpty { event.addRecurrenceRule(recurrenceRule(recurrence)) }
    }

    // An update means "move the series" unless the caller explicitly asks to
    // detach one occurrence. EventKit reads .thisEvent as "change only this
    // occurrence", which silently splits a copy off a recurring event and
    // leaves the rest of the series behind — never what a sync wants, and it
    // reports success either way. Harmless for one-off events, where the two
    // spans are equivalent.
    let span: EKSpan = (input["span"] as? String) == "thisEvent" ? .thisEvent : .futureEvents

    do {
        try store.save(event, span: span)
        print("{\\"success\\":true}")
    } catch {
        print("{\\"success\\":false,\\"error\\":\\(jsonString(error.localizedDescription))}")
        exit(1)
    }

case "delete":
    guard args.count > 2 else {
        print("{\\"success\\":false,\\"error\\":\\"Missing event ID\\"}")
        exit(1)
    }
    let eventId = args[2]
    guard let event = store.calendarItem(withIdentifier: eventId) as? EKEvent else {
        print("{\\"success\\":false,\\"error\\":\\"Event not found\\"}")
        exit(1)
    }
    do {
        // .futureEvents removes the whole recurring series (single events are unaffected).
        try store.remove(event, span: .futureEvents)
        print("{\\"success\\":true}")
    } catch {
        print("{\\"success\\":false,\\"error\\":\\(jsonString(error.localizedDescription))}")
        exit(1)
    }

case "read-range":
    guard args.count > 3,
          let start = parseDate(args[2]),
          let end = parseDate(args[3]) else {
        print("[]")
        exit(1)
    }
    let pred = store.predicateForEvents(withStart: start, end: end, calendars: nil)
    let events = store.events(matching: pred).sorted { $0.startDate < $1.startDate }
    let jsonEvents = events.map { eventToJson($0) }
    print("[\\(jsonEvents.joined(separator: ","))]")

case "get":
    guard args.count > 2 else {
        print("{\\"error\\":\\"Missing event ID\\"}")
        exit(1)
    }
    let eventId = args[2]
    if let event = store.calendarItem(withIdentifier: eventId) as? EKEvent {
        print(eventToJson(event))
    } else {
        print("{\\"error\\":\\"Event not found\\"}")
        exit(1)
    }

default:
    print("{\\"error\\":\\"Unknown command: \\(command)\\"}")
    exit(1)
}
`

let binaryPath: string | null = null

function ensureBinary(): string {
  if (binaryPath && fs.existsSync(binaryPath)) return binaryPath

  const dir = app.getPath('userData')
  const src = path.join(dir, 'cal-helper.swift')
  const bin = path.join(dir, 'cal-helper')

  // Recompile if source changed
  const existing = fs.existsSync(src) ? fs.readFileSync(src, 'utf-8') : ''
  if (existing !== SWIFT_SOURCE || !fs.existsSync(bin)) {
    fs.writeFileSync(src, SWIFT_SOURCE)
    try {
      execSync(`swiftc -O "${src}" -o "${bin}" -framework EventKit -framework Foundation`, { timeout: 60000 })
    } catch (e) {
      console.error('[Cortex] Failed to compile calendar helper:', e)
      return ''
    }
  }

  binaryPath = bin
  return bin
}

// ─── Helper: run binary with command + optional stdin ─────────────────────────

function runCalHelper(args: string[], stdin?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const bin = ensureBinary()
    if (!bin) { reject(new Error('Calendar helper not available')); return }

    // A year of events across every calendar runs well past execFile's 1 MB
    // default, which failed the external-change pull on every poll.
    const child = execFile(bin, args, { timeout: 10000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) {
        console.error(`[Cortex] Calendar helper error (${args[0]}):`, error.message, stderr)
        reject(error)
        return
      }
      resolve(stdout.trim())
    })

    if (stdin && child.stdin) {
      child.stdin.write(stdin)
      child.stdin.end()
    }
  })
}

// ─── Public API ───────────────────────────────────────────────────────────────

export function getTodayEvents(): Promise<CalendarEvent[]> {
  if (process.platform === 'win32') return cachedToday()
  return runCalHelper(['read-today']).then((stdout) => {
    try {
      const events: CalendarEventFull[] = JSON.parse(stdout)
      return events.map((e) => ({
        id: e.id,
        title: e.title,
        startTime: e.startDate.includes('T') ? e.startDate.slice(11, 16) : '00:00',
        endTime: e.endDate.includes('T') ? e.endDate.slice(11, 16) : '00:00',
        calendar: e.calendar,
        isAllDay: e.isAllDay,
      }))
    } catch (e) {
      console.error('[Cortex] Calendar parse error:', e)
      return []
    }
  }).catch(() => [])
}

export function createCalendarEvent(payload: CreateEventPayload): Promise<{ id: string; success: boolean; missedDates?: string[] }> {
  if (process.platform === 'win32') return Promise.resolve({ id: '', success: false })
  const input = JSON.stringify(payload)
  return runCalHelper(['create'], input).then((stdout) => {
    const result = JSON.parse(stdout)
    // Skip dates the helper found no occurrence for, so they still show.
    const missedDates = Array.isArray(result.missedDates) ? result.missedDates.filter((d: unknown) => typeof d === 'string') : []
    return { id: result.id || '', success: result.success === true, ...(missedDates.length ? { missedDates } : {}) }
  }).catch((e) => {
    console.error('[Cortex] Create event error:', e)
    return { id: '', success: false }
  })
}

export function updateCalendarEvent(eventId: string, payload: UpdateEventPayload): Promise<{ success: boolean }> {
  if (process.platform === 'win32') return Promise.resolve({ success: false })
  const input = JSON.stringify(payload)
  return runCalHelper(['update', eventId], input).then((stdout) => {
    const result = JSON.parse(stdout)
    return { success: result.success === true }
  }).catch((e) => {
    console.error('[Cortex] Update event error:', e)
    return { success: false }
  })
}

export function deleteCalendarEvent(eventId: string): Promise<{ success: boolean }> {
  if (process.platform === 'win32') return Promise.resolve({ success: false })
  return runCalHelper(['delete', eventId]).then((stdout) => {
    const result = JSON.parse(stdout)
    return { success: result.success === true }
  }).catch((e) => {
    console.error('[Cortex] Delete event error:', e)
    return { success: false }
  })
}

// A failed read rejects so callers can tell it apart from an empty calendar.
// The birthday sync creates an event when it finds none, so a timeout that
// looked like "no events" would make it create a duplicate.
export function getEventsInRange(start: string, end: string): Promise<CalendarEventFull[]> {
  if (process.platform === 'win32') return cachedRange(start, end)
  return runCalHelper(['read-range', start, end]).then((stdout) => {
    try {
      return JSON.parse(stdout) as CalendarEventFull[]
    } catch (e) {
      console.error('[Cortex] Read range parse error:', e)
      throw e
    }
  })
}

export function getCalendarEvent(eventId: string): Promise<CalendarEventFull | null> {
  if (process.platform === 'win32') return cachedEvent(eventId)
  return runCalHelper(['get', eventId]).then((stdout) => {
    const result = JSON.parse(stdout)
    if (result.error) return null
    return result as CalendarEventFull
  }).catch(() => null)
}

// ─── Birthday sync (legacy AppleScript — kept for fallback) ───────────────────

export function syncBirthdays(birthdays: BirthdayEntry[], calendarEmail?: string): Promise<{ created: number; skipped: number }> {
  if (process.platform === 'win32') return Promise.resolve({ created: 0, skipped: birthdays.length })
  if (birthdays.length === 0) return Promise.resolve({ created: 0, skipped: 0 })

  const eventBlocks = birthdays.map((b) => {
    const [year, month, day] = b.birthday.split('-').map(Number)
    const title = `Birthday: ${b.name}`
    return `
      set eventTitle to "${title.replace(/"/g, '\\"')}"
      set alreadyExists to false
      repeat with evt in (every event of targetCal whose summary is eventTitle)
        set alreadyExists to true
        exit repeat
      end repeat
      if not alreadyExists then
        set bdayDate to current date
        set year of bdayDate to ${year}
        set month of bdayDate to ${month}
        set day of bdayDate to ${day}
        set hours of bdayDate to 0
        set minutes of bdayDate to 0
        set seconds of bdayDate to 0
        set newEvent to make new event at end of events of targetCal with properties {summary:eventTitle, start date:bdayDate, allday event:true}
        set recurrence of newEvent to "FREQ=YEARLY"
        set createdCount to createdCount + 1
      else
        set skippedCount to skippedCount + 1
      end if`
  }).join('\n')

  const script = `
tell application "Calendar"
  set targetCal to missing value
  try
    set targetCal to calendar "${(calendarEmail || '').replace(/"/g, '\\"')}"
  end try
  if targetCal is missing value then
    set calNames to name of every calendar
    if "Birthdays (Cortex)" is not in calNames then
      set targetCal to make new calendar with properties {name:"Birthdays (Cortex)"}
    else
      set targetCal to calendar "Birthdays (Cortex)"
    end if
  end if
  set createdCount to 0
  set skippedCount to 0
${eventBlocks}
  return (createdCount as text) & "," & (skippedCount as text)
end tell`

  return new Promise((resolve) => {
    execFile('osascript', ['-e', script], { timeout: 30000 }, (error, stdout, stderr) => {
      if (error) {
        console.error('Birthday sync error:', error.message, stderr)
        resolve({ created: 0, skipped: 0 })
        return
      }
      const [created, skipped] = stdout.trim().split(',').map(Number)
      console.log(`[Cortex] Birthday sync: ${created} created, ${skipped} skipped`)
      resolve({ created: created || 0, skipped: skipped || 0 })
    })
  })
}
