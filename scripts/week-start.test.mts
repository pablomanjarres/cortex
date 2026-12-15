import assert from 'node:assert/strict'
import { test } from 'node:test'
import { WEEK_DAYS, WEEK_DAY_LABELS, getWeekDates, getWeekId, weekdayIndex } from '../src/lib/date-utils.ts'
import { weekDates as calendarWeekDates } from '../src/features/calendar/calendar-model.ts'
import { weekToAudit } from '../src/features/daily/weekly-audit.ts'
import { weekStart } from '../electron/integrations/week.ts'

const week = ['2026-12-13', '2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19']

test('a week runs Sunday through Saturday', () => {
  assert.deepEqual(getWeekDates('2026-12-15'), week)
  assert.deepEqual(getWeekDates('2026-12-13'), week, 'Sunday opens its own week')
  assert.deepEqual(getWeekDates('2026-12-19'), week, 'Saturday closes it')
  assert.equal(getWeekDates('2026-12-20')[0], '2026-12-20')
})

test('weekdays and their labels are listed Sunday first', () => {
  assert.deepEqual(WEEK_DAYS, [0, 1, 2, 3, 4, 5, 6])
  assert.deepEqual(WEEK_DAY_LABELS, ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
})

test('a date knows its column in the week', () => {
  assert.equal(weekdayIndex(new Date(2026, 11, 13)), 0)
  assert.equal(weekdayIndex(new Date(2026, 11, 15)), 2)
  assert.equal(weekdayIndex(new Date(2026, 11, 19)), 6)
})

test('a week is filed under the ISO week most of its days fall in', () => {
  assert.equal(getWeekId('2026-12-13'), '2026-W51', 'the Sunday belongs to the week it opens')
  assert.equal(getWeekId('2026-12-19'), '2026-W51')
  assert.equal(getWeekId('2026-12-12'), '2026-W50')
  assert.equal(getWeekId('2027-01-02'), '2026-W53', 'a week across New Year keeps one id')
})

test('the calendar week view shows the same week as the rest of the app', () => {
  assert.deepEqual(calendarWeekDates(new Date(2026, 11, 15, 12)), week)
})

test('the weekly audit covers the week that just ended, on the day a new week opens', () => {
  assert.deepEqual(weekToAudit('2026-12-20'), week)
  assert.equal(weekToAudit('2026-12-21'), null, 'Monday is an ordinary day')
  assert.equal(weekToAudit('2026-12-19'), null)
})

test('the main process counts "this week" from local midnight on Sunday', () => {
  const start = weekStart(new Date(2026, 11, 15, 10, 30))
  assert.deepEqual([start.getFullYear(), start.getMonth(), start.getDate(), start.getHours(), start.getMinutes()], [2026, 11, 13, 0, 0])
  assert.equal(weekStart(new Date(2026, 11, 13, 0, 0)).getDate(), 13)
})
