// SPDX-License-Identifier: Apache-2.0
import type { Hex } from 'viem'
import { AEVUM_RECOMMENDED } from './config.ts'
import type { DecisionLog } from './decisionLog.ts'
import { STATE_RANK, type JournalEntry, type TxJournal, type TxKind, type TxState } from './journal.ts'
import type { ChainReader, PolicyHost, Tier, TierSource } from './types.ts'

export interface TierReconcilerOptions {
  host: PolicyHost
  chain: ChainReader
  tiers: TierSource
  journal: TxJournal
  log: DecisionLog
  /** Receiver / token of this server (for the boot-time settle check). */
  receiver: Hex
  token: Hex
  /** SENT without receipt for longer than this is DROPPED. Default 120 s. */
  dropAfterMs?: number
  /** Called when a deposit is DROPPED/ROLLED_BACK, e.g. to re-submit the stored authorization. */
  onDepositLost?: (entry: JournalEntry) => Promise<void> | void
  now?: () => number
}

/** Per-tier claimed watermark of a channel. */
export interface ClaimedTiers { trusted: bigint; virtual: bigint; verified: bigint }

const TIER_STATE: Partial<Record<Tier, TxState>> = { trusted: 'TRUSTED', virtual: 'VIRTUAL', verified: 'VERIFIED' }
const max = (a: bigint, b: bigint) => (a > b ? a : b)

/**
 * P1: drives journaled txs through SENT→TRUSTED→VIRTUAL→VERIFIED and repairs server state
 * when a tx is DROPPED or ROLLED_BACK.
 *
 * The upstream server max-merges `totalClaimed`, so a claim that was included at the trusted
 * tier and then rolled back leaves the row inflated forever: the voucher is never re-claimed and
 * the payer can `finalizeWithdraw` that escrow (notes §3.2). This reconciler is the only place
 * allowed to *lower* `totalClaimed`, always to the on-chain value, followed by an immediate re-claim.
 */
export class TierReconciler {
  readonly #o: TierReconcilerOptions
  readonly #now: () => number
  #polling: Promise<void> | undefined
  /** Baselines read on boot: on-chain totalClaimed at `latest` and `finalized`. */
  readonly #baseline = new Map<string, { latest: bigint; finalized: bigint }>()
  /** Channels whose deposit was lost and not re-submitted. */
  readonly unbacked = new Set<string>()

  constructor(opts: TierReconcilerOptions) {
    this.#o = opts
    this.#now = opts.now ?? Date.now
  }

  /** Journals a tx (no-op for the empty hash upstream returns when nothing happened). */
  record(kind: TxKind, hash: string, extra: { channelHints?: string[]; payload?: unknown } = {}): JournalEntry | undefined {
    if (!hash) return undefined
    const isNew = !this.#o.journal.get(hash)
    const e = this.#o.journal.record({ hash, kind, ...extra, now: this.#now() })
    if (isNew) this.#o.log.add({ type: `${kind}.sent`, message: `${kind} tx journaled (SENT)`, txHash: e.hash, channelId: extra.channelHints?.join(',') })
    return e
  }

  /** Hooks to spread into upstream `AutoSettlementConfig` (`onClaim` / `onSettle`). */
  hooks(): { onClaim: (r: { transaction: string }) => void; onSettle: (r: { transaction: string }) => void } {
    return {
      onClaim: r => void this.record('claim', r.transaction),
      onSettle: r => void this.record('settle', r.transaction),
    }
  }

  /** One reconciliation pass over all non-terminal entries. Concurrent calls share one pass. */
  poll(): Promise<void> {
    // Clear the shared promise in `.finally()`, which always runs after the assignment. An
    // in-body `finally` would run before `??=` assigns when there is nothing to await (empty
    // journal), leaving a settled promise cached and turning every later poll() into a no-op.
    this.#polling ??= this.#pass().finally(() => (this.#polling = undefined))
    return this.#polling
  }

