export type Cadence = 'weekly' | 'monthly'

export interface Habit {
  id: string
  name: string
  emoji: string
  weeklyGoal?: number
  monthlyGoal?: number
  cadence?: Cadence
  category?: string
  context?: string
  onHold?: boolean
  /** Weekly habits: the weekdays the habit is planned for, 0 being Sunday. */
  weekdays?: number[]
  /**
   * Monthly habits: the days of the month the habit repeats on, 1 to 31. A day past the
   * end of a shorter month falls on its last day, so 31 means the last day of every month.
   */
  monthDays?: number[]
  /** Monthly habits: one-off planned dates, YYYY-MM-DD. */
  dates?: string[]
}

export function isActiveHabit(habit: Pick<Habit, 'onHold'>): boolean {
  return habit.onHold !== true
}
