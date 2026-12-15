import assert from 'node:assert/strict'
import test from 'node:test'

const loadYears = async () => import('../src/lib/finance-years.ts')
const loadModel = async () => import('../src/features/finance/finance-model.ts')
const loadFees = async () => import('../src/features/finance/accounts/account-budget.ts')
const loadFood = async () => import('../src/lib/food-budget.ts')

const twelve = <T,>(value: T): T[] => Array(12).fill(value)
const withDecember = <T,>(december: T, rest: T): T[] => [...Array(11).fill(rest), december]

const finances2026 = () => ({
  year: 2026,
  items: [
    { id: 'mom', name: 'Mom', type: 'Income' as const, months: withDecember(600000, 300000),
      receivedAmounts: withDecember<number | null>(600000, null) },
    { id: 'food', name: 'Food', type: 'Expense' as const, category: 'Food', months: withDecember(600000, 500000),
      paid: withDecember(false, true), paidAmounts: withDecember(150000, 500000) },
    { id: 'chatgpt', name: 'ChatGPT', type: 'Subscription' as const, category: 'AI', months: withDecember(350000, 80000),
      paid: twelve(true), paidAmounts: withDecember(350000, 80000), notes: 'COP350000 a month' },
    { id: 'adobe', name: 'Adobe CC', type: 'Subscription' as const, category: 'Apps',
      months: [0, 64000, 64000, 64000, 64000, 0, 0, 0, 0, 0, 0, 0], paid: twelve(false) },
  ],
  oneTimePayments: [
    { id: 'semester', name: 'Semester', amount: 910000, date: '2026-12-15', category: 'Other', paid: false },
    { id: 'facial', name: 'Facial cleaning', amount: 200000, date: '2027-01-01', category: 'Personal Care', paid: false },
  ],
  accountFeePayments: { 'account-fee:nu:management': { '2026-12': 12000 } },
})

test('budget years list the first year and each later year once, oldest first', async () => {
  const { budgetYears } = await loadYears()
  assert.deepEqual(budgetYears({ year: 2026, items: [] }), [2026])
  assert.deepEqual(budgetYears({
    year: 2026,
    items: [],
    years: { 2028: { items: [] }, 2027: { items: [] }, 2026: { items: [] }, later: { items: [] } },
  }), [2026, 2027, 2028])
})

test('the budget opens on the latest year that has started', async () => {
  const { openingBudgetYear } = await loadYears()
  assert.equal(openingBudgetYear([2026, 2027], 2026), 2026)
  assert.equal(openingBudgetYear([2026, 2027], 2027), 2027)
  assert.equal(openingBudgetYear([2026, 2027], 2030), 2027)
  assert.equal(openingBudgetYear([2026], 2025), 2026)
})

test('a new year carries December costs into every month and brings income rows with no amounts', async () => {
  const { startFinanceYear } = await loadModel()
  const before = finances2026()
  const after = startFinanceYear(before, 2027)

  assert.equal(after.year, 2026)
  assert.deepEqual(after.items, finances2026().items)
  assert.deepEqual(after.oneTimePayments, finances2026().oneTimePayments)
  assert.deepEqual(after.years?.['2027']?.items, [
    { id: 'mom', name: 'Mom', type: 'Income', months: twelve(0) },
    { id: 'food', name: 'Food', type: 'Expense', category: 'Food', months: twelve(600000), paid: twelve(false) },
    { id: 'chatgpt', name: 'ChatGPT', type: 'Subscription', category: 'AI', months: twelve(350000), paid: twelve(false),
      notes: 'COP350000 a month' },
  ])
})

test('starting a year that already exists, or that has no year before it, changes nothing', async () => {
  const { startFinanceYear } = await loadModel()
  const finances = finances2026()
  assert.equal(startFinanceYear(finances, 2026), finances)
  assert.equal(startFinanceYear(finances, 2029), finances)
  const started = startFinanceYear(finances, 2027)
  assert.equal(startFinanceYear(started, 2027), started)
})

test('a later year shows its own rows and the dated payments of that year', async () => {
  const { financeYear } = await loadYears()
  const { financeMonth, startFinanceYear } = await loadModel()
  const finances = startFinanceYear(finances2026(), 2027)

  const next = financeYear(finances, 2027)
  assert.ok(next)
  assert.equal(next.year, 2027)
  assert.equal('years' in next, false)
  assert.deepEqual(next.items, finances.years?.['2027']?.items)
  const january = financeMonth(next, 0)
  assert.deepEqual(january.oneTimePayments.map((payment) => payment.id), ['facial'])
  assert.equal(january.income, 0)
  assert.equal(january.expenses, 600000 + 350000 + 200000)

  const first = financeYear(finances, 2026)
  assert.ok(first)
  assert.deepEqual(first.items, finances2026().items)
  assert.deepEqual(financeMonth(first, 11).oneTimePayments.map((payment) => payment.id), ['semester'])
  assert.equal(financeYear(finances, 2028), null)
})

test('changes made in one year stay in that year, and dated payments stay shared', async () => {
  const { updateFinanceYear } = await loadYears()
  const { startFinanceYear, withSettlement } = await loadModel()
  const { withAccountFeePayment } = await loadFees()
  const finances = startFinanceYear(finances2026(), 2027)

  const paidFood = updateFinanceYear(finances, 2027, (view) => withSettlement(view, 'food', 0, 450000))
  assert.deepEqual(paidFood.items, finances2026().items)
  assert.equal(paidFood.year, 2026)
  assert.equal(paidFood.years?.['2027']?.items.find((item) => item.id === 'food')?.paidAmounts?.[0], 450000)

  const settledDecember = updateFinanceYear(finances, 2026, (view) => withSettlement(view, 'food', 11, 600000))
  assert.deepEqual(settledDecember.years, finances.years)
  assert.equal(settledDecember.items.find((item) => item.id === 'food')?.paid?.[11], true)

  const dentist = { id: 'dentist', name: 'Dentist', amount: 120000, date: '2027-02-01', category: 'Health', paid: false }
  const planned = updateFinanceYear(finances, 2027, (view) => ({ ...view, oneTimePayments: [...(view.oneTimePayments ?? []), dentist] }))
  assert.deepEqual(planned.oneTimePayments?.map((payment) => payment.id), ['semester', 'facial', 'dentist'])
  assert.deepEqual(planned.years, finances.years)

  const feePaid = updateFinanceYear(finances, 2027, (view) => withAccountFeePayment(view, 'account-fee:nu:management', 0, 12000))
  assert.deepEqual(feePaid.accountFeePayments, { 'account-fee:nu:management': { '2026-12': 12000, '2027-01': 12000 } })

  let called = false
  const untouched = updateFinanceYear(finances, 2030, (view) => { called = true; return view })
  assert.equal(untouched, finances)
  assert.equal(called, false)
})

test('market spending for a later year lands in that year', async () => {
  const { updateFinanceYear } = await loadYears()
  const { startFinanceYear } = await loadModel()
  const { withFoodSpent, withFoodBudget } = await loadFood()
  const finances = startFinanceYear(finances2026(), 2027)

  const spent = updateFinanceYear(finances, 2027, (view) => withFoodSpent(view, 0, 320000))
  const budgeted = updateFinanceYear(spent, 2027, (view) => withFoodBudget(view, 0, 650000))
  const food = budgeted.years?.['2027']?.items.find((item) => item.id === 'food')
  assert.equal(food?.paidAmounts?.[0], 320000)
  assert.equal(food?.months[0], 650000)
  assert.deepEqual(budgeted.items, finances2026().items)
})
