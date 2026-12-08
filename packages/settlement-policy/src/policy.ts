// SPDX-License-Identifier: Apache-2.0
import type { Hex } from 'viem'
import { AEVUM_RECOMMENDED } from './config.ts'
import { DecisionLog } from './decisionLog.ts'
import { TxJournal, type TxState } from './journal.ts'
import { TierReconciler } from './reconciler.ts'
import type { ChainReader, Decision, PolicyHost, TierSource } from './types.ts'
import { FileWatcherStateStore, MemoryWatcherStateStore, WithdrawWatcher, type WatcherStateStore } from './watcher.ts'

export interface SettlementPolicyOptions {
  host: PolicyHost
  chain: ChainReader
  tiers: TierSource
  receiver: Hex
  token: Hex
  /** JSONL journal path (in-memory when omitted). */
  journalPath?: string
  /** Watcher state (cursor + tracked withdrawals) path, or a custom store. */
  watcherState?: string | WatcherStateStore
  startBlock?: bigint
  reconcileIntervalMs?: number
  watchIntervalMs?: number
  dropAfterMs?: number
  deadlineMarginSecs?: number
  onAlert?: (d: Decision) => void
  onDepositLost?: ConstructorParameters<typeof TierReconciler>[0]['onDepositLost']
  now?: () => number
}

/** Per-channel view (D). Amounts are decimal strings in token base units. */
export interface ChannelStatus {
  channelId: string
  payer: string
  /** chargedCumulativeAmount: value already served. */
  accepted: string
  /** signedMaxClaimable: ceiling of the latest voucher. */
  signedCeiling: string
  /** Escrow balance as mirrored in the row (upstream overwrites it from chain). */
  escrow: string
  claimed: { trusted: string; virtual: string; verified: string }
  /** accepted − claimed.virtual: lost if trusted state rolls back and the voucher cannot be re-claimed. */
  atRisk: string
  /** accepted − claimed.trusted: not yet claimed at all. */
  outstanding: string
  withdrawal: { pending: boolean; finalizeAfter?: number }
  unbacked: boolean
  txs: { hash: string; kind: string; state: TxState; blockNumber?: string; updatedAt: number }[]
}

export interface PolicyStatus {
  at: number
  depositsPaused: boolean
  receiver: { receiver: string; token: string; claimed?: string; settled?: string; error?: string }
  channels: ChannelStatus[]
  decisions: Decision[]
}

const nonNeg = (x: bigint) => (x > 0n ? x : 0n)

/**
 * Finality-aware settlement policy: composes the {@link TxJournal}, {@link TierReconciler}
 * and {@link WithdrawWatcher} around an x402 batch-settlement self-managed server.
 *
 * Wiring: spread `policy.hooks()` into the upstream `AutoSettlementConfig`, consult
 * `policy.depositsPaused` before admitting deposits, call `start()` after the server boots,
 * and serve `getStatus()` at `/x402/status`.
 */
export class SettlementPolicy {
  readonly log: DecisionLog
  readonly journal: TxJournal
  readonly reconciler: TierReconciler
  readonly watcher: WithdrawWatcher
  readonly #o: SettlementPolicyOptions
  #timers: ReturnType<typeof setInterval>[] = []

  constructor(o: SettlementPolicyOptions) {
    this.#o = o
    this.log = new DecisionLog({ now: o.now })
    this.journal = new TxJournal(o.journalPath)
    this.reconciler = new TierReconciler({ host: o.host, chain: o.chain, tiers: o.tiers, journal: this.journal, log: this.log, receiver: o.receiver, token: o.token, dropAfterMs: o.dropAfterMs, onDepositLost: o.onDepositLost, now: o.now })
    const store = typeof o.watcherState === 'string' ? new FileWatcherStateStore(o.watcherState) : o.watcherState ?? new MemoryWatcherStateStore()
    this.watcher = new WithdrawWatcher({ host: o.host, chain: o.chain, reconciler: this.reconciler, log: this.log, store, startBlock: o.startBlock, deadlineMarginSecs: o.deadlineMarginSecs, onAlert: o.onAlert, nowSecs: o.now && (() => Math.floor(o.now!() / 1000)) })
  }

