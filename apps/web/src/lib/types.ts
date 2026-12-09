// SPDX-License-Identifier: Apache-2.0
/**
 * Wire types for the demo server API (apps/API.md) and the settlement policy status
 * (packages/settlement-policy/src/policy.ts `getStatus()`). Every field is treated as
 * possibly missing: the UI shows "n/a" rather than inventing a value.
 * All amounts are decimal strings in tUSD8 base units (6 decimals).
 */

export interface LabConfig {
  network?: string
  chainId?: number
  mode?: 'testnet' | 'fork' | string
  rpcUrl?: string
  explorer?: string
  contracts?: { settlement?: string; collector?: string; token?: string }
  receiver?: string
  receiverAuthorizer?: string
  facilitator?: string
  price?: { max?: string; decimals?: number; symbol?: string }
  policy?: { withdrawDelay?: number; claimIntervalSecs?: number; settleIntervalSecs?: number; provisionalCap?: string | null }
  /** false when DEMO_CONTROLS is off; "token" when POST /api/demo/* need an `x-demo-token` header (DEMO_TOKEN). */
  demoControls?: boolean | 'token'
  agent?: { payer?: string | null; payerAuthorizer?: string | null }
}

export type TxState = 'SENT' | 'TRUSTED' | 'VIRTUAL' | 'VERIFIED' | 'DROPPED' | 'ROLLED_BACK' | 'FAILED'

export interface ChannelStatus {
  channelId: string
  payer?: string
  accepted?: string
  signedCeiling?: string
  escrow?: string
  /** Sum of Deposited events seen by this server process; null when none were observed (e.g. after a restart). */
  deposited?: string | null
  claimed?: { trusted?: string; virtual?: string; verified?: string }
  atRisk?: string
  outstanding?: string
  withdrawal?: { pending?: boolean; finalizeAfter?: number }
  unbacked?: boolean
  txs?: { hash: string; kind: string; state: TxState | string; blockNumber?: string; updatedAt?: number }[]
}

export interface Decision {
  at: number
  type: string
  message: string
  channelId?: string
  txHash?: string
  level: 'info' | 'warn' | 'alert' | string
}

export interface OnchainTx {
  hash: string
  kind: string
  gasUsed?: string
  tier?: string
  block?: number
  explorerUrl?: string
  /** Unix seconds. */
  at?: number
  /** true for deploy/funding txs made at server boot (before this session). */
  prestaged?: boolean
  label?: string
  status?: 'success' | 'reverted' | string
}

export interface ChainInfo {
  latestBlock?: number
  virtualBatch?: number
  verifiedBatch?: number
  finalizedBlock?: number
  lagSeconds?: { virtual?: number; verified?: number }
  mode?: 'cdk' | 'tags' | 'depth' | string
}

export interface RequestStats {
  total?: number
  paid?: number
  rejected?: number
  p50ms?: number
  p95ms?: number
  unpaidProbes?: number
}

export interface LabStatus {
  at?: number
  depositsPaused?: boolean
  receiver?: { receiver?: string; token?: string; claimed?: string; settled?: string; error?: string }
  channels?: ChannelStatus[]
  decisions?: Decision[]
  chain?: ChainInfo
  requests?: RequestStats
  onchainTxs?: OnchainTx[]
  provisionalCap?: string | null
}

export interface RequestEvent {
  at: number
  channelId?: string
  status: number
  charged?: string
  cumulative?: string
  signedCeiling?: string
  latencyMs?: number
  reason?: string
}

export interface DemoResponse {
  ok: boolean
  txHash?: string
  message?: string
  error?: string
  result?: Record<string, unknown>
  /** `agent/stale-voucher`: HTTP status and x402 reason the paid resource answered, and the channel used. */
  status?: number
  reason?: string | null
  channelId?: string
}

export type LabEvent =
  | { type: 'request'; data: RequestEvent }
  | { type: 'decision'; data: Decision }
  | { type: 'tx'; data: OnchainTx }
  | { type: 'status'; data: LabStatus }

export type DemoAction =
  | 'agent/run'
  | 'agent/reset-state'
  | 'agent/stale-voucher'
  | 'claim'
  | 'settle'
  | 'withdraw/initiate'
  | 'refund'
  | 'attack/overclaim'
  | 'fork/rollback-claim'
  | 'fork/warp'
  | 'deposits/pause'

// ---- GET /api/bench (bench/results/*.json as-is) ----

export type BenchLabel = 'testnet-receipt' | 'fork-measured' | 'extrapolated' | 'SAMPLE-NOT-MEASURED' | string

export interface BenchStep {
  gasUsed: number | null
  txCount: number
  label: BenchLabel
  txHashes?: string[]
  function?: string
  note?: string
}

export interface BenchChannel {
  label: BenchLabel
  sample?: boolean
  description?: string
  measuredOn?: { network?: string; forkBlock?: number | null; contract?: string; commit?: string; script?: string }
  measuredAtN?: number[]
  lockedCapital: { depositBaseUnits: string; pricePerRequestBaseUnits: string; decimals?: number; note?: string }
  steps: { deposit: BenchStep; topUp?: BenchStep; claim: BenchStep; settle: BenchStep; refundOrWithdraw?: BenchStep }
  includeRefundInLifecycle?: boolean
}

export interface BenchStats {
  n: number
  min: number
  median: number
  max: number
}

export interface BenchExact {
  label: BenchLabel
  summary?: Record<string, BenchStats>
}

export interface Bench {
  channel?: BenchChannel[]
  exact?: BenchExact | null
  others?: { onchainBaselines?: { label?: BenchLabel; perRequestSummary?: Record<string, BenchStats> } | null }
}
