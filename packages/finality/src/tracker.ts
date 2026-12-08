// SPDX-License-Identifier: Apache-2.0
import type { Hash } from 'viem'
import type {
  BlockStatus,
  ChainTiers,
  FinalityTrackerOptions,
  Mode,
  Tier,
  Transition,
  TxStatus,
} from './types.ts'

/** Ordering used for monotonicity. `dropped`/`reorged` are outside the ladder. */
export const TIER_RANK: Record<Tier, number> = {
  unknown: 0,
  dropped: 0,
  reorged: 0,
  pending: 1,
  trusted: 2,
  virtual: 3,
  verified: 4,
}

export const isIncluded = (s: { tier: Tier }): boolean => TIER_RANK[s.tier] >= 2

const ZERO_HASH = `0x${'0'.repeat(64)}`
const toHex = (n: bigint): string => `0x${n.toString(16)}`
const sameHash = (a?: string, b?: string) => !!a && !!b && a.toLowerCase() === b.toLowerCase()
function errMsg(e: unknown): string {
  if (!(e instanceof Error)) return String(e)
  const { shortMessage, details } = e as { shortMessage?: string; details?: string }
  return details && shortMessage ? `${shortMessage} (${details})` : shortMessage ?? e.message
}
const nonZero = (h: unknown): Hash | undefined =>
  typeof h === 'string' && h.length === 66 && h !== ZERO_HASH ? (h as Hash) : undefined

/** True if an error means "this RPC method / tag is not supported" rather than a transient failure. */
export function isUnsupportedError(e: unknown): boolean {
  for (let cur: any = e, i = 0; cur && i < 8; cur = cur.cause, i++) {
    if (cur.code === -32601 || cur.code === -32004) return true
    const m = `${cur.message ?? ''} ${cur.details ?? ''}`
    if (/method .*(not found|not supported|not available|does not exist)|does not exist\/is not available|unsupported method/i.test(m)) return true
  }
  return false
}

/** A JSON-RPC level error (the node answered with an error object), as opposed to a transport failure. */
function isRpcLevelError(e: unknown): boolean {
  for (let cur: any = e, i = 0; cur && i < 8; cur = cur.cause, i++) {
    // viem uses -1 for UnknownRpcError (wrapped transport failures): not a node answer
    if (typeof cur.code === 'number' && cur.code < 0 && cur.code !== -1) return true
  }
  return false
}

interface Snapshot {
  mode: Mode
  latest: bigint
  virtualBatch?: bigint
  verifiedBatch?: bigint
  safe?: bigint
  finalized?: bigint
}

interface Entry {
  status: TxStatus
  misses: number
  listeners: Set<(t: Transition) => void>
}

export type FinalityTracker = ReturnType<typeof createFinalityTracker>