  async #pass(): Promise<void> {
    for (const e of this.#o.journal.active()) {
      try {
        await this.#step(e)
      } catch (err) {
        this.#o.log.add({ type: 'reconcile.error', level: 'warn', message: `reconcile ${e.kind} failed: ${String(err)}`, txHash: e.hash })
      }
    }
  }

  #transition(e: JournalEntry, state: TxState, patch: Partial<JournalEntry> = {}, level: 'info' | 'warn' = 'info'): JournalEntry {
    const next = this.#o.journal.update(e.hash, { ...patch, state }, this.#now())
    const ch = (next.claims?.map(c => c.channelId) ?? next.channelHints)?.join(',')
    this.#o.log.add({ type: `${e.kind}.${state.toLowerCase()}`, level, message: `${e.kind} ${e.state} → ${state}${next.blockNumber ? ` (block ${next.blockNumber})` : ''}`, txHash: e.hash, channelId: ch || undefined })
    return next
  }

  async #step(e: JournalEntry): Promise<void> {
    const { chain, tiers } = this.#o
    const hash = e.hash as Hex
    if (e.state === 'SENT') {
      const rc = await chain.getReceipt(hash)
      if (!rc) {
        const t = await tiers.getTxTier(hash)
        if (t.tier === 'dropped' || t.tier === 'reorged' || this.#now() - e.createdAt > (this.#o.dropAfterMs ?? AEVUM_RECOMMENDED.dropAfterMs)) {
          await this.#onLost(this.#transition(e, 'DROPPED', {}, 'warn'))
        }
        return
      }
      if (rc.status === 'reverted') {
        this.#transition(e, 'FAILED', { blockNumber: rc.blockNumber.toString(), blockHash: rc.blockHash }, 'warn')
        return
      }
      const claims = rc.events.flatMap(ev => (ev.kind === 'claimed' ? [{ channelId: ev.channelId.toLowerCase(), target: ev.newTotalClaimed.toString() }] : []))
      e = this.#transition(e, 'TRUSTED', { blockNumber: rc.blockNumber.toString(), blockHash: rc.blockHash, ...(claims.length ? { claims } : {}) })
    }
    // TRUSTED / VIRTUAL: detect rollback first, then upgrade monotonically.
    // The canonical block hash at the recorded height decides: a block hash commits to its
    // transactions, so the same hash means the tx is still included, whatever a tier lookup says.
    // RPC errors throw out of this step (logged, retried next poll) and never count as a rollback.
    const recorded = e.blockHash?.toLowerCase()
    const canonical = (await chain.getBlockHash(BigInt(e.blockNumber!)))?.toLowerCase()
    let rolledBack: boolean
    if (canonical !== undefined) rolledBack = canonical !== recorded
    else {
      // No block at that height any more (chain rewound below it): confirm with the receipt.
      const rc = await chain.getReceipt(hash)
      rolledBack = !rc || rc.blockHash.toLowerCase() !== recorded
    }
    if (rolledBack) {
      await this.#onLost(this.#transition(e, 'ROLLED_BACK', {}, 'warn'))
      return
    }
    const t = await tiers.getTxTier(hash)
    const target = TIER_STATE[t.tier]
    if (target && STATE_RANK[target] > STATE_RANK[e.state]) this.#transition(e, target)
  }

  async #onLost(e: JournalEntry): Promise<void> {
    const { host, log } = this.#o
    if (e.kind === 'claim' || e.kind === 'refund') {
      let ids = e.claims?.map(c => c.channelId) ?? e.channelHints ?? []
      if (ids.length === 0) ids = await this.sweep() // receipt never seen: find inflated rows
      else for (const id of ids) await this.resyncChannel(id)
      if (e.kind === 'claim' && ids.length) await this.reclaim(ids, `re-claim after ${e.state}`)
    } else if (e.kind === 'settle') {
      log.add({ type: 'settle.retry', message: `settle ${e.state}: re-running settle()`, txHash: e.hash })
      this.record('settle', (await host.settle()).transaction)
    } else if (e.kind === 'deposit') {
      for (const id of e.channelHints ?? []) await this.resyncChannel(id)
      if (this.#o.onDepositLost) {
        log.add({ type: 'deposit.resubmit', level: 'warn', message: `deposit ${e.state}: handing payload to onDepositLost`, txHash: e.hash })
        await this.#o.onDepositLost(e)
      } else {
        for (const id of e.channelHints ?? []) this.unbacked.add(id)
        log.add({ type: 'deposit.unbacked', level: 'alert', message: `deposit ${e.state}: charges served against it are unbacked`, txHash: e.hash, channelId: e.channelHints?.join(',') })
      }
    }
  }

  /** Claims the given channels now and journals the resulting txs. */
  async reclaim(channelIds: string[], why: string): Promise<string[]> {
    const results = await this.#o.host.claim(channelIds)
    const hashes = results.map(r => r.transaction).filter(Boolean)
    for (const h of hashes) this.record('claim', h, { channelHints: channelIds })
    this.#o.log.add({ type: 'claim.triggered', message: `${why}: claim(${channelIds.join(',')}) → ${hashes.length ? hashes.join(',') : 'nothing to claim'}`, channelId: channelIds.join(','), txHash: hashes[0] })
    return hashes
  }

  /**
   * Overwrites the row's `totalClaimed`/`balance` with the on-chain values (atomic
   * `updateChannel`). This is the ONLY code path that may lower `totalClaimed`. Also mirrors a
   * pending withdrawal into `withdrawRequestedAt`. Returns whether the row was lowered.
   */
  async resyncChannel(channelId: string): Promise<boolean> {
    const id = channelId as Hex
    const [onchain, pw] = await Promise.all([this.#o.chain.readChannel(id), this.#o.chain.readPendingWithdrawal(id)])
    let from: bigint | undefined
    await this.#o.host.storage.updateChannel(channelId, cur => {
      if (!cur) return cur
      const stored = BigInt(cur.totalClaimed)
      const wra = pw.initiatedAt > cur.withdrawRequestedAt ? pw.initiatedAt : cur.withdrawRequestedAt
      if (stored === onchain.totalClaimed && BigInt(cur.balance) === onchain.balance && wra === cur.withdrawRequestedAt) return cur
      from = stored > onchain.totalClaimed ? stored : undefined
      return { ...cur, totalClaimed: onchain.totalClaimed.toString(), balance: onchain.balance.toString(), withdrawRequestedAt: wra, onchainSyncedAt: this.#now() }
    })
    const b = this.#baseline.get(channelId.toLowerCase())
    if (b) this.#baseline.set(channelId.toLowerCase(), { latest: onchain.totalClaimed, finalized: b.finalized < onchain.totalClaimed ? b.finalized : onchain.totalClaimed })
    if (from !== undefined) {
      this.#o.log.add({ type: 'row.lowered', level: 'warn', channelId, message: `totalClaimed lowered ${from} → ${onchain.totalClaimed} (on-chain truth)` })
    }
    return from !== undefined
  }

  /**
   * Re-reads every stored channel, records boot baselines and lowers inflated rows.
   * Returns ids of channels that were lowered.
   */
  async sweep(): Promise<string[]> {
    const lowered: string[] = []
    for (const row of await this.#o.host.storage.list()) {
      const id = row.channelId as Hex
      const latest = await this.#o.chain.readChannel(id)
      const finalized = await this.#o.chain.readChannel(id, 'finalized').catch(() => ({ totalClaimed: 0n }))
      this.#baseline.set(row.channelId.toLowerCase(), { latest: latest.totalClaimed, finalized: finalized.totalClaimed })
      if (BigInt(row.totalClaimed) > latest.totalClaimed && (await this.resyncChannel(row.channelId))) lowered.push(row.channelId)
    }
    return lowered
  }

  /**
   * Boot: reconcile the journal, re-read every stored channel (re-claim inflated ones), and
   * settle if `receivers(receiver, token).totalClaimed > totalSettled`.
   */
  async boot(): Promise<void> {
    const { log, chain, host } = this.#o
    log.add({ type: 'boot', message: `boot: reconciling ${this.#o.journal.active().length} active journal entries` })
    await this.poll()
    const lowered = await this.sweep()
    if (lowered.length) await this.reclaim(lowered, 'boot: inflated rows')
    const r = await chain.readReceiver(this.#o.receiver, this.#o.token)
    if (r.totalClaimed > r.totalSettled) {
      log.add({ type: 'settle.boot', message: `boot: receiver has ${r.totalClaimed - r.totalSettled} claimed but unsettled → settle()` })
      this.record('settle', (await host.settle()).transaction)
    }
  }

  /** Highest claimed total per tier for a channel (journal claims + boot baselines). */
  claimedTiers(channelId: string): ClaimedTiers {
    const key = channelId.toLowerCase()
    const b = this.#baseline.get(key)
    const out: ClaimedTiers = { trusted: b?.latest ?? 0n, virtual: b?.finalized ?? 0n, verified: b?.finalized ?? 0n }
    for (const e of this.#o.journal.all()) {
      if (e.kind !== 'claim' || STATE_RANK[e.state] < 1) continue
      for (const c of e.claims ?? []) {
        if (c.channelId !== key) continue
        const v = BigInt(c.target)
        out.trusted = max(out.trusted, v)
        if (STATE_RANK[e.state] >= 2) out.virtual = max(out.virtual, v)
        if (STATE_RANK[e.state] >= 3) out.verified = max(out.verified, v)
      }
    }
    return out
  }

  /** Journal entries touching a channel (claims by receipt, others by hint). */
  entriesFor(channelId: string): JournalEntry[] {
    const key = channelId.toLowerCase()
    return this.#o.journal.all().filter(e => e.claims?.some(c => c.channelId === key) || e.channelHints?.some(h => h.toLowerCase() === key))
  }
}
