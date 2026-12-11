import type { Cadence, Habit } from '@/lib/habits'
import { habitGoal } from './habit-progress'

/** A habit's planned days while it is edited. Days of the month stay text until saved. */
export interface HabitPlanDraft {
  weekdays: number[]
  monthDays: string
  dates: string[]
  /** A date typed in the date box but not added with + yet. Saving keeps it. */
  typedDate?: string
}

const LAST_DAY = 31
const byNumber = (a: number, b: number) => a - b

/** Days of the month from text such as "1, 15, last"; "last" and 31 both mean the last day. */
export function parseMonthDays(raw: string): number[] {
  const days = raw.split(/[\s,]+/).filter(Boolean)
    .map((part) => (/^last$/i.test(part) ? LAST_DAY : /^\d+$/.test(part) ? Number(part) : 0))
    .filter((day) => day >= 1 && day <= LAST_DAY)
  return [...new Set(days)].sort(byNumber)
}

/** Days of the month as the editor shows them, with 31 read as "last". */
export const formatMonthDays = (days: number[] = []): string =>
  days.map((day) => (day === LAST_DAY ? 'last' : String(day))).join(', ')

const uniqueSorted = (dates: string[]) => [...new Set(dates)].sort()

/** Adds a one-off date, keeping the list in order and without repeats. */
export const addDate = (dates: string[], date: string): string[] => uniqueSorted([...dates, date])

/** Picks or unpicks a weekday, keeping the list in order. */
export const toggleWeekday = (days: number[], day: number): number[] =>
  (days.includes(day) ? days.filter((d) => d !== day) : [...days, day]).sort(byNumber)

export const planDraft = (habit: Habit): HabitPlanDraft => ({
  weekdays: habit.weekdays ?? [],
  monthDays: formatMonthDays(habit.monthDays),
  dates: habit.dates ?? [],
})

/**
 * The planned-day fields for a cadence. Weekly habits keep weekdays unless they are daily;
 * monthly habits keep days of the month and one-off dates. Empty plans are dropped.
 */
export function withPlan<T extends Habit>(habit: T, cadence: Cadence, draft: HabitPlanDraft): T {
  const next: T = { ...habit }
  delete next.weekdays
  delete next.monthDays
  delete next.dates
  if (cadence === 'weekly') {
    if (draft.weekdays.length > 0 && habitGoal({ ...next, cadence }) < 7) next.weekdays = [...new Set(draft.weekdays)].sort(byNumber)
    return next
  }
  const monthDays = parseMonthDays(draft.monthDays)
  if (monthDays.length > 0) next.monthDays = monthDays
  const dates = draft.typedDate ? addDate(draft.dates, draft.typedDate) : uniqueSorted(draft.dates)
  if (dates.length > 0) next.dates = dates
  return next
}