export function createFinalityTracker(opts: FinalityTrackerOptions) {
  const pollMs = opts.pollMs ?? 5000
  const maxBackoffMs = opts.maxBackoffMs ?? 60_000
  const dropAfter = opts.dropAfter ?? 3
  const depth = opts.depth ?? { safe: 10, final: 64 }
  const includeBatchTxs = opts.includeBatchTxs ?? true
  const request = opts.client.request as unknown as (a: { method: string; params: unknown[] }) => Promise<any>
  const rpc = (method: string, params: unknown[] = []) => request({ method, params })
  const getBlock = (tag: string) => rpc('eth_getBlockByNumber', [tag, false])

  let mode: Mode | undefined = opts.mode && opts.mode !== 'auto' ? opts.mode : undefined
  const verifiedBatchCache = new Map<bigint, Pick<BlockStatus, 'sendSequencesTxHash' | 'verifyBatchTxHash'>>()

  async function detectMode(): Promise<Mode> {
    if (mode) return mode
    try {
      await rpc('zkevm_verifiedBatchNumber')
      return (mode = 'cdk')
    } catch (e) {
      if (!isUnsupportedError(e)) throw e // transient: do not downgrade, retry detection later
    }
    try {
      if ((await getBlock('finalized'))?.number) return (mode = 'tags')
    } catch (e) {
      if (!isRpcLevelError(e)) throw e
    }
    return (mode = 'depth')
  }

  async function snapshot(): Promise<Snapshot> {
    const m = await detectMode()
    if (m === 'cdk') {
      const [latest, virt, ver] = await Promise.all([
        rpc('eth_blockNumber'),
        rpc('zkevm_virtualBatchNumber'),
        rpc('zkevm_verifiedBatchNumber'),
      ])
      return { mode: m, latest: BigInt(latest), virtualBatch: BigInt(virt), verifiedBatch: BigInt(ver) }
    }
    if (m === 'tags') {
      const [latest, safe, fin] = await Promise.all([rpc('eth_blockNumber'), getBlock('safe'), getBlock('finalized')])
      return {
        mode: m,
        latest: BigInt(latest),
        safe: safe?.number != null ? BigInt(safe.number) : undefined,
        finalized: fin?.number != null ? BigInt(fin.number) : undefined,
      }
    }
    return { mode: m, latest: BigInt(await rpc('eth_blockNumber')) }
  }

  function tierFor(s: Snapshot, n: bigint, batch?: bigint): Tier {
    if (s.mode === 'cdk') {
      if (batch === undefined) return 'unknown'
      if (batch <= s.verifiedBatch!) return 'verified'
      if (batch <= s.virtualBatch!) return 'virtual'
      return 'trusted'
    }
    if (s.mode === 'tags') {
      if (s.finalized !== undefined && n <= s.finalized) return 'verified'
      if (s.safe !== undefined && n <= s.safe) return 'virtual'
      return 'trusted'
    }
    const confirmations = s.latest - n + 1n
    if (confirmations >= BigInt(depth.final)) return 'verified'
    if (confirmations >= BigInt(depth.safe)) return 'virtual'
    return 'trusted'
  }

  async function batchTxs(batch: bigint, verified: boolean) {
    const hit = verifiedBatchCache.get(batch)
    if (hit) return hit
    const b = await rpc('zkevm_getBatchByNumber', [toHex(batch), false])
    const v = { sendSequencesTxHash: nonZero(b?.sendSequencesTxHash), verifyBatchTxHash: nonZero(b?.verifyBatchTxHash) }
    if (verified && v.verifyBatchTxHash) {
      if (verifiedBatchCache.size > 512) verifiedBatchCache.clear()
      verifiedBatchCache.set(batch, v) // immutable once verified
    }
    return v
  }

  async function evalBlock(s: Snapshot, n: bigint, expectedHash?: Hash): Promise<BlockStatus> {
    const [blk, batchHex] = await Promise.all([
      getBlock(toHex(n)),
      s.mode === 'cdk' ? rpc('zkevm_batchNumberByBlockNumber', [toHex(n)]) : undefined,
    ])
    const base = { mode: s.mode, blockNumber: n, observedAt: Date.now() }
    // Block not (yet) visible on this node: fail closed, keep the expected hash so the tracker
    // does not mistake node lag for a reorg.
    if (!blk) return { ...base, tier: 'unknown', blockHash: expectedHash }
    if (expectedHash && !sameHash(blk.hash, expectedHash)) {
      return { ...base, tier: 'reorged', blockHash: expectedHash, canonicalHash: blk.hash }
    }
    const batchNumber = batchHex != null ? BigInt(batchHex) : undefined
    const tier = tierFor(s, n, batchNumber)
    const out: BlockStatus = { ...base, tier, blockHash: blk.hash, batchNumber }
    if (includeBatchTxs && batchNumber !== undefined && (tier === 'virtual' || tier === 'verified')) {
      Object.assign(out, await batchTxs(batchNumber, tier === 'verified'))
    }
    return out
  }

  async function evalTx(s: Snapshot, txHash: Hash): Promise<TxStatus> {
    const receipt = await rpc('eth_getTransactionReceipt', [txHash])
    if (!receipt) {
      const tx = await rpc('eth_getTransactionByHash', [txHash])
      return { txHash, mode: s.mode, tier: tx ? 'pending' : 'unknown', observedAt: Date.now() }
    }
    const st = await evalBlock(s, BigInt(receipt.blockNumber), receipt.blockHash)
    return { ...st, txHash, receiptStatus: BigInt(receipt.status ?? 0) === 1n ? 'success' : 'reverted' }
  }

  const failed = (e: unknown) => ({ tier: 'unknown' as const, mode, observedAt: Date.now(), error: errMsg(e) })

  /** One-shot tier of a transaction. Never throws: RPC failures yield `tier: 'unknown'` with `error`. */
  async function getTxTier(txHash: Hash): Promise<TxStatus> {
    try {
      return await evalTx(await snapshot(), txHash)
    } catch (e) {
      return { txHash, ...failed(e) }
    }
  }

  /** One-shot tier of a block. Pass `expectedHash` to detect that the block at this height was replaced. */
  async function getBlockTier(blockNumber: bigint, expectedHash?: Hash): Promise<BlockStatus> {
    try {
      return await evalBlock(await snapshot(), blockNumber, expectedHash)
    } catch (e) {
      return { blockNumber, ...failed(e) }
    }
  }

  /** Current chain-wide tier heads and lag estimates. Throws on RPC failure. */
  async function getChainTiers(): Promise<ChainTiers> {
    const s = await snapshot()
    const cdk = s.mode === 'cdk'
    const opt = <T>(p: Promise<T>) => p.catch(() => null)
    const [latest, fin, safe, trusted, virtB, verB] = await Promise.all([
      opt(getBlock(toHex(s.latest))),
      s.mode === 'depth' ? null : opt(getBlock('finalized')),
      s.mode === 'depth' ? null : opt(getBlock('safe')),
      cdk ? opt(rpc('zkevm_batchNumber')) : null,
      cdk ? opt(rpc('zkevm_getBatchByNumber', [toHex(s.virtualBatch!), false])) : null,
      cdk ? opt(rpc('zkevm_getBatchByNumber', [toHex(s.verifiedBatch!), false])) : null,
    ])
    const lt = latest?.timestamp != null ? Number(BigInt(latest.timestamp)) : undefined
    const lag = (ts: unknown) => (lt !== undefined && ts != null ? lt - Number(BigInt(ts as string)) : undefined)
    const num = (b: any) => (b?.number != null ? BigInt(b.number) : undefined)
    return {
      mode: s.mode,
      latestBlock: s.latest,
      trustedBatch: trusted != null ? BigInt(trusted) : undefined,
      virtualBatch: s.virtualBatch,
      verifiedBatch: s.verifiedBatch,
      safeBlock: s.mode === 'depth' ? s.latest - BigInt(depth.safe) + 1n : num(safe),
      finalizedBlock: s.mode === 'depth' ? s.latest - BigInt(depth.final) + 1n : num(fin),
      lagSeconds: {
        virtual: lag(cdk ? virtB?.timestamp : safe?.timestamp),
        verified: lag((cdk ? verB?.timestamp : undefined) ?? fin?.timestamp),
      },
      observedAt: Date.now(),
    }
  }

  // ---------------------------------------------------------------- stateful tracking

  const tracked = new Map<string, Entry>()

  /**
   * Merge a fresh observation into tracked state. Returns the statuses to emit (in order).
   * Rules: included txs never regress silently; a vanished receipt or changed block hash
   * yields an explicit `reorged` (followed by the new inclusion, if any).
   */
  function reconcile(e: Entry, next: TxStatus): TxStatus[] {
    const prev = e.status
    if (isIncluded(prev)) {
      const moved = next.tier === 'reorged' || !next.blockHash || !sameHash(next.blockHash, prev.blockHash)
      if (moved) {
        e.misses = 0
        const r: TxStatus = { ...prev, tier: 'reorged', observedAt: next.observedAt, canonicalHash: next.canonicalHash }
        return isIncluded(next) ? [r, next] : [r]
      }
      if (TIER_RANK[next.tier] < TIER_RANK[prev.tier]) return [] // lagging node: keep the higher tier
      if (next.tier === prev.tier) {
        e.status = { ...prev, ...next } // refresh fields (e.g. verifyBatchTxHash), no event
        return []
      }
      return [next]
    }
    if (next.tier === 'unknown' || next.tier === 'reorged') {
      if (prev.tier === 'pending' && ++e.misses >= dropAfter) {
        return [{ ...prev, tier: 'dropped', observedAt: next.observedAt }]
      }
      return []
    }
    e.misses = 0
    return next.tier !== prev.tier ? [next] : []
  }

  function key(h: string) {
    return h.toLowerCase()
  }

  /** Start tracking a tx (idempotent). Use `poll()` to advance it. */
  function track(txHash: Hash): TxStatus {
    let e = tracked.get(key(txHash))
    if (!e) {
      e = { status: { txHash, tier: 'unknown', observedAt: 0 }, misses: 0, listeners: new Set() }
      tracked.set(key(txHash), e)
    }
    return e.status
  }

  function untrack(txHash: Hash) {
    tracked.delete(key(txHash))
  }

  /** Last known (monotone) status of a tracked tx. */
  function status(txHash: Hash): TxStatus | undefined {
    return tracked.get(key(txHash))?.status
  }

  let lastPollErrors = 0

  /**
   * Re-evaluate all tracked txs against one chain snapshot and return tier transitions.
   * Rejects if the chain snapshot cannot be read; per-tx RPC failures leave that tx's state unchanged.
   */
  async function poll(): Promise<Transition[]> {
    lastPollErrors = 0
    if (tracked.size === 0) return []
    const s = await snapshot()
    const entries = [...tracked.values()]
    const results = await Promise.allSettled(entries.map((e) => evalTx(s, e.status.txHash)))
    const out: Transition[] = []
    results.forEach((r, i) => {
      const e = entries[i]!
      if (r.status === 'rejected') {
        lastPollErrors++
        opts.onError?.(r.reason)
        return
      }
      for (const st of reconcile(e, r.value)) {
        const t: Transition = { txHash: e.status.txHash, from: e.status.tier, to: st.tier, status: st }
        e.status = st
        out.push(t)
        for (const l of e.listeners) l(t)
      }
    })
    return out
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  let failures = 0
  const hasListeners = () => [...tracked.values()].some((e) => e.listeners.size > 0)

  function schedule(delay: number) {
    if (timer || !hasListeners()) return
    timer = setTimeout(tick, delay)
  }

  async function tick() {
    try {
      await poll()
      failures = lastPollErrors > 0 ? failures + 1 : 0
    } catch (e) {
      failures++
      opts.onError?.(e)
    }
    timer = undefined
    schedule(failures ? Math.min(pollMs * 2 ** failures, maxBackoffMs) : pollMs)
  }

  /** Track `txHash` and call `onChange` on every tier transition. Returns an unsubscribe function. */
  function watch(txHash: Hash, onChange: (t: Transition) => void): () => void {
    track(txHash)
    const e = tracked.get(key(txHash))!
    e.listeners.add(onChange)
    schedule(0)
    return () => {
      e.listeners.delete(onChange)
      if (!hasListeners() && timer) {
        clearTimeout(timer)
        timer = undefined
      }
    }
  }

  /** Stop background polling and forget all tracked txs. */
  function close() {
    if (timer) clearTimeout(timer)
    timer = undefined
    tracked.clear()
  }

  return {
    getMode: detectMode,
    getTxTier,
    getBlockTier,
    getChainTiers,
    track,
    untrack,
    status,
    poll,
    watch,
    close,
  }
}
