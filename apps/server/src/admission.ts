// SPDX-License-Identifier: Apache-2.0
/**
 * Admission checks run as an x402 `beforeVerify` hook (manual hooks run before the scheme's own,
 * so a refusal here means the payment is never verified, deposited or served):
 *
 * 1. Deposits paused (policy deadline guard, or operator override) → new deposits get a 402
 *    `aevum_deposits_paused`. Vouchers on already-funded channels are still served.
 * 2. P3 (opt-in, `PROVISIONAL_CAP`): `admitCharge` from the settlement policy bounds the credit
 *    served against deposits that have not reached the VIRTUAL tier.
 */
import { admitCharge, type JournalEntry, type Tier, type TxState } from '@aevum-channels/settlement-policy'

export const ERR_DEPOSITS_PAUSED = 'aevum_deposits_paused'

export type Admission = { admit: true } | { admit: false; reason: string; message: string; retryAfterSecs?: number }

interface RowLike { channelId: string; chargedCumulativeAmount: string; balance: string }

export interface AdmissionDeps {
  depositsPaused(): boolean
  getChannel(channelId: string): Promise<RowLike | undefined>
  listChannels(): Promise<RowLike[]>
  /** Journaled deposits of a channel (amount + tier + age). */
  deposits(channelId: string): { amount: bigint; tier: Tier; ageSecs?: number }[]
  caps?: { perChannel: bigint; global?: bigint }
}

/** Minimal view of a batch-settlement payment payload. */
interface PayloadLike {
  type?: string
  voucher?: { channelId?: string }
  deposit?: { amount?: string }
}

const TIER_OF: Record<TxState, Tier | undefined> = {
  SENT: 'pending', TRUSTED: 'trusted', VIRTUAL: 'virtual', VERIFIED: 'verified', DROPPED: 'dropped', ROLLED_BACK: 'reorged', FAILED: undefined,
}

/** Deposit tiers for a channel from the policy journal (deposit entries carry `{ amount }` as payload). */
export function depositTiersFromJournal(entries: JournalEntry[], channelId: string, nowMs = Date.now()) {
  const id = channelId.toLowerCase()
  return entries.flatMap(e => {
    const tier = TIER_OF[e.state]
    const amount = (e.payload as { amount?: string } | undefined)?.amount
    if (e.kind !== 'deposit' || !tier || !amount || !e.channelHints?.some(h => h.toLowerCase() === id)) return []
    return [{ amount: BigInt(amount), tier, ageSecs: Math.floor((nowMs - e.createdAt) / 1000) }]
  })
}

/** Provisional credit a channel currently uses: max(0, charged − settled part of balance), capped at provisional. */
function provisionalUsed(row: RowLike, deps: AdmissionDeps): bigint {
  const r = admitCharge({ channel: { charged: BigInt(row.chargedCumulativeAmount), balance: BigInt(row.balance) }, price: 0n, depositTiers: deps.deposits(row.channelId), caps: { perChannel: 0n } })
  const used = BigInt(row.chargedCumulativeAmount) - (BigInt(row.balance) - r.provisional)
  return used <= 0n ? 0n : used > r.provisional ? r.provisional : used
}

export async function checkAdmission(payload: PayloadLike, price: bigint, deps: AdmissionDeps): Promise<Admission> {
  const isDeposit = payload.type === 'deposit'
  if (isDeposit && deps.depositsPaused()) {
    return { admit: false, reason: ERR_DEPOSITS_PAUSED, message: 'new deposits are paused (settlement-policy withdrawal deadline guard or operator pause); retry later' }
  }
  const channelId = payload.voucher?.channelId
  if (!deps.caps || !channelId || (payload.type !== 'voucher' && !isDeposit)) return { admit: true }

  const row = await deps.getChannel(channelId)
  if (!row && !isDeposit) return { admit: true } // unknown channel: upstream verify decides
  const depositAmount = isDeposit ? BigInt(payload.deposit?.amount ?? '0') : 0n
  const depositTiers = deps.deposits(channelId)
  if (isDeposit) depositTiers.push({ amount: depositAmount, tier: 'pending', ageSecs: 0 })
  let globalUsed = 0n
  if (deps.caps.global !== undefined) {
    for (const other of await deps.listChannels()) if (other.channelId.toLowerCase() !== channelId.toLowerCase()) globalUsed += provisionalUsed(other, deps)
  }
  const r = admitCharge({
    channel: { charged: BigInt(row?.chargedCumulativeAmount ?? '0'), balance: BigInt(row?.balance ?? '0') + depositAmount },
    price,
    depositTiers,
    caps: { perChannel: deps.caps.perChannel, global: deps.caps.global, globalUsed },
  })
  if (r.admit) return { admit: true }
  return {
    admit: false,
    reason: r.reason!,
    retryAfterSecs: r.retryAfterSecs,
    message: r.reason === 'insufficient_balance'
      ? 'charge exceeds channel balance'
      : `provisional credit cap reached: ${r.provisional} of this channel's escrow is below the VIRTUAL tier; retry in ~${r.retryAfterSecs}s`,
  }
}

/** x402 `BeforeVerifyHook` wrapper. */
export function admissionHook(deps: AdmissionDeps, onRefuse?: (a: Extract<Admission, { admit: false }>, channelId?: string) => void) {
  return async (ctx: { paymentPayload: { payload: unknown }; requirements: { amount: string } }) => {
    const payload = ctx.paymentPayload.payload as PayloadLike
    const a = await checkAdmission(payload, BigInt(ctx.requirements.amount), deps)
    if (a.admit) return undefined
    onRefuse?.(a, payload.voucher?.channelId)
    return { abort: true as const, reason: a.reason, message: a.message }
  }
}
