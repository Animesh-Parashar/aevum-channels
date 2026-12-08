// SPDX-License-Identifier: Apache-2.0
import type { Tier } from './types.ts'

/** 402 error reason for P3 refusals (local server policy, cf. spec `deposit_below_min_deposit`). */
export const ERR_PROVISIONAL_CREDIT_EXHAUSTED = 'aevum_provisional_credit_exhausted'

export interface AdmitChargeInput {
  /** Channel amounts in token base units. */
  channel: { charged: bigint; balance: bigint }
  price: bigint
  /** Deposits that make up `balance`, with their current tier and age. */
  depositTiers: { amount: bigint; tier: Tier; ageSecs?: number }[]
  caps: {
    /** Max provisional credit per channel (notes: 5 × price for the demo). */
    perChannel: bigint
    /** Max provisional exposure summed across channels (notes: 1 tUSD8 for the demo). */
    global?: bigint
    /** Current provisional exposure of all *other* channels. */
    globalUsed?: bigint
    /** Expected trusted→virtual lag, for Retry-After. Default 1800 s. */
    virtualLagSecs?: number
  }
}

export interface AdmitChargeResult { admit: boolean; reason?: string; retryAfterSecs?: number; provisional: bigint }

const settledEnough = (t: Tier) => t === 'virtual' || t === 'verified'

/**
 * P3: provisional credit cap (pure). Deposits below VIRTUAL are "provisional"; a charge is
 * admitted only if `charged + price ≤ (balance − provisional) + min(provisional, perChannel)`
 * and (when `global` is set) total provisional exposure stays ≤ `global`.
 * Bounds incident loss from rolled-back, non-rebroadcastable deposits (notes §3.1).
 */
export function admitCharge({ channel, price, depositTiers, caps }: AdmitChargeInput): AdmitChargeResult {
  const prov = depositTiers.filter(d => !settledEnough(d.tier))
  let provisional = prov.reduce((s, d) => s + d.amount, 0n)
  if (provisional > channel.balance) provisional = channel.balance
  const credit = provisional < caps.perChannel ? provisional : caps.perChannel
  const exposure = channel.charged + price - (channel.balance - provisional) // provisional credit this charge would use
  const usedProvisional = exposure > 0n ? exposure : 0n
  const lag = caps.virtualLagSecs ?? 1800
  const oldest = Math.max(0, ...prov.map(d => d.ageSecs ?? 0))
  const retryAfterSecs = Math.max(1, lag - oldest)
  if (channel.charged + price > channel.balance) return { admit: false, reason: 'insufficient_balance', provisional }
  if (usedProvisional > credit) return { admit: false, reason: ERR_PROVISIONAL_CREDIT_EXHAUSTED, retryAfterSecs, provisional }
  if (caps.global !== undefined && (caps.globalUsed ?? 0n) + usedProvisional > caps.global) {
    return { admit: false, reason: ERR_PROVISIONAL_CREDIT_EXHAUSTED, retryAfterSecs, provisional }
  }
  return { admit: true, provisional }
}
