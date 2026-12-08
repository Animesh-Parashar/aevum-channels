// SPDX-License-Identifier: Apache-2.0
import type { ChannelRow, ChannelStorageLike, PolicyHost } from './types.ts'

/** Structural subset of `@x402/evm` `BatchSettlementChannelManager`. */
export interface ChannelManagerLike<T extends ChannelRow> {
  claim(opts?: { selectClaimChannels?: (channels: T[], ctx: unknown) => T[] | Promise<T[]> }): Promise<{ transaction: string }[]>
  settle(): Promise<{ transaction: string }>
}

/**
 * Adapts an upstream `BatchSettlementChannelManager` + its `ChannelStorage` to {@link PolicyHost}.
 * A targeted claim uses `selectClaimChannels`; upstream still adds withdraw-pending channels
 * back in (channelManager.ts:935-951), which is harmless here.
 */
export function x402PolicyHost<T extends ChannelRow>(manager: ChannelManagerLike<T>, storage: ChannelStorageLike<T>): PolicyHost<T> {
  return {
    storage,
    claim(channelIds) {
      if (!channelIds) return manager.claim()
      const want = new Set(channelIds.map(id => id.toLowerCase()))
      return manager.claim({ selectClaimChannels: chs => chs.filter(c => want.has(c.channelId.toLowerCase())) })
    },
    settle: () => manager.settle(),
  }
}
