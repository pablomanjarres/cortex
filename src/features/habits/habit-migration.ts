export type HabitHistory = Record<string, Record<string, boolean>>

// Day keys of the legacy weekly grid, indexed as Date.getDay() counts.
const LEGACY_DAY_KEYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const legacyDayKey = (date: string) => LEGACY_DAY_KEYS[new Date(`${date}T12:00:00`).getDay()]

export async function migrateLegacyHabitHistory(
  grid: HabitHistory,
  dates: string[],
  readHistory: () => Promise<HabitHistory>,
  updateHistory: (update: (prev: HabitHistory) => HabitHistory) => void,
): Promise<void> {
  // Hydration is asynchronous; an empty hook fallback is not proof of an empty store.
  if (Object.keys(await readHistory()).length > 0) return
  // Each legacy day lands on the date of that weekday, whatever order the week's dates come in.
  const dateByDay = new Map(dates.map((date) => [legacyDayKey(date), date]))
  const migrated: HabitHistory = {}
  for (const [habitId, days] of Object.entries(grid)) {
    for (const [dayName, done] of Object.entries(days)) {
      const date = dateByDay.get(dayName)
      if (!date || !done) continue
      migrated[date] ??= {}
      migrated[date][habitId] = true
    }
  }
  if (Object.keys(migrated).length > 0) {
    updateHistory((prev) => Object.keys(prev).length > 0 ? prev : migrated)
  }
}
