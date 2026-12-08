// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { DASH, formatAmount, formatInt, formatUnits, median, subUnits, toBig } from '../lib/format'

describe('formatUnits (6-decimal base units, bigint-safe)', () => {
  it('formats small and typical amounts with all 6 decimals', () => {
    expect(formatUnits('0')).toBe('0.000000')
    expect(formatUnits('1')).toBe('0.000001')
    expect(formatUnits('1000')).toBe('0.001000')
    expect(formatUnits('1000000')).toBe('1.000000')
    expect(formatUnits('123456789')).toBe('123.456789')
  })

  it('does not lose precision beyond Number.MAX_SAFE_INTEGER', () => {
    // 2^64 + 1 base units: a float would round the last digit away.
    expect(formatUnits('18446744073709551617')).toBe('18,446,744,073,709.551617')
    expect(formatUnits(10n ** 30n + 7n)).toBe('1,000,000,000,000,000,000,000,000.000007')
  })

  it('handles negatives and other decimals', () => {
    expect(formatUnits('-1500')).toBe('-0.001500')
    expect(formatUnits('12345', 2)).toBe('123.45')
    expect(formatUnits('12345', 0)).toBe('12,345')
  })

  it('returns a dash for unknown or malformed input, never NaN', () => {
    for (const v of [undefined, null, '', 'abc', '1.5', 1.5, Number.MAX_SAFE_INTEGER + 2, {}]) expect(formatUnits(v)).toBe(DASH)
    expect(formatAmount(undefined)).toBe(DASH)
    expect(formatAmount('2500')).toBe('0.002500 tUSD8')
  })

  it('does arithmetic in bigint', () => {
    expect(toBig(' 42 ')).toBe(42n)
    expect(subUnits('1000000', '300412')).toBe('699588')
    expect(subUnits('1', undefined)).toBeUndefined()
    expect(formatInt('103210')).toBe('103,210')
    expect(median([3n, 1n, 2n])).toBe(2n)
    expect(median([1n, 2n, 3n, 10n])).toBe(2n)
    expect(median([])).toBeUndefined()
  })
})
