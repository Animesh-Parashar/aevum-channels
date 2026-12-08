// SPDX-License-Identifier: Apache-2.0
/**
 * Adapter interfaces. The policy couples to the upstream x402 `batch-settlement`
 * server only through these small, structural shapes, so it can be unit-tested with
 * fakes and survives SDK refactors. `@x402/evm`'s `Channel` / `ChannelStorage` and
 * `BatchSettlementChannelManager` satisfy them structurally.
 */
import type { Hex } from 'viem'

/** Subset of upstream `Channel` (storage/channel.ts) the policy reads or writes. */
export interface ChannelRow {
  channelId: string
  channelConfig: { payer: string; receiver: string; token: string; withdrawDelay: number }
  /** "accepted": cumulative amount the server has served against signed vouchers. */
  chargedCumulativeAmount: string
  /** Ceiling of the latest signed voucher. */
  signedMaxClaimable: string
  balance: string
  /** Upstream max-merges this field (never lowers it); only the reconciler may lower it. */
  totalClaimed: string
  withdrawRequestedAt: number
  onchainSyncedAt?: number
}

/** Subset of upstream `ChannelStorage`; `updateChannel` must be atomic per channel. */
export interface ChannelStorageLike<T extends ChannelRow = ChannelRow> {
  get(channelId: string): Promise<T | undefined>
  list(): Promise<T[]>
  updateChannel(channelId: string, update: (current: T | undefined) => T | undefined): Promise<unknown>
}

/** What the policy needs from the self-managed resource server. */
export interface PolicyHost<T extends ChannelRow = ChannelRow> {
  storage: ChannelStorageLike<T>
  /** Claim now. `channelIds` restricts the claim to those channels (all claimable when omitted). */
  claim(channelIds?: string[]): Promise<{ transaction: string }[]>
  /** Run `settle(receiver, token)`; `transaction` is "" when there was nothing to settle. */
  settle(): Promise<{ transaction: string }>
}

/** Tier vocabulary shared with `@aevum-channels/finality`. */
export type Tier = 'pending' | 'trusted' | 'virtual' | 'verified' | 'dropped' | 'reorged' | 'unknown'

/** Injected tier lookup (implemented by `@aevum-channels/finality`). */
export interface TierSource {
  getTxTier(hash: Hex): Promise<{ tier: Tier; blockNumber?: bigint; blockHash?: Hex }>
}

/** Decoded event from a receipt or log page. */
export type SettlementEvent =
  | { kind: 'claimed'; channelId: Hex; newTotalClaimed: bigint }
  | { kind: 'deposited'; channelId: Hex; amount: bigint; newBalance: bigint }
  | { kind: 'settled'; receiver: Hex; token: Hex; amount: bigint }
  | { kind: 'withdrawInitiated'; channelId: Hex; amount: bigint; finalizeAfter: number; blockNumber: bigint; txHash: Hex }
  | { kind: 'withdrawFinalized'; channelId: Hex; amount: bigint; blockNumber: bigint; txHash: Hex }

export interface ReceiptInfo {
  status: 'success' | 'reverted'
  blockNumber: bigint
  blockHash: Hex
  /** Events emitted by the settlement contract only. */
  events: SettlementEvent[]
}

/** Chain reads (see `createViemChainReader`). All reads are at `latest` unless a tag is given. */
export interface ChainReader {
  getBlockNumber(): Promise<bigint>
  /** Canonical block hash at a height, or null when the chain is now shorter. */
  getBlockHash(blockNumber: bigint): Promise<Hex | null>
  /** Receipt, or null when the tx is not (or no longer) included. */
  getReceipt(hash: Hex): Promise<ReceiptInfo | null>
  readChannel(channelId: Hex, blockTag?: 'latest' | 'finalized'): Promise<{ balance: bigint; totalClaimed: bigint }>
  readPendingWithdrawal(channelId: Hex): Promise<{ amount: bigint; initiatedAt: number }>
  readReceiver(receiver: Hex, token: Hex): Promise<{ totalClaimed: bigint; totalSettled: bigint }>
  /** WithdrawInitiated / WithdrawFinalized logs in [fromBlock, toBlock] (caller keeps the range ≤ 1000). */
  getWithdrawLogs(fromBlock: bigint, toBlock: bigint): Promise<SettlementEvent[]>
}

/** Human-readable record of a policy decision (drives the demo UI). */
export interface Decision {
  at: number
  /** Short machine tag, e.g. `claim.rolled_back`, `row.lowered`, `withdraw.detected`. */
  type: string
  message: string
  channelId?: string
  txHash?: string
  level: 'info' | 'warn' | 'alert'
}
