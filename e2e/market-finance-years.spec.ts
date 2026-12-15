import { test, expect, mockStores } from './fixtures'

type Food = { months: number[]; paidAmounts?: number[] }
type Finances = { items: Food[]; years?: Record<string, { items: Food[] }> }

const food = (budget: number) => ({ id: 'food', name: 'Food', type: 'Expense', category: 'Food', months: Array(12).fill(budget) })

test('in a new year the Market tracks food against that year', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2027-01-10T15:00:00Z'))
  const backend = await mockStores(page, {
    'cortex-food-sync-v1': true,
    'cortex-finances': { year: 2026, items: [food(500000)], years: { 2027: { items: [food(650000)] } } },
    'cortex-market-2027-01-04': {
      weekStart: '2027-01-04',
      items: [{ id: 'eggs', name: 'Eggs', price: 320000, quantity: 1, store: 'D1', category: 'Protein' }],
    },
  })
  const finances = () => backend.stores['cortex-finances'] as Finances

  await page.goto('/#/gym')
  await page.getByRole('tab', { name: 'Market', exact: true }).click()
  await expect.poll(() => finances().years?.['2027']?.items[0].paidAmounts?.[0]).toBe(320000)
  expect(finances().items[0].paidAmounts).toBeUndefined()

  const trigger = page.getByRole('button', { name: 'Edit food budget (COP)', exact: true })
  await expect(trigger).toHaveText('$650K')
  await trigger.click()
  const input = page.getByRole('textbox', { name: 'Food budget (COP)', exact: true })
  await input.fill('700000')
  await input.press('Enter')
  await expect.poll(() => finances().years?.['2027']?.items[0].months[0]).toBe(700000)
  expect(finances().items[0].months[0]).toBe(500000)
})
