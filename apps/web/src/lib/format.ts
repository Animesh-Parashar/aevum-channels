// SPDX-License-Identifier: Apache-2.0
/** Formatting helpers. Everything is bigint-safe and returns "n/a" for unknown input. */

export const DASH = 'n/a'

const INT_RE = /^-?\d+$/

/** Parse a base-unit decimal string (or bigint / safe integer) to bigint; undefined when invalid. */
export function toBig(v: unknown): bigint | undefined {
  if (typeof v === 'bigint') return v
  if (typeof v === 'number') return Number.isSafeInteger(v) ? BigInt(v) : undefined
  if (typeof v === 'string' && INT_RE.test(v.trim())) return BigInt(v.trim())
  return undefined
}

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',')
}

/**
 * Format token base units with `decimals` places (default 6, tUSD8). Never goes through
 * floating point. Always prints the full number of decimals so tiny charges stay visible:
 * "1000" → "0.001000", "123456789" → "123.456789".
 */
export function formatUnits(v: unknown, decimals = 6): string {
  const b = toBig(v)
  if (b === undefined) return DASH
  const neg = b < 0n
  const abs = neg ? -b : b
  if (decimals === 0) return (neg ? '-' : '') + groupThousands(abs.toString())
  const s = abs.toString().padStart(decimals + 1, '0')
  const int = s.slice(0, s.length - decimals)
  const frac = s.slice(s.length - decimals)
  return `${neg ? '-' : ''}${groupThousands(int)}.${frac}`
}

/** formatUnits plus symbol, e.g. "0.001000 tUSD8". */
export function formatAmount(v: unknown, symbol = 'tUSD8', decimals = 6): string {
  const f = formatUnits(v, decimals)
  return f === DASH ? DASH : `${f} ${symbol}`
}

/** a − b on base-unit strings; undefined if either is unknown. */
export function subUnits(a: unknown, b: unknown): string | undefined {
  const x = toBig(a)
  const y = toBig(b)
  return x === undefined || y === undefined ? undefined : (x - y).toString()
}

export function sumUnits(values: unknown[]): string | undefined {
  let total = 0n
  for (const v of values) {
    const b = toBig(v)
    if (b === undefined) return undefined
    total += b
  }
  return total.toString()
}

/** Integer with thousands separators (gas, block numbers, counts). */
export function formatInt(v: unknown): string {
  const b = toBig(v)
  if (b === undefined) return DASH
  return (b < 0n ? '-' : '') + groupThousands((b < 0n ? -b : b).toString())
}

export function formatMs(v: unknown): string {
  return typeof v === 'number' && Number.isFinite(v) ? `${Math.round(v)} ms` : DASH
}

export function formatSeconds(v: unknown): string {
  if (typeof v !== 'number' || !Number.isFinite(v)) return DASH
  const s = Math.max(0, Math.round(v))
  if (s < 90) return `${s} s`
  const m = Math.floor(s / 60)
  if (m < 120) return `${m} min ${s % 60} s`
  return `${Math.floor(m / 60)} h ${m % 60} min`
}

/** Accept unix seconds or milliseconds; returns ms. */
export function toMs(t: unknown): number | undefined {
  if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) return undefined
  return t < 1e12 ? t * 1000 : t
}

export function formatTime(t: unknown): string {
  const ms = toMs(t)
  if (ms === undefined) return DASH
  return new Date(ms).toLocaleTimeString(undefined, { hour12: false })
}

export function formatDateTime(t: unknown): string {
  const ms = toMs(t)
  if (ms === undefined) return DASH
  return new Date(ms).toLocaleString(undefined, { hour12: false })
}

/** 0x1234…abcd */
export function shortHex(h: unknown, head = 6, tail = 4): string {
  if (typeof h !== 'string' || !h) return DASH
  return h.length <= head + tail + 1 ? h : `${h.slice(0, head)}…${h.slice(-tail)}`
}

export function median(xs: bigint[]): bigint | undefined {
  if (!xs.length) return undefined
  const s = [...xs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  const m = Math.floor(s.length / 2)
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2n
}
