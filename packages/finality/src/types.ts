// SPDX-License-Identifier: Apache-2.0
import type { Client, Hash } from 'viem'

/**
 * Settlement tier of a transaction or block.
 *
 * - `unknown`  — not found, or could not be determined (fail-closed).
 * - `pending`  — known to the node (mempool) but not yet in a block.
 * - `trusted`  — in a block at `latest` (sequencer-trusted; may still reorg).
 * - `virtual`  — its batch has been sequenced to the DA/L1 layer (CDK). In `tags`/`depth` mode: `safe` / safe depth.
 * - `verified` — its batch is proven (CDK). Equals the `finalized` tag. In `depth` mode: final depth.
 * - `dropped`  — was pending, then vanished for `dropAfter` consecutive polls (tracker only).
 * - `reorged`  — was included, then the receipt disappeared or the block hash at that height changed.
 */
export type Tier = 'unknown' | 'pending' | 'trusted' | 'virtual' | 'verified' | 'dropped' | 'reorged'

/** How tiers are derived: CDK zkEVM batch RPCs, `safe`/`finalized` tags, or confirmation depth. */
export type Mode = 'cdk' | 'tags' | 'depth'

export interface BlockStatus {
  tier: Tier
  mode?: Mode
  blockNumber?: bigint
  blockHash?: Hash
  /** Canonical hash at `blockNumber` when it differs from the expected one (reorg evidence). */
  canonicalHash?: Hash
  batchNumber?: bigint
  /** L1/DA tx that sequenced the batch (CDK, tier >= virtual). */
  sendSequencesTxHash?: Hash
  /** L1/DA tx that verified the batch (CDK, tier = verified). */
  verifyBatchTxHash?: Hash
  /** Unix ms when this status was observed. */
  observedAt: number
  /** Set when the tier is `unknown` because of an RPC failure. */
  error?: string
}

export interface TxStatus extends BlockStatus {
  txHash: Hash
  receiptStatus?: 'success' | 'reverted'
}

export interface ChainTiers {
  mode: Mode
  latestBlock: bigint
  /** CDK only: latest trusted (open) batch. */
  trustedBatch?: bigint
  virtualBatch?: bigint
  verifiedBatch?: bigint
  safeBlock?: bigint
  finalizedBlock?: bigint
  /** Seconds between the latest block and the newest virtual/verified point (estimates). */
  lagSeconds: { virtual?: number; verified?: number }
  observedAt: number
}

export interface Transition {
  txHash: Hash
  from: Tier
  to: Tier
  status: TxStatus
}

export interface FinalityTrackerOptions {
  /** viem client (e.g. PublicClient). Use `http(url, { batch: true })` to coalesce calls into JSON-RPC batches. */
  client: Pick<Client, 'request'>
  /** Poll interval for `watch` (default 5000 ms). */
  pollMs?: number
  /** Upper bound for exponential backoff after RPC errors (default 60000 ms). */
  maxBackoffMs?: number
  /** Force a mode instead of auto-detecting (default `'auto'`). */
  mode?: Mode | 'auto'
  /** Confirmation depths for `depth` mode (defaults: safe 10, final 64). */
  depth?: { safe: number; final: number }
  /** Consecutive "not found" polls before a pending tx is reported `dropped` (default 3). */
  dropAfter?: number
  /** Fetch sendSequencesTxHash / verifyBatchTxHash for virtual/verified batches (default true). */
  includeBatchTxs?: boolean
  /** Called with errors from the background polling loop. */
  onError?: (err: unknown) => void
}
