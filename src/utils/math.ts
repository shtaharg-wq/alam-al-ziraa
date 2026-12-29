import Decimal from 'decimal.js'

// Configure high-precision decimal arithmetic for accounting
Decimal.set({ precision: 24, rounding: Decimal.ROUND_HALF_UP })

export function d(value: number | string | Decimal): Decimal {
  if (value instanceof Decimal) return value
  const n = Number(value)
  if (!Number.isFinite(n)) return new Decimal(0)
  return new Decimal(String(value))
}

/** Round EGP monetary value to 2 decimal places (piasters) */
export function roundMoney(value: number | string | Decimal): number {
  return d(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber()
}

/** Round stock quantity to 4 decimal places (handles grams/ml fractions accurately) */
export function roundQty(value: number | string | Decimal): number {
  return d(value).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber()
}

/** Round unit cost to 4 decimal places for precise COGS calculation */
export function roundCost(value: number | string | Decimal): number {
  return d(value).toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toNumber()
}

export function addMoney(a: number, b: number): number {
  return roundMoney(d(a).plus(d(b)))
}

export function subMoney(a: number, b: number): number {
  return roundMoney(d(a).minus(d(b)))
}

export function mulMoney(a: number, b: number): number {
  return roundMoney(d(a).times(d(b)))
}

export function divMoney(a: number, b: number): number {
  const divisor = d(b)
  if (divisor.isZero()) return 0
  return roundMoney(d(a).dividedBy(divisor))
}

export function addQty(a: number, b: number): number {
  return roundQty(d(a).plus(d(b)))
}

export function subQty(a: number, b: number): number {
  return roundQty(d(a).minus(d(b)))
}

export function mulQty(a: number, b: number): number {
  return roundQty(d(a).times(d(b)))
}

export function formatMoney(amount: number, showCurrency = true): string {
  const val = roundMoney(amount || 0)
  const formatted = new Intl.NumberFormat('en-EG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(val)
  return showCurrency ? `\u2066${formatted}\u2069 ج.م` : `\u2066${formatted}\u2069`
}

export function formatQty(qty: number): string {
  const val = roundQty(qty || 0)
  return new Intl.NumberFormat('en-EG', {
    minimumFractionDigits: 0,
    maximumFractionDigits: 4,
  }).format(val)
}

export function generateId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10)
}
