import { X } from 'lucide-react'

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

const shortDate = (date: string) =>
  new Date(`${date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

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
            onClick={() => setField('weekdays', toggleWeekday(draft.weekdays, day))} className="w-6 justify-center px-0">
            {short}
          </Chip>
        ))}
      </div>
    )
  }
  const fieldSize = compact ? 'h-7 text-xs' : 'h-9 text-sm'
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input aria-label="Days of the month" placeholder="Days: 1, 15, last" value={draft.monthDays}
        onChange={(e) => setField('monthDays', e.target.value)} className={cn(fieldSize, 'w-32')} />
      {/* Picking a date adds it to the list and clears the field for the next one. */}
      <Input aria-label="Add a planned date" type="date" value=""
        onChange={(e) => e.target.value && setField('dates', addDate(draft.dates, e.target.value))} className={cn(fieldSize, 'w-auto')} />
      {draft.dates.map((date) => (
        <Chip key={date} size="sm" className="pr-1">
          {shortDate(date)}
          <button type="button" aria-label={`Remove ${shortDate(date)}`} className="rounded-full p-0.5 hover:text-foreground"
            onClick={() => setField('dates', draft.dates.filter((d) => d !== date))}>
            <X className="size-3" />
          </button>
        </Chip>
      ))}
    </div>
  )
}
