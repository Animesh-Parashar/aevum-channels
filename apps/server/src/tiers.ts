// SPDX-License-Identifier: Apache-2.0
/**
 * Adapter from `@aevum-channels/finality` to the settlement policy's `TierSource`.
 * The two packages share the tier vocabulary, so this only narrows the result shape and keeps
 * the policy fail-closed: lookup errors surface as `unknown`, never as a higher tier.
 */
import type { TierSource } from '@aevum-channels/settlement-policy'
import type { Hex } from 'viem'

/** Structural subset of `FinalityTracker` used here (easy to fake in tests). */
export interface TxTierLookup {
  getTxTier(hash: Hex): Promise<{ tier: string; blockNumber?: bigint; blockHash?: Hex }>
}

const KNOWN = new Set(['pending', 'trusted', 'virtual', 'verified', 'dropped', 'reorged', 'unknown'])

export function trackerTierSource(tracker: TxTierLookup): TierSource {
  return {
    async getTxTier(hash) {
      try {
        const s = await tracker.getTxTier(hash)
        const tier = (KNOWN.has(s.tier) ? s.tier : 'unknown') as Awaited<ReturnType<TierSource['getTxTier']>>['tier']
        return { tier, ...(s.blockNumber !== undefined ? { blockNumber: s.blockNumber } : {}), ...(s.blockHash ? { blockHash: s.blockHash } : {}) }
      } catch {
        return { tier: 'unknown' }
      }
    },
  }
}
