// SPDX-License-Identifier: Apache-2.0
// Fakes that model the upstream server's behaviour and the contract state closely enough to
// reproduce notes §3.2 deterministically.
import type { Hex } from 'viem'
import type { ChainReader, ChannelRow, ChannelStorageLike, PolicyHost, ReceiptInfo, SettlementEvent, Tier, TierSource } from '../src/types.ts'

export const CH = ('0x' + 'aa'.repeat(32)) as Hex
export const CH2 = ('0x' + 'bb'.repeat(32)) as Hex
export const RECEIVER = ('0x' + '11'.repeat(20)) as Hex
export const TOKEN = ('0x' + '22'.repeat(20)) as Hex

export function row(channelId: string, o: Partial<ChannelRow> = {}): ChannelRow {
  return {
    channelId,
    channelConfig: { payer: '0x' + '33'.repeat(20), receiver: RECEIVER, token: TOKEN, withdrawDelay: 7200 },
    chargedCumulativeAmount: '0',
    signedMaxClaimable: '0',
    balance: '1000',
    totalClaimed: '0',
    withdrawRequestedAt: 0,
    ...o,
  }
}

export class FakeStorage implements ChannelStorageLike {
  rows = new Map<string, ChannelRow>()
  constructor(rows: ChannelRow[] = []) {
    for (const r of rows) this.rows.set(r.channelId, r)
  }
  async get(id: string) { return this.rows.get(id) && { ...this.rows.get(id)! } }
  async list() { return [...this.rows.values()].map(r => ({ ...r })) }
  async updateChannel(id: string, cb: (c: ChannelRow | undefined) => ChannelRow | undefined) {
    const next = cb(this.rows.get(id) && { ...this.rows.get(id)! })
    if (next) this.rows.set(id, next)
    else this.rows.delete(id)
    return { channel: next, status: 'updated' }
  }
}

const h = (n: number) => ('0x' + n.toString(16).padStart(64, '0')) as Hex

/** Contract + chain model with snapshot-style rollback of individual txs. */
export class FakeChain implements ChainReader {
  head = 100n
  channels = new Map<string, { balance: bigint; totalClaimed: bigint }>()
  finalizedClaimed = new Map<string, bigint>()
  pending = new Map<string, { amount: bigint; initiatedAt: number }>()
  receiver = { totalClaimed: 0n, totalSettled: 0n }
  receipts = new Map<string, ReceiptInfo>()
  blockHashes = new Map<bigint, Hex>()
  withdrawLogs: (SettlementEvent & { blockNumber: bigint })[] = []
  logCalls: [bigint, bigint][] = []
  #undo = new Map<string, () => void>()
  #seq = 1

  ch(id: string) {
    const k = id.toLowerCase()
    if (!this.channels.has(k)) this.channels.set(k, { balance: 0n, totalClaimed: 0n })
    return this.channels.get(k)!
  }