  /** `onClaim` / `onSettle` for upstream `AutoSettlementConfig` (journals every tx). */
  hooks() {
    return this.reconciler.hooks()
  }

  /** Journal a claim tx explicitly (e.g. from a one-shot `manager.claim()`). */
  recordClaim(hash: string, channelIds?: string[]) {
    return this.reconciler.record('claim', hash, channelIds ? { channelHints: channelIds } : {})
  }

  recordSettle(hash: string) {
    return this.reconciler.record('settle', hash)
  }

  /** Journal a deposit tx with its signed authorization (for re-broadcast after rollback). */
  recordDeposit(hash: string, channelId: string, payload?: unknown) {
    return this.reconciler.record('deposit', hash, { channelHints: [channelId], payload })
  }

  /** True while the deadline guard has stopped new deposits server-wide. */
  get depositsPaused(): boolean {
    return this.watcher.depositsPaused
  }

  /** Boot reconciliation, then periodic reconcile + watch loops. */
  async start(): Promise<void> {
    await this.reconciler.boot()
    await this.watcher.poll().catch(err => this.log.add({ type: 'watch.error', level: 'warn', message: String(err) }))
    const guard = (f: () => Promise<unknown>, type: string) => () => void f().catch(err => this.log.add({ type, level: 'warn', message: String(err) }))
    this.#timers.push(
      setInterval(guard(() => this.reconciler.poll(), 'reconcile.error'), this.#o.reconcileIntervalMs ?? AEVUM_RECOMMENDED.reconcileIntervalMs),
      setInterval(guard(() => this.watcher.poll(), 'watch.error'), this.#o.watchIntervalMs ?? AEVUM_RECOMMENDED.watchIntervalMs),
    )
  }

  stop(): void {
    for (const t of this.#timers) clearInterval(t)
    this.#timers = []
    this.journal.close()
  }

  /** Snapshot for the status page / demo UI. */
  async getStatus(opts: { decisions?: number } = {}): Promise<PolicyStatus> {
    const { host, chain, receiver, token } = this.#o
    const withdrawals = new Map(this.watcher.withdrawals().map(w => [w.channelId.toLowerCase(), w]))
    const channels: ChannelStatus[] = []
    for (const row of await host.storage.list()) {
      const c = this.reconciler.claimedTiers(row.channelId)
      const accepted = BigInt(row.chargedCumulativeAmount)
      const w = withdrawals.get(row.channelId.toLowerCase())
      channels.push({
        channelId: row.channelId,
        payer: row.channelConfig.payer,
        accepted: accepted.toString(),
        signedCeiling: row.signedMaxClaimable,
        escrow: row.balance,
        claimed: { trusted: c.trusted.toString(), virtual: c.virtual.toString(), verified: c.verified.toString() },
        atRisk: nonNeg(accepted - c.virtual).toString(),
        outstanding: nonNeg(accepted - c.trusted).toString(),
        withdrawal: { pending: row.withdrawRequestedAt > 0 || !!w, ...(w ? { finalizeAfter: w.finalizeAfter } : {}) },
        unbacked: this.reconciler.unbacked.has(row.channelId),
        txs: this.reconciler.entriesFor(row.channelId).map(e => ({ hash: e.hash, kind: e.kind, state: e.state, blockNumber: e.blockNumber, updatedAt: e.updatedAt })),
      })
    }
    let rcv: PolicyStatus['receiver'] = { receiver, token }
    try {
      const r = await chain.readReceiver(receiver, token)
      rcv = { ...rcv, claimed: r.totalClaimed.toString(), settled: r.totalSettled.toString() }
    } catch (err) {
      rcv.error = String(err)
    }
    return { at: (this.#o.now ?? Date.now)(), depositsPaused: this.depositsPaused, receiver: rcv, channels, decisions: this.log.recent(opts.decisions ?? 100) }
  }
}
