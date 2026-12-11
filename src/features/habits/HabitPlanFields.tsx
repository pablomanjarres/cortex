import { Plus, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { addDate, toggleWeekday } from './habit-plan'
import { parseGoal } from './habit-progress'
import type { HabitEditor } from './useHabitEditor'

// Monday first, as the habits grid shows the week; 0 is Sunday.
const WEEK = [
  { day: 1, short: 'M', name: 'Monday' },
  { day: 2, short: 'T', name: 'Tuesday' },
  { day: 3, short: 'W', name: 'Wednesday' },
  { day: 4, short: 'T', name: 'Thursday' },
  { day: 5, short: 'F', name: 'Friday' },
  { day: 6, short: 'S', name: 'Saturday' },
  { day: 0, short: 'S', name: 'Sunday' },
]

// The year stays visible, so a two-digit year typed as 27 shows up as year 27 instead of passing for 2027.
const dateLabel = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

/** The days a habit is planned for: weekdays when weekly, days of the month and dates when monthly. */
export function HabitPlanFields({ editor, compact = false }: { editor: HabitEditor; compact?: boolean }) {
  const { draft, setField } = editor
  if (draft.cadence === 'weekly') {
    // A daily habit is planned for every day, so there is nothing to pick.
    if (parseGoal(draft.goal, 'weekly') >= 7) return null
    return (
      <div role="group" aria-label="Planned weekdays" className="flex flex-wrap items-center gap-1">
        {WEEK.map(({ day, short, name }) => (
          <Chip key={day} selectable size="sm" selected={draft.weekdays.includes(day)} aria-label={name}
            onClick={() => setField('weekdays', toggleWeekday(draft.weekdays, day))} className={cn('justify-center p-0', compact ? 'size-5' : 'size-7')}>
            {short}
          </Chip>
        ))}
      </div>
    )
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input aria-label="Days of the month" placeholder="Days: 1, 15, last" value={draft.monthDays}
        onChange={(e) => setField('monthDays', e.target.value)} className={cn(compact ? 'h-7 text-xs' : 'h-9 text-sm', 'w-32')} />
      <PlannedDates dates={draft.dates} typed={draft.typedDate ?? ''} compact={compact}
        onDates={(dates) => setField('dates', dates)} onTyped={(date) => setField('typedDate', date)} />
    </div>
  )
}

/**
 * One-off dates as removable chips. The date box keeps what is typed until + or Enter adds it,
 * because a year typed digit by digit passes through values such as 0002 on the way to 2027.
 * The typed date lives in the editor's draft, so saving the habit keeps one that was not added.
 */
function PlannedDates({ dates, typed, compact, onDates, onTyped }: {
  dates: string[]
  typed: string
  compact: boolean
  onDates: (dates: string[]) => void
  onTyped: (date: string) => void
}) {
  const add = () => {
    if (!typed) return
    onDates(addDate(dates, typed))
    onTyped('')
  }
  return (
    <>
      <Input aria-label="Planned date" type="date" value={typed} onChange={(e) => onTyped(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && add()} className={cn(compact ? 'h-7 text-xs' : 'h-9 text-sm', 'w-auto')} />
      <Button variant="ghost" size={compact ? 'icon-xs' : 'icon-sm'} className={compact ? undefined : 'size-9'}
        onClick={add} disabled={!typed} aria-label="Add planned date">
        <Plus />
      </Button>
      {dates.map((date) => (
        <Chip key={date} size="sm" className="pr-1">
          {dateLabel(date)}
          <button type="button" aria-label={`Remove ${dateLabel(date)}`} className="rounded-full p-0.5 hover:text-foreground"
            onClick={() => onDates(dates.filter((d) => d !== date))}>
            <X className="size-3" />
          </button>
        </Chip>
      ))}
    </>
  )
}
