/** Local YYYY-MM-DD (avoids UTC shift from toISOString) */
export function localDate(d: Date = new Date()): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/** UTC YYYY-MM-DD for provider billing facts. */
export function utcDate(d: Date = new Date()): string {
  return d.toISOString().slice(0, 10)
}

/** Get the last N days as YYYY-MM-DD strings, ending at `from` (defaults to today) */
export function getLastNDays(n: number, from?: string): string[] {
  const end = from ? new Date(from + 'T00:00:00') : new Date()
  const days: string[] = []
  for (let i = n - 1; i >= 0; i--) {
    const d = new Date(end)
    d.setDate(end.getDate() - i)
    days.push(localDate(d))
  }
  return days
}

// The week has one owner. Every screen that shows or scores a week reads its
// first day, its order and its dates from here.

/** The weekday a week starts on, as Date.getDay() counts it: Sunday. */
const WEEK_START_DAY = 0

/** Date.getDay() numbers in week order, the week's first day first. */
export const WEEK_DAYS: number[] = Array.from({ length: 7 }, (_, i) => (WEEK_START_DAY + i) % 7)

const SHORT_DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/** Short weekday names in week order, e.g. for the columns of a week grid. */
export const WEEK_DAY_LABELS: string[] = WEEK_DAYS.map((day) => SHORT_DAY_NAMES[day])

/** A date's place in its week, 0 being the week's first day. */
export function weekdayIndex(date: Date = new Date()): number {
  return WEEK_DAYS.indexOf(date.getDay())
}

/** The seven dates of the week containing the given date, Sunday through Saturday. */
export function getWeekDates(isoDate: string): string[] {
  const d = new Date(isoDate + 'T00:00:00')
  const start = new Date(d)
  start.setDate(d.getDate() - weekdayIndex(d))
  const dates: string[] = []
  for (let i = 0; i < 7; i++) {
    const wd = new Date(start)
    wd.setDate(start.getDate() + i)
    dates.push(localDate(wd))
  }
  return dates
}

/** Human-readable week label, e.g. "Mar 17 – Mar 23" */
export function getWeekLabel(startDate: string): string {
  const start = new Date(startDate + 'T00:00:00')
  const end = new Date(start)
  end.setDate(start.getDate() + 6)
  const fmt = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  return `${fmt(start)} – ${fmt(end)}`
}

/**
 * Id of the week containing the given date, e.g. "2026-W12": the ISO week most
 * of its days fall in. Weekly records are stored under this id.
 */
export function getWeekId(isoDate: string): string {
  return getISOWeek(getWeekDates(isoDate)[3])
}

/** ISO week ID, e.g. "2026-W12" */
export function getISOWeek(isoDate: string): string {
  const d = new Date(isoDate + 'T00:00:00')
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + 3 - ((d.getDay() + 6) % 7))
  const week1 = new Date(d.getFullYear(), 0, 4)
  const weekNum = 1 + Math.round(((d.getTime() - week1.getTime()) / 86400000 - 3 + ((week1.getDay() + 6) % 7)) / 7)
  return `${d.getFullYear()}-W${String(weekNum).padStart(2, '0')}`
}

/** Human-readable relative time, e.g. "2h ago", "5m ago" */
export function timeAgo(isoTimestamp: string, now = Date.now()): string {
  return formatElapsed((now - new Date(isoTimestamp).getTime()) / 1000)
}

/** Elapsed seconds as relative time, e.g. "2h ago", "5m ago" */
export function formatElapsed(seconds: number): string {
  const mins = Math.floor(seconds / 60)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.floor(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.floor(hrs / 24)}d ago`
}

/** Format minutes to human readable: "2h 15m" or "45m" */
export function formatMinutes(mins: number): string {
  if (mins >= 60) {
    const h = Math.floor(mins / 60)
    const m = mins % 60
    return m > 0 ? `${h}h ${m}m` : `${h}h`
  }
  return `${mins}m`
}
