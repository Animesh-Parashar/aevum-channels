// SPDX-License-Identifier: Apache-2.0
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import type { Hex } from 'viem'
import { AEVUM_RECOMMENDED } from './config.ts'
import type { DecisionLog } from './decisionLog.ts'
import type { TierReconciler } from './reconciler.ts'
import type { ChainReader, Decision, PolicyHost } from './types.ts'

/** A pending withdrawal observed on chain for a channel known to storage. */
export interface TrackedWithdrawal { channelId: string; amount: string; finalizeAfter: number; txHash: string }

/** Persisted watcher state: last fully-scanned block plus tracked withdrawals. */
export interface WatcherState { cursor?: string; withdrawals: Record<string, TrackedWithdrawal> }

/** Persistence for {@link WatcherState}. */
export interface WatcherStateStore {
  load(): WatcherState | undefined
  save(state: WatcherState): void
}

/** JSON file store with atomic replace (write tmp, rename). */
export class FileWatcherStateStore implements WatcherStateStore {
  readonly #path: string
  constructor(path: string) {
    this.#path = path
  }
  load(): WatcherState | undefined {
    if (!existsSync(this.#path)) return undefined
    try { return JSON.parse(readFileSync(this.#path, 'utf8')) as WatcherState } catch { return undefined }
  }
  save(state: WatcherState): void {
    mkdirSync(dirname(this.#path), { recursive: true })
    const tmp = `${this.#path}.tmp`
    writeFileSync(tmp, JSON.stringify(state), { flush: true })
    renameSync(tmp, this.#path)
  }
}

/** In-memory store (tests / ephemeral). */
export class MemoryWatcherStateStore implements WatcherStateStore {
  state: WatcherState | undefined
  load() { return this.state && structuredClone(this.state) }
  save(s: WatcherState) { this.state = structuredClone(s) }
}

export interface WithdrawWatcherOptions {
  host: PolicyHost
  chain: ChainReader
  reconciler: TierReconciler
  log: DecisionLog
  store: WatcherStateStore
  /** First block to scan when no cursor is persisted. Default: latest − `lookbackBlocks`. */
  startBlock?: bigint
  /** Default 8000 blocks ≈ 2.25 h at 1.013 s/block (> recommended 7200 s withdrawDelay). */
  lookbackBlocks?: bigint
  /** Max blocks per `eth_getLogs` (Aevum caps at 1000). */
  maxLogRange?: number
  /** Bound work per poll; remaining pages are scanned on the next poll. Default 50. */
  maxPagesPerPoll?: number
  deadlineMarginSecs?: number
  /** Unix seconds (injectable for tests). */
  nowSecs?: () => number
  onAlert?: (d: Decision) => void
}

/**
 * P2: watches `WithdrawInitiated` / `WithdrawFinalized`, marks rows withdraw-pending, claims
 * immediately, and runs the deadline guard that pauses deposits server-wide when a claim
 * has not reached TRUSTED shortly before `finalizeAfter`.
 */
export class WithdrawWatcher {
  readonly #o: WithdrawWatcherOptions
  #state: WatcherState | undefined
  #paused = false
  readonly #alerted = new Set<string>()
  #polling: Promise<void> | undefined

  constructor(opts: WithdrawWatcherOptions) {
    this.#o = opts
  }

  /** Global flag the server should consult before admitting new deposits. */
  get depositsPaused(): boolean {
    return this.#paused
  }

  /** Last fully scanned block, if any. */
  get cursor(): bigint | undefined {
    const c = this.#loaded().cursor
    return c === undefined ? undefined : BigInt(c)
  }

  /** Withdrawals currently tracked (keyed by lowercase channel id). */
  withdrawals(): TrackedWithdrawal[] {
    return Object.values(this.#loaded().withdrawals)
  }

  #loaded(): WatcherState {
    this.#state ??= this.#o.store.load() ?? { withdrawals: {} }
    return this.#state
  }

  /** Scans new blocks in ≤ `maxLogRange` pages, persisting the cursor after each page, then runs the guard. */
  poll(): Promise<void> {
    this.#polling ??= this.#poll().finally(() => (this.#polling = undefined))
    return this.#polling
  }

  async #poll(): Promise<void> {
    const { chain, store } = this.#o
    const state = this.#loaded()
    const range = BigInt(this.#o.maxLogRange ?? AEVUM_RECOMMENDED.maxLogRange)
    const latest = await chain.getBlockNumber()
    let from = state.cursor !== undefined
      ? BigInt(state.cursor) + 1n
      : this.#o.startBlock ?? (latest > (this.#o.lookbackBlocks ?? 8000n) ? latest - (this.#o.lookbackBlocks ?? 8000n) : 0n)
    for (let pages = 0; from <= latest && pages < (this.#o.maxPagesPerPoll ?? 50); pages++) {
      const to = from + range - 1n < latest ? from + range - 1n : latest
      for (const ev of await chain.getWithdrawLogs(from, to)) {
        if (ev.kind === 'withdrawInitiated') await this.#onInitiated(ev.channelId, ev.amount, ev.finalizeAfter, ev.txHash)
        else if (ev.kind === 'withdrawFinalized') this.#untrack(ev.channelId, `WithdrawFinalized (${ev.amount} paid to payer)`, ev.txHash)
      }
      state.cursor = to.toString()
      store.save(state)
      from = to + 1n
    }
    await this.checkDeadlines()
  }

  async #onInitiated(channelId: Hex, amount: bigint, finalizeAfter: number, txHash: Hex): Promise<void> {
    const { host, log, reconciler } = this.#o
    const id = channelId.toLowerCase()
    const row = (await host.storage.get(id)) ?? (await host.storage.get(channelId))
    if (!row) {
      log.add({ type: 'withdraw.ignored', channelId: id, txHash, message: 'WithdrawInitiated for a channel not in storage (ignored)' })
      return
    }
    const state = this.#loaded()
    if (state.withdrawals[id]?.txHash === txHash) return // replay after crash before cursor save
    state.withdrawals[id] = { channelId: row.channelId, amount: amount.toString(), finalizeAfter, txHash }
    this.#o.store.save(state)
    const initiatedAt = Math.max(1, finalizeAfter - row.channelConfig.withdrawDelay)
    await host.storage.updateChannel(row.channelId, cur =>
      !cur || cur.withdrawRequestedAt >= initiatedAt ? cur : { ...cur, withdrawRequestedAt: initiatedAt, onchainSyncedAt: Math.max(cur.onchainSyncedAt ?? 0, Date.now()) })
    log.add({ type: 'withdraw.detected', level: 'warn', channelId: id, txHash, message: `WithdrawInitiated amount=${amount} finalizeAfter=${new Date(finalizeAfter * 1000).toISOString()} → row marked withdraw-pending, claiming now` })
    try {
      await reconciler.reclaim([row.channelId], 'WithdrawInitiated')
    } catch (err) {
      log.add({ type: 'claim.error', level: 'warn', channelId: id, message: `immediate claim failed: ${String(err)} (deadline guard armed)` })
    }
  }

  #untrack(channelId: string, why: string, txHash?: string): void {
    const state = this.#loaded()
    const id = channelId.toLowerCase()
    if (!state.withdrawals[id]) return
    delete state.withdrawals[id]
    this.#o.store.save(state)
    this.#o.log.add({ type: 'withdraw.closed', channelId: id, txHash, message: why })
  }

  /**
   * Deadline guard: for each tracked withdrawal with `now > finalizeAfter − margin`, the on-chain
   * (`latest`, i.e. ≥ TRUSTED) `totalClaimed` must cover `min(accepted, balance)`. Any violation
   * raises an alert and pauses deposits; the pause lifts when no channel violates.
   */
  async checkDeadlines(): Promise<string[]> {
    const { host, chain, log } = this.#o
    const now = this.#o.nowSecs?.() ?? Math.floor(Date.now() / 1000)
    const margin = this.#o.deadlineMarginSecs ?? AEVUM_RECOMMENDED.deadlineMarginSecs
    const violators: string[] = []
    for (const w of this.withdrawals()) {
      if (now <= w.finalizeAfter - margin) continue
      const id = w.channelId as Hex
      if ((await chain.readPendingWithdrawal(id)).initiatedAt === 0) {
        this.#untrack(id, 'pending withdrawal cleared on chain (finalized or refunded)')
        continue
      }
      const row = await host.storage.get(w.channelId)
      if (!row) continue
      const onchain = await chain.readChannel(id)
      const charged = BigInt(row.chargedCumulativeAmount)
      const need = charged < onchain.balance ? charged : onchain.balance
      if (onchain.totalClaimed < need) violators.push(w.channelId)
    }
    for (const id of violators) {
      if (this.#alerted.has(id)) continue
      this.#alerted.add(id)
      const d = log.add({ type: 'deadline.alert', level: 'alert', channelId: id, message: `finalizeAfter within ${margin}s and claim not ≥ TRUSTED → deposits paused server-wide` })
      this.#o.onAlert?.(d)
    }
    for (const id of this.#alerted) if (!violators.includes(id)) this.#alerted.delete(id)
    if (violators.length) this.#paused = true
    else if (this.#paused) {
      this.#paused = false
      log.add({ type: 'deposits.resumed', message: 'deadline guard clear: deposits resumed' })
    }
    return violators
  }
}
