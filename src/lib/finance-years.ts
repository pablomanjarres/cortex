// The finance store (`cortex-finances`) keeps its first budget year at the top level (`year`,
// `items`) and each later year's rows under `years`. One-time payments and card fee payments
// are dated, so every year shares them. These helpers give any one year the store's own shape,
// so code written for a single year works on every year.

export interface BudgetYearRows<Item> {
  items: Item[]
}

export interface YearlyFinances<Item> {
  year: number
  items: Item[]
  years?: Record<string, BudgetYearRows<Item>>
}

const isBudgetYear = (year: number) => Number.isInteger(year) && year >= 1 && year <= 9999

/** Every year with a budget, oldest first. */
export function budgetYears(data: { year: number; years?: Record<string, unknown> }): number[] {
  const later = Object.keys(data.years ?? {}).map(Number).filter(isBudgetYear)
  return [...new Set([data.year, ...later])].sort((a, b) => a - b)
}

/** The year to open: the latest budget year that has started by `todayYear`, else the first one. */
export function openingBudgetYear(years: readonly number[], todayYear: number): number {
  const started = years.filter((year) => year <= todayYear)
  if (started.length > 0) return Math.max(...started)
  return years.length > 0 ? Math.min(...years) : todayYear
}

function withoutYears<Data extends YearlyFinances<unknown>>(data: Data): Data {
  const shared = { ...data }
  delete shared.years
  return shared
}

/** One year's budget in the store's own shape, or null when that year has no budget. */
export function financeYear<Data extends YearlyFinances<unknown>>(data: Data, year: number): Data | null {
  if (year === data.year) return withoutYears(data)
  const key = String(year)
  const rows = data.years && Object.hasOwn(data.years, key) ? data.years[key] : undefined
  return rows && Array.isArray(rows.items) ? { ...withoutYears(data), year, items: rows.items } : null
}

/** Puts one year's budget, as `financeYear` gave it, back into the store. */
export function withFinanceYear<Data extends YearlyFinances<unknown>>(data: Data, view: Data): Data {
  if (!isBudgetYear(view.year)) throw new RangeError('Budget year must be a whole year from 1 to 9999.')
  const shared = withoutYears(view)
  if (view.year === data.year) return { ...data, ...shared }
  const key = String(view.year)
  return {
    ...data,
    ...shared,
    year: data.year,
    items: data.items,
    years: { ...data.years, [key]: { ...data.years?.[key], items: view.items } },
  }
}

/** Applies `change` to one year's budget; a year without a budget is left alone. */
export function updateFinanceYear<Data extends YearlyFinances<unknown>>(
  data: Data,
  year: number,
  change: (view: Data) => Data,
): Data {
  const view = financeYear(data, year)
  return view ? withFinanceYear(data, change(view)) : data
}
