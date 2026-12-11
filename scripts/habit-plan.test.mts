import assert from 'node:assert/strict'
import test from 'node:test'
import type { Habit } from '../src/lib/habits.ts'
import { formatMonthDays, parseMonthDays, planDraft, toggleWeekday, withPlan } from '../src/features/habits/habit-plan.ts'

const workout: Habit = { id: 'w', name: 'Workout', emoji: '💪', cadence: 'weekly', weeklyGoal: 3 }
const review: Habit = { id: 'r', name: 'Monthly review', emoji: '💰', cadence: 'monthly', monthlyGoal: 1 }

test('days of the month read from text, with "last" and 31 both meaning the last day', () => {
  assert.deepEqual(parseMonthDays('15, 1, last'), [1, 15, 31])
  assert.deepEqual(parseMonthDays(' 15 1 1 Last '), [1, 15, 31])
  assert.deepEqual(parseMonthDays('0, 32, x, 2.5, -1'), [])
  assert.equal(formatMonthDays([1, 15, 31]), '1, 15, last')
  assert.equal(formatMonthDays(undefined), '')
})

test('weekday picks toggle and stay in order, Sunday being 0', () => {
  assert.deepEqual(toggleWeekday([5, 1], 3), [1, 3, 5])
  assert.deepEqual(toggleWeekday([1, 3, 5], 3), [1, 5])
  assert.deepEqual(toggleWeekday([3], 0), [0, 3])
})

test('a weekly habit keeps its weekdays and drops monthly plans', () => {
  const saved = withPlan({ ...workout, monthDays: [1], dates: ['2027-01-16'] }, 'weekly', { weekdays: [5, 1, 3], monthDays: '1', dates: ['2027-01-16'] })
  assert.deepEqual(saved, { ...workout, weekdays: [1, 3, 5] })
})

test('a daily habit has no planned days to keep', () => {
  const daily = { ...workout, weeklyGoal: 7 }
  assert.deepEqual(withPlan({ ...daily, weekdays: [1] }, 'weekly', { weekdays: [1], monthDays: '', dates: [] }), daily)
})

test('a monthly habit keeps its days of the month and its one-off dates, sorted and without repeats', () => {
  const saved = withPlan({ ...review, weekdays: [1] }, 'monthly', { weekdays: [1], monthDays: 'last, 1', dates: ['2027-02-13', '2027-01-16', '2027-02-13'] })
  assert.deepEqual(saved, { ...review, monthDays: [1, 31], dates: ['2027-01-16', '2027-02-13'] })
  assert.deepEqual(withPlan(saved, 'monthly', { weekdays: [], monthDays: '', dates: [] }), review)
})

test('a date typed in the box but not added yet is saved with the habit', () => {
  const saved = withPlan(review, 'monthly', { weekdays: [], monthDays: '', dates: ['2027-02-13'], typedDate: '2027-01-16' })
  assert.deepEqual(saved, { ...review, dates: ['2027-01-16', '2027-02-13'] })
  assert.deepEqual(withPlan(review, 'monthly', { weekdays: [], monthDays: '', dates: [], typedDate: '' }), review)
})

test('the editor starts from what the habit has saved', () => {
  assert.deepEqual(planDraft({ ...review, monthDays: [15, 31], dates: ['2027-01-16'] }), { weekdays: [], monthDays: '15, last', dates: ['2027-01-16'] })
  assert.deepEqual(planDraft({ ...workout, weekdays: [1, 3] }), { weekdays: [1, 3], monthDays: '', dates: [] })
})
