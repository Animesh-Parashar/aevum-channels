// SPDX-License-Identifier: Apache-2.0
/** Registry of every on-chain tx the demo produced, enriched with receipt gas and finality tier. */
import type { Hex, PublicClient, TransactionReceipt } from 'viem'
import type { TxTierLookup } from './tiers.ts'

export type TxKind = 'deposit' | 'claim' | 'settle' | 'refund' | 'initiateWithdraw' | 'finalizeWithdraw' | 'deploy' | 'fund' | 'attack'

export interface OnchainTx {
  hash: Hex
  kind: TxKind
  label?: string
  gasUsed: string
  status?: 'success' | 'reverted'
  tier: string
  block: number
  explorerUrl: string
  /** Unix seconds when the server first saw the tx. */
  at: number
  /** Set up before the demo started (deploy / funding at boot). */
  prestaged?: boolean
}

/** Maps a facilitator `writeContract` function name to a tx kind. */
export function kindOf(functionName: string): TxKind | undefined {
  switch (functionName) {
    case 'deposit': return 'deposit'
    case 'claim':
    case 'claimWithSignature': return 'claim'
    case 'settle': return 'settle'
    case 'multicall':
    case 'refundWithSignature': return 'refund'
    case 'initiateWithdraw': return 'initiateWithdraw'
    case 'finalizeWithdraw': return 'finalizeWithdraw'
    default: return undefined
  }
}

const FINAL = new Set(['verified', 'dropped', 'reorged', 'rolled_back'])

export class TxRegistry {
  readonly #txs = new Map<string, OnchainTx>()
  readonly #listeners = new Set<(t: OnchainTx) => void>()
  readonly #client: PublicClient
  readonly #tiers: TxTierLookup
  readonly #explorer: string
  readonly #onReceipt?: (t: OnchainTx, r: TransactionReceipt) => void
  #refreshing: Promise<void> | undefined

  constructor(o: { client: PublicClient; tiers: TxTierLookup; explorer: string; onReceipt?: (t: OnchainTx, r: TransactionReceipt) => void }) {
    this.#onReceipt = o.onReceipt
    this.#client = o.client
    this.#tiers = o.tiers
    this.#explorer = o.explorer
  }

  add(hash: string, kind: TxKind, label?: string, prestaged?: boolean): void {
    if (!hash || this.#txs.has(hash.toLowerCase())) return
    const t: OnchainTx = {
      hash: hash as Hex, kind, label, gasUsed: '0', tier: 'pending', block: 0, explorerUrl: this.#explorer ? `${this.#explorer}/tx/${hash}` : '',
      at: Math.floor(Date.now() / 1000), ...(prestaged ? { prestaged: true } : {}),
    }
    this.#txs.set(hash.toLowerCase(), t)
    this.#emit(t)
  }

  /** Overrides the tier (e.g. `rolled_back` when the policy detects a rollback the tracker cannot see). */
  setTier(hash: string, tier: string): void {
    const t = this.#txs.get(hash.toLowerCase())
    if (!t || t.tier === tier) return
    t.tier = tier
    if (tier === 'rolled_back') t.status = undefined
    this.#emit(t)
  }

  list(): OnchainTx[] {
    return [...this.#txs.values()]
  }

  subscribe(fn: (t: OnchainTx) => void): () => void {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }

  #emit(t: OnchainTx) {
    for (const l of this.#listeners) try { l({ ...t }) } catch { /* ignore */ }
  }

  /** Fills receipts and re-reads tiers for txs not yet final; emits a change per updated tx. */
  refresh(): Promise<void> {
    this.#refreshing ??= (async () => {
      for (const t of this.#txs.values()) {
        if (FINAL.has(t.tier)) continue
        const before = `${t.tier}/${t.gasUsed}/${t.block}`
        if (!t.status) {
          const r = await this.#client.getTransactionReceipt({ hash: t.hash }).catch(() => null)
          if (r) {
            Object.assign(t, { gasUsed: r.gasUsed.toString(), status: r.status, block: Number(r.blockNumber) })
            try { this.#onReceipt?.(t, r) } catch { /* ignore */ }
          }
        }
        const s = await this.#tiers.getTxTier(t.hash).catch(() => ({ tier: 'unknown' }))
        t.tier = s.tier
        if (s.tier === 'reorged' || s.tier === 'dropped') t.status = undefined
        if (`${t.tier}/${t.gasUsed}/${t.block}` !== before) this.#emit(t)
      }
    })().finally(() => (this.#refreshing = undefined))
    return this.#refreshing
  }
}
