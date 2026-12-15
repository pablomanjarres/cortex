/**
 * Local midnight on the first day of the week containing `now`. The week starts
 * on Sunday, as in the renderer's `src/lib/date-utils.ts`; the main process
 * cannot import that file, so "this week" counts here read the rule from this one.
 */
export function weekStart(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay())
}