  /** Mines a tx in a new block; `apply` mutates state and returns an undo + events. */
  mine(hash: Hex, apply: () => { undo: () => void; events: SettlementEvent[] }, status: 'success' | 'reverted' = 'success') {
    this.head += 1n
    const blockHash = h(0xb10c0000 + this.#seq++)
    this.blockHashes.set(this.head, blockHash)
    const { undo, events } = status === 'success' ? apply() : { undo: () => {}, events: [] }
    this.receipts.set(hash.toLowerCase(), { status, blockNumber: this.head, blockHash, events })
    this.#undo.set(hash.toLowerCase(), undo)
  }

  /** Trusted-state rollback of one tx: receipt disappears, state reverts, block hash changes. */
  rollback(hash: string) {
    const r = this.receipts.get(hash.toLowerCase())!
    this.#undo.get(hash.toLowerCase())!()
    this.receipts.delete(hash.toLowerCase())
    this.blockHashes.set(r.blockNumber, h(0xdead0000 + this.#seq++))
  }

  async getBlockNumber() { return this.head }
  async getBlockHash(n: bigint) { return n <= this.head ? this.blockHashes.get(n) ?? h(Number(n)) : null }
  async getReceipt(hash: Hex) { return this.receipts.get(hash.toLowerCase()) ?? null }
  async readChannel(id: Hex, tag?: 'latest' | 'finalized') {
    const c = this.ch(id)
    return tag === 'finalized' ? { balance: c.balance, totalClaimed: this.finalizedClaimed.get(id.toLowerCase()) ?? 0n } : { ...c }
  }
  async readPendingWithdrawal(id: Hex) { return this.pending.get(id.toLowerCase()) ?? { amount: 0n, initiatedAt: 0 } }
  async readReceiver() { return { ...this.receiver } }
  async getWithdrawLogs(from: bigint, to: bigint) {
    this.logCalls.push([from, to])
    if (to - from + 1n > 1000n) throw new Error('eth_getLogs range > 1000')
    return this.withdrawLogs.filter(l => l.blockNumber >= from && l.blockNumber <= to)
  }
}

export class FakeTiers implements TierSource {
  tiers = new Map<string, Tier>()
  set(hash: string, t: Tier) { this.tiers.set(hash.toLowerCase(), t) }
  async getTxTier(hash: Hex) { return { tier: this.tiers.get(hash.toLowerCase()) ?? ('unknown' as Tier) } }
}

/**
 * Upstream-like host: `claim` selects rows with charged > totalClaimed (claims.ts:37), submits,
 * and then MAX-MERGES the claimed total into the row (claims.ts:79-90) — never lowering it.
 */
export class FakeHost implements PolicyHost {
  claims: (string[] | undefined)[] = []
  settles = 0
  #n = 0
  storage: FakeStorage
  chain: FakeChain
  tiers?: FakeTiers
  constructor(storage: FakeStorage, chain: FakeChain, tiers?: FakeTiers) {
    this.storage = storage
    this.chain = chain
    this.tiers = tiers
  }

  async claim(ids?: string[]) {
    this.claims.push(ids)
    const rows = (await this.storage.list()).filter(r => !ids || ids.includes(r.channelId))
    const todo = rows.filter(r => BigInt(r.chargedCumulativeAmount) > BigInt(r.totalClaimed) && BigInt(r.balance) > BigInt(r.totalClaimed))
    if (!todo.length) return []
    const hash = h(0xc1a10000 + ++this.#n)
    const targets = todo.map(r => ({ id: r.channelId, target: BigInt(r.chargedCumulativeAmount) < BigInt(r.balance) ? BigInt(r.chargedCumulativeAmount) : BigInt(r.balance) }))
    this.chain.mine(hash, () => {
      const prev = targets.map(t => [t.id, this.chain.ch(t.id).totalClaimed] as const)
      const prevRcv = this.chain.receiver.totalClaimed
      const events: SettlementEvent[] = []
      for (const t of targets) {
        const c = this.chain.ch(t.id)
        if (t.target > c.totalClaimed) {
          this.chain.receiver.totalClaimed += t.target - c.totalClaimed
          c.totalClaimed = t.target
          events.push({ kind: 'claimed', channelId: t.id as Hex, newTotalClaimed: t.target })
        }
      }
      return { events, undo: () => { for (const [id, v] of prev) this.chain.ch(id).totalClaimed = v; this.chain.receiver.totalClaimed = prevRcv } }
    })
    this.tiers?.set(hash, 'trusted')
    for (const t of targets) {
      await this.storage.updateChannel(t.id, c => c && BigInt(c.totalClaimed) < t.target ? { ...c, totalClaimed: t.target.toString() } : c)
    }
    return [{ vouchers: todo.length, transaction: hash }]
  }

  async settle() {
    this.settles++
    const amt = this.chain.receiver.totalClaimed - this.chain.receiver.totalSettled
    if (amt <= 0n) return { transaction: '' }
    const hash = h(0x5e770000 + this.settles)
    this.chain.mine(hash, () => {
      const prev = this.chain.receiver.totalSettled
      this.chain.receiver.totalSettled += amt
      return { events: [{ kind: 'settled', receiver: RECEIVER, token: TOKEN, amount: amt }], undo: () => (this.chain.receiver.totalSettled = prev) }
    })
    this.tiers?.set(hash, 'trusted')
    return { transaction: hash }
  }
}

/** Payer's `finalizeWithdraw` payout: min(pending, balance − totalClaimed) (contract L370-371). */
export function finalizePayout(chain: FakeChain, id: string, pendingAmount: bigint) {
  const c = chain.ch(id)
  const avail = c.balance - c.totalClaimed
  return pendingAmount < avail ? pendingAmount : avail
}
