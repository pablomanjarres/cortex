import { test, expect, mockStores } from './fixtures'

type Item = { id: string; name: string; months: number[] }
type Finances = { year: number; items: Item[]; years?: Record<string, { items: Item[] }> }

const withDecember = (december: number, rest: number) => [...Array(11).fill(rest), december]

test('next year starts from December and keeps its own amounts', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-15T15:00:00Z'))
  const backend = await mockStores(page, {
    'cortex-finances': {
      year: 2026,
      items: [
        { id: 'mom', name: 'Mom', type: 'Income', months: withDecember(600000, 300000) },
        { id: 'food', name: 'Food', type: 'Expense', category: 'Food', months: withDecember(600000, 500000) },
        { id: 'adobe', name: 'Adobe CC', type: 'Subscription', category: 'Apps', months: [0, 64000, 64000, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
      ],
    },
    'cortex-finance-budget-view': 'all',
  })
  const finances = () => backend.stores['cortex-finances'] as Finances

  await page.goto('/#/finance')
  await expect(page.getByRole('group', { name: 'Budget year' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Start 2027' }).click()

  await expect.poll(() => finances().years?.['2027']?.items.map((item) => item.name)).toEqual(['Mom', 'Food'])
  const years = page.getByRole('group', { name: 'Budget year' })
  await expect(years.getByRole('button', { name: '2027' })).toHaveAttribute('aria-pressed', 'true')
  await expect(page.getByRole('button', { name: 'Start 2027' })).toHaveCount(0)
  await expect(page.getByText('Account Balance · Jan')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Jan amount for Food' })).toHaveValue('$600.000')
  await expect(page.getByRole('textbox', { name: 'Jan amount for Adobe CC' })).toHaveCount(0)

  const february = page.getByRole('textbox', { name: 'Feb amount for Food' })
  await february.focus()
  await expect(february).toHaveValue('600000')
  await february.fill('550000')
  await expect.poll(() => finances().years?.['2027']?.items.find((item) => item.id === 'food')?.months[1]).toBe(550000)
  expect(finances().items.find((item) => item.id === 'food')?.months[1]).toBe(500000)

  await years.getByRole('button', { name: '2026' }).click()
  await expect(page.getByText('Account Balance · Dec')).toBeVisible()
  await expect(page.getByRole('textbox', { name: 'Feb amount for Food' })).toHaveValue('$500.000')
  await expect(page.getByRole('textbox', { name: 'Feb amount for Adobe CC' })).toHaveValue('$64.000')
})
