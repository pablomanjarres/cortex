import assert from 'node:assert/strict'
import test from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { HabitEditFields } from '../src/features/habits/HabitForms.tsx'
import type { HabitEditDraft, HabitEditor } from '../src/features/habits/useHabitEditor.ts'

// The components compile to React.createElement under tsx, as in the other render tests.
Object.assign(globalThis, { React })

const render = (draft: Partial<HabitEditDraft>) => {
  const editor: HabitEditor = {
    editingId: 'h',
    draft: { name: 'Workout', emoji: '💪', goal: '3', cadence: 'weekly', weekdays: [], monthDays: '', dates: [], ...draft },
    setField: () => {},
    start: () => {},
    save: () => {},
    cancel: () => {},
  }
  return renderToStaticMarkup(React.createElement(HabitEditFields, { editor }))
}
const pressedDays = (markup: string) =>
  [...markup.matchAll(/aria-pressed="(true|false)"[^>]*aria-label="([A-Za-z]+day)"/g)].map(([, pressed, day]) => `${day} ${pressed}`)

test('a weekly habit that is not daily offers its weekdays, Monday first, with the planned ones pressed', () => {
  assert.deepEqual(pressedDays(render({ weekdays: [1, 3, 5] })), [
    'Monday true', 'Tuesday false', 'Wednesday true', 'Thursday false', 'Friday true', 'Saturday false', 'Sunday false',
  ])
})

test('a daily habit offers no weekdays to plan', () => {
  assert.deepEqual(pressedDays(render({ goal: '7' })), [])
  assert.doesNotMatch(render({ goal: '7' }), /Planned weekdays/)
})

test('a monthly habit offers days of the month and removable one-off dates', () => {
  const markup = render({ cadence: 'monthly', goal: '1', monthDays: '1, last', dates: ['2027-01-16', '2027-02-13'] })
  assert.match(markup, /aria-label="Days of the month"[^>]*value="1, last"|value="1, last"[^>]*aria-label="Days of the month"/)
  assert.match(markup, /aria-label="Planned date"[^>]*type="date"|type="date"[^>]*aria-label="Planned date"/)
  assert.match(markup, /disabled=""[^>]*aria-label="Add planned date"|aria-label="Add planned date"[^>]*disabled=""/)
  assert.deepEqual([...markup.matchAll(/aria-label="Remove ([^"]+)"/g)].map(([, date]) => date), ['Jan 16, 2027', 'Feb 13, 2027'])
  assert.deepEqual(pressedDays(markup), [])
})
