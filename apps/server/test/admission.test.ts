// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { admissionHook, checkAdmission, depositTiersFromJournal, ERR_DEPOSITS_PAUSED, type AdmissionDeps } from '../src/admission.ts'

const CH = '0x' + 'aa'.repeat(32)
const CH2 = '0x' + 'bb'.repeat(32)
const PRICE = 1000n

function deps(o: Partial<AdmissionDeps> & { rows?: Record<string, { charged: string; balance: string }> ; tiers?: Record<string, { amount: bigint; tier: any; ageSecs?: number }[]> } = {}): AdmissionDeps {
  const rows = Object.entries(o.rows ?? {}).map(([channelId, r]) => ({ channelId, chargedCumulativeAmount: r.charged, balance: r.balance }))
  return {
    depositsPaused: () => false,
    getChannel: async id => rows.find(r => r.channelId === id),
    listChannels: async () => rows,
    deposits: id => [...(o.tiers?.[id] ?? [])],
    ...o,
  }
}

const voucher = (id = CH) => ({ type: 'voucher', voucher: { channelId: id } })
const deposit = (id = CH, amount = '1000000') => ({ type: 'deposit', voucher: { channelId: id }, deposit: { amount } })

describe('deposits paused', () => {
  it('refuses new deposits with aevum_deposits_paused', async () => {
    const r = await checkAdmission(deposit(), PRICE, deps({ depositsPaused: () => true }))
    expect(r).toMatchObject({ admit: false, reason: ERR_DEPOSITS_PAUSED })
  })
  it('still serves vouchers on funded channels', async () => {
    expect(await checkAdmission(voucher(), PRICE, deps({ depositsPaused: () => true }))).toEqual({ admit: true })
  })
  it('admits deposits when not paused and no cap', async () => {
    expect(await checkAdmission(deposit(), PRICE, deps())).toEqual({ admit: true })
  })
  it('hook returns an x402 abort directive and reports the refusal', async () => {
    const seen: string[] = []
    const hook = admissionHook(deps({ depositsPaused: () => true }), (a, id) => seen.push(`${a.reason}:${id}`))
    const out = await hook({ paymentPayload: { payload: deposit() }, requirements: { amount: '1000' } })
    expect(out).toMatchObject({ abort: true, reason: ERR_DEPOSITS_PAUSED })
    expect(seen).toEqual([`${ERR_DEPOSITS_PAUSED}:${CH}`])
    expect(await admissionHook(deps())({ paymentPayload: { payload: voucher() }, requirements: { amount: '1000' } })).toBeUndefined()
  })
})

describe('P3 provisional credit cap (opt-in)', () => {
  const caps = { perChannel: 5_000n }
  it('is off without caps', async () => {
    const d = deps({ rows: { [CH]: { charged: '900000', balance: '1000000' } }, tiers: { [CH]: [{ amount: 1_000_000n, tier: 'trusted' }] } })
    expect(await checkAdmission(voucher(), PRICE, d)).toEqual({ admit: true })
  })
  it('admits up to the cap against a TRUSTED deposit, then refuses with Retry-After', async () => {
    const tiers = { [CH]: [{ amount: 1_000_000n, tier: 'trusted' as const, ageSecs: 100 }] }
    expect(await checkAdmission(voucher(), PRICE, deps({ caps, tiers, rows: { [CH]: { charged: '4000', balance: '1000000' } } }))).toEqual({ admit: true })
    const r = await checkAdmission(voucher(), PRICE, deps({ caps, tiers, rows: { [CH]: { charged: '4500', balance: '1000000' } } }))
    expect(r).toMatchObject({ admit: false, reason: 'aevum_provisional_credit_exhausted', retryAfterSecs: 1700 })
  })
  it('lifts the cap once the deposit is VIRTUAL', async () => {
    const d = deps({ caps, tiers: { [CH]: [{ amount: 1_000_000n, tier: 'virtual' }] }, rows: { [CH]: { charged: '900000', balance: '1000000' } } })
    expect(await checkAdmission(voucher(), PRICE, d)).toEqual({ admit: true })
  })
  it('admits the first charge carried by a new deposit', async () => {
    expect(await checkAdmission(deposit(), PRICE, deps({ caps }))).toEqual({ admit: true })
  })
  it('refuses when the global provisional budget is used by other channels', async () => {
    const d = deps({
      caps: { perChannel: 5_000n, global: 6_000n },
      rows: { [CH]: { charged: '0', balance: '1000000' }, [CH2]: { charged: '5500', balance: '1000000' } },
      tiers: { [CH]: [{ amount: 1_000_000n, tier: 'trusted' }], [CH2]: [{ amount: 1_000_000n, tier: 'pending' }] },
    })
    expect(await checkAdmission(voucher(CH), PRICE, d)).toMatchObject({ admit: false, reason: 'aevum_provisional_credit_exhausted' })
  })
  it('lets unknown channels through to upstream verify', async () => {
    expect(await checkAdmission(voucher(), PRICE, deps({ caps }))).toEqual({ admit: true })
  })
})

describe('depositTiersFromJournal', () => {
  it('maps journal states to tiers and filters by channel', () => {
    const now = 1_000_000
    const e = (state: any, ch: string, amount?: string, kind: any = 'deposit') => ({ hash: '0x' + Math.random().toString(16).slice(2), kind, state, createdAt: now - 60_000, updatedAt: now, channelHints: [ch], payload: amount ? { amount } : undefined })
    const out = depositTiersFromJournal([e('SENT', CH, '1'), e('TRUSTED', CH.toUpperCase().replace('0X', '0x'), '2'), e('VERIFIED', CH, '3'), e('FAILED', CH, '4'), e('TRUSTED', CH2, '5'), e('TRUSTED', CH, '6', 'claim'), e('TRUSTED', CH)], CH, now)
    expect(out).toEqual([
      { amount: 1n, tier: 'pending', ageSecs: 60 },
      { amount: 2n, tier: 'trusted', ageSecs: 60 },
      { amount: 3n, tier: 'verified', ageSecs: 60 },
    ])
  })
})
