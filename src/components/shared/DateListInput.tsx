import { useState } from 'react'
import { Plus, X } from 'lucide-react'
import { Input } from '@/components/ui/input'
import { Button } from '@/components/ui/button'
import { Chip } from '@/components/ui/chip'

interface DateListInputProps {
  value: string[] // "YYYY-MM-DD", sorted
  onChange: (dates: string[]) => void
  label: string // names the date picker for screen readers
}

/** A sorted list of days: pick a date and add it, or remove one from its chip. */
export function DateListInput({ value, onChange, label }: DateListInputProps) {
  const [pick, setPick] = useState('')

  const add = () => {
    if (pick && !value.includes(pick)) onChange([...value, pick].sort())
    setPick('')
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Input type="date" value={pick} onChange={(e) => setPick(e.target.value)} aria-label={label} className="w-36 font-mono text-xs" />
      <Button type="button" variant="secondary" size="sm" onClick={add} disabled={!pick}>
        <Plus /> Add
      </Button>
      {value.map((date) => (
        <Chip key={date} size="sm" className="font-mono tabular-nums">
          {date}
          <button
            type="button"
            onClick={() => onChange(value.filter((d) => d !== date))}
            aria-label={`Remove ${date}`}
            className="cursor-pointer rounded-full hover:text-foreground"
          >
            <X className="size-3" />
          </button>
        </Chip>
      ))}
    </div>
  )
}
