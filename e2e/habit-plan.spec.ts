import { test, expect, mockStores } from './fixtures'

const workout = { id: 'w', name: 'Workout', emoji: '💪', cadence: 'weekly', weeklyGoal: 3, category: 'Health', weekdays: [1] }
const review = { id: 'r', name: 'Monthly review', emoji: '💰', cadence: 'monthly', monthlyGoal: 1, category: 'Startup' }

test('a weekly habit saves the weekdays picked while editing it', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-11T15:00:00Z'))
  const backend = await mockStores(page, { 'cortex-habits': [workout, review], 'cortex-habits-history': {} })

  await page.goto('/#/habits')
  await page.getByRole('row', { name: /Workout/ }).getByRole('button', { name: 'Edit habit', exact: true }).click()
  const week = page.getByRole('group', { name: 'Planned weekdays' })
  await expect(week.getByRole('button', { name: 'Monday', exact: true })).toHaveAttribute('aria-pressed', 'true')
  await week.getByRole('button', { name: 'Wednesday', exact: true }).click()
  await week.getByRole('button', { name: 'Friday', exact: true }).click()
  await page.getByRole('button', { name: 'Save habit', exact: true }).click()

  await expect.poll(() => backend.stores['cortex-habits']).toContainEqual({ ...workout, weekdays: [1, 3, 5] })
})

test('a monthly habit saves its days of the month and one-off dates', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-11T15:00:00Z'))
  const backend = await mockStores(page, { 'cortex-habits': [workout, review], 'cortex-habits-history': {} })

  await page.goto('/#/habits')
  await page.getByRole('row', { name: /Monthly review/ }).getByRole('button', { name: 'Edit habit', exact: true }).click()
  await page.getByRole('textbox', { name: 'Days of the month', exact: true }).fill('15, 1, last')
  // Typed digit by digit, the year passes through 0002, 0020 and 0202; only the whole date is added.
  // Day and month match, so the digits read the same in day-first and month-first locales.
  const date = page.getByRole('textbox', { name: 'Planned date', exact: true })
  await date.pressSequentially('05052027')
  await page.getByRole('button', { name: 'Add planned date', exact: true }).click()
  await expect(page.getByRole('button', { name: /^Remove / })).toHaveCount(1)
  await expect(page.getByRole('button', { name: 'Remove May 5, 2027', exact: true })).toBeVisible()
  await expect(date).toHaveValue('')
  await page.getByRole('button', { name: 'Save habit', exact: true }).click()

  await expect.poll(() => backend.stores['cortex-habits']).toContainEqual({ ...review, monthDays: [1, 15, 31], dates: ['2027-05-05'] })
})

test('a date left in the date box without + is saved with the habit', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-11T15:00:00Z'))
  const backend = await mockStores(page, { 'cortex-habits': [workout, review], 'cortex-habits-history': {} })

  await page.goto('/#/habits')
  await page.getByRole('row', { name: /Monthly review/ }).getByRole('button', { name: 'Edit habit', exact: true }).click()
  await page.getByRole('textbox', { name: 'Planned date', exact: true }).pressSequentially('05052027')
  await page.getByRole('button', { name: 'Save habit', exact: true }).click()

  await expect.poll(() => backend.stores['cortex-habits']).toContainEqual({ ...review, dates: ['2027-05-05'] })
})
