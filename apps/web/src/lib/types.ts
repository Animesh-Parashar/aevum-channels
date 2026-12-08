// SPDX-License-Identifier: Apache-2.0
/**
 * Wire types for the demo server API (apps/API.md) and the settlement policy status
 * (packages/settlement-policy/src/policy.ts `getStatus()`). Every field is treated as
 * possibly missing: the UI shows "—" rather than inventing a value.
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
  policy?: { withdrawDelay?: number; claimIntervalSecs?: number; settleIntervalSecs?: number }
  /** Not in API.md yet (optional): false when DEMO_CONTROLS is off. */
  demoControls?: boolean
}

export type TxState = 'SENT' | 'TRUSTED' | 'VIRTUAL' | 'VERIFIED' | 'DROPPED' | 'ROLLED_BACK' | 'FAILED'

export interface ChannelStatus {
  channelId: string
  payer?: string
  accepted?: string
  signedCeiling?: string
  escrow?: string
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
  /** Not in API.md yet (optional): true when the tx was made before this session (pre-staged). */
  prestaged?: boolean
}

export interface ChainInfo {
  latestBlock?: number
  virtualBatch?: number
  verifiedBatch?: number
  finalizedBlock?: number
  lagSeconds?: { virtual?: number; verified?: number }
}

export interface RequestStats {
  total?: number
  paid?: number
  rejected?: number
  p50ms?: number
  p95ms?: number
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
}

export type LabEvent =
  | { type: 'request'; data: RequestEvent }
  | { type: 'decision'; data: Decision }
  | { type: 'tx'; data: OnchainTx }
  | { type: 'status'; data: LabStatus }

export type DemoAction =
  | 'agent/run'
  | 'agent/reset-state'
  | 'claim'
  | 'settle'
  | 'withdraw/initiate'
  | 'refund'
  | 'attack/overclaim'
  | 'fork/rollback-claim'
  | 'fork/warp'
