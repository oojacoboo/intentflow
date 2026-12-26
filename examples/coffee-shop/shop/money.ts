const dollars = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })

/** Shows an amount of money, which is a whole number of cents everywhere else */
export function formatMoney(cents: number): string {
  if (!Number.isSafeInteger(cents)) throw new RangeError(`${cents} is not a whole number of cents`)
  return dollars.format(cents / 100)
}
