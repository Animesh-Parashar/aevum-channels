// SPDX-License-Identifier: Apache-2.0
import { createPublicClient, custom, type Hash } from 'viem'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFinalityTracker, type Transition } from '../src/index.ts'

const h = (n: number | string) => `0x${String(n).padStart(64, '0')}` as Hash
const hex = (n: number | bigint) => `0x${n.toString(16)}`
const TX = h('aa')

/** Minimal fake CDK chain: 10 blocks per batch. */
function fakeChain() {
  const st = {
    latest: 100,
    virtualBatch: 5,
    verifiedBatch: 2,
    trustedBatch: 10,
    hashes: new Map<number, Hash>(),
    receipts: new Map<string, { blockNumber: number; blockHash: Hash; status: string }>(),
    pool: new Set<string>(),
    unsupported: new Set<string>(),
    failing: new Set<string>(), // methods that throw a transport-ish error
    calls: [] as string[],
  }
  for (let i = 0; i <= 100; i++) st.hashes.set(i, h(1000 + i))
  const blockByTag = (tag: string) => {
    const n =
      tag === 'latest' ? st.latest
      : tag === 'finalized' || tag === 'safe' ? st.verifiedBatch * 10 + 9
      : Number(BigInt(tag))
    const hash = st.hashes.get(n)
    return hash ? { number: hex(n), hash, timestamp: hex(1_000_000 + n) } : null
  }
  const handler = async ({ method, params }: { method: string; params?: any[] }) => {
    st.calls.push(method)
    if (st.unsupported.has(method) || (method.startsWith('zkevm_') && st.unsupported.has('zkevm_*'))) {
      throw Object.assign(new Error(`the method ${method} does not exist/is not available`), { code: -32601 })
    }
    if (st.failing.has(method)) throw new Error('fetch failed: ECONNRESET')
    const p = params ?? []
    switch (method) {
      case 'eth_blockNumber': return hex(st.latest)
      case 'eth_getBlockByNumber': return blockByTag(p[0])
      case 'eth_getTransactionReceipt': {
        const r = st.receipts.get(p[0])
        return r ? { blockNumber: hex(r.blockNumber), blockHash: r.blockHash, status: r.status, transactionHash: p[0] } : null
      }
      case 'eth_getTransactionByHash': return st.pool.has(p[0]) ? { hash: p[0], blockNumber: null } : null
      case 'zkevm_batchNumber': return hex(st.trustedBatch)
      case 'zkevm_virtualBatchNumber': return hex(st.virtualBatch)
      case 'zkevm_verifiedBatchNumber': return hex(st.verifiedBatch)
      case 'zkevm_batchNumberByBlockNumber': return hex(Math.floor(Number(BigInt(p[0])) / 10))
      case 'zkevm_getBatchByNumber': {
        const b = Number(BigInt(p[0]))
        return {
          number: p[0],
          timestamp: hex(1_000_000 + b * 10 + 9),
          sendSequencesTxHash: b <= st.virtualBatch ? h(`5e${b}`) : null,
          verifyBatchTxHash: b <= st.verifiedBatch ? h(`fe${b}`) : null,
        }
      }
      default:
        throw Object.assign(new Error('Method not found'), { code: -32601 })
    }
  }
  const client = createPublicClient({ transport: custom({ request: handler }, { retryCount: 0 }) })
  const mine = (tx: Hash, n: number) => {
    st.pool.delete(tx)
    st.receipts.set(tx, { blockNumber: n, blockHash: st.hashes.get(n)!, status: '0x1' })
  }
  return { st, client, mine }
}

afterEach(() => vi.useRealTimers())

describe('tier mapping (cdk)', () => {
  it('maps block batches against virtual/verified batch numbers', async () => {
    const { client } = fakeChain()
    const t = createFinalityTracker({ client })
    expect(await t.getMode()).toBe('cdk')
    const v = await t.getBlockTier(25n) // batch 2 <= verified 2
    expect(v).toMatchObject({ tier: 'verified', batchNumber: 2n, sendSequencesTxHash: h('5e2'), verifyBatchTxHash: h('fe2') })
    const virt = await t.getBlockTier(55n) // batch 5 <= virtual 5
    expect(virt).toMatchObject({ tier: 'virtual', batchNumber: 5n, sendSequencesTxHash: h('5e5') })
    expect(virt.verifyBatchTxHash).toBeUndefined()
    expect(await t.getBlockTier(60n)).toMatchObject({ tier: 'trusted', batchNumber: 6n })
    expect((await t.getBlockTier(500n)).tier).toBe('unknown') // not produced yet
  })

  it('reports tx tiers: unknown, pending, included, reverted', async () => {
    const { st, client, mine } = fakeChain()
    const t = createFinalityTracker({ client })
    expect((await t.getTxTier(TX)).tier).toBe('unknown')
    st.pool.add(TX)
    expect((await t.getTxTier(TX)).tier).toBe('pending')
    mine(TX, 95)
    expect(await t.getTxTier(TX)).toMatchObject({ tier: 'trusted', blockNumber: 95n, batchNumber: 9n, receiptStatus: 'success' })
    st.receipts.get(TX)!.status = '0x0'
    expect((await t.getTxTier(TX)).receiptStatus).toBe('reverted')
  })

  it('getChainTiers returns heads and lag estimates', async () => {
    const { client } = fakeChain()
    const c = await createFinalityTracker({ client }).getChainTiers()
    expect(c).toMatchObject({ mode: 'cdk', latestBlock: 100n, trustedBatch: 10n, virtualBatch: 5n, verifiedBatch: 2n, finalizedBlock: 29n })
    expect(c.lagSeconds).toEqual({ virtual: 100 - 59, verified: 100 - 29 })
  })
})

describe('monotonic tracking', () => {
  it('emits pending -> trusted -> virtual -> verified and never regresses', async () => {
    const { st, client, mine } = fakeChain()
    const t = createFinalityTracker({ client })
    t.track(TX)
    st.pool.add(TX)
    const tiers = async () => (await t.poll()).map((x) => `${x.from}->${x.to}`)
    expect(await tiers()).toEqual(['unknown->pending'])
    mine(TX, 75)
    expect(await tiers()).toEqual(['pending->trusted'])
    expect(await tiers()).toEqual([]) // no change, no event
    st.virtualBatch = 7
    expect(await tiers()).toEqual(['trusted->virtual'])
    st.virtualBatch = 6 // lagging / load-balanced node reports an older head
    expect(await tiers()).toEqual([])
    expect(t.status(TX)?.tier).toBe('virtual')
    st.verifiedBatch = 8
    const last = await t.poll()
    expect(last.map((x) => x.to)).toEqual(['verified'])
    expect(last[0]!.status.verifyBatchTxHash).toBe(h('fe7'))
  })

  it('skipping tiers is a single transition', async () => {
    const { client, mine } = fakeChain()
    const t = createFinalityTracker({ client })
    mine(TX, 15)
    t.track(TX)
    expect((await t.poll()).map((x) => x.to)).toEqual(['verified'])
  })

  it('reports dropped after dropAfter misses and recovers if it reappears', async () => {
    const { st, client, mine } = fakeChain()
    const t = createFinalityTracker({ client, dropAfter: 2 })
    st.pool.add(TX)
    t.track(TX)
    await t.poll()
    st.pool.delete(TX)
    expect(await t.poll()).toEqual([])
    expect((await t.poll()).map((x) => x.to)).toEqual(['dropped'])
    mine(TX, 99)
    expect((await t.poll()).map((x) => `${x.from}->${x.to}`)).toEqual(['dropped->trusted'])
  })
})

describe('reorg detection', () => {
  it('receipt disappears -> reorged', async () => {
    const { st, client, mine } = fakeChain()
    const t = createFinalityTracker({ client })
    mine(TX, 95)
    t.track(TX)
    await t.poll()
    st.receipts.delete(TX)
    st.pool.add(TX) // back in the mempool
    const tr = await t.poll()
    expect(tr.map((x) => x.to)).toEqual(['reorged'])
    expect(tr[0]!.status).toMatchObject({ blockNumber: 95n, blockHash: h(1095) })
    mine(TX, 97)
    expect((await t.poll()).map((x) => `${x.from}->${x.to}`)).toEqual(['reorged->trusted'])
  })

  it('canonical block hash at the receipt height changes -> reorged', async () => {
    const { st, client, mine } = fakeChain()
    const t = createFinalityTracker({ client })
    mine(TX, 95)
    t.track(TX)
    await t.poll()
    st.hashes.set(95, h('bad95')) // node still serves the stale receipt, but the block was replaced
    const tr = await t.poll()
    expect(tr.map((x) => x.to)).toEqual(['reorged'])
    expect(tr[0]!.status.canonicalHash).toBe(h('bad95'))
    // stateless view is fail-closed too
    expect((await t.getTxTier(TX)).tier).toBe('reorged')
  })

  it('re-included in a different block -> reorged then trusted in one poll', async () => {
    const { st, client } = fakeChain()
    const t = createFinalityTracker({ client })
    st.receipts.set(TX, { blockNumber: 95, blockHash: h(1095), status: '0x1' })
    t.track(TX)
    await t.poll()
    st.hashes.set(95, h('new95'))
    st.receipts.set(TX, { blockNumber: 96, blockHash: h(1096), status: '0x1' })
    expect((await t.poll()).map((x) => `${x.from}->${x.to}`)).toEqual(['trusted->reorged', 'reorged->trusted'])
    expect(t.status(TX)?.blockNumber).toBe(96n)
  })

  it('missing block at a known height (node lag) is not a reorg and not a regression', async () => {
    const { st, client, mine } = fakeChain()
    const t = createFinalityTracker({ client })
    mine(TX, 95)
    t.track(TX)
    await t.poll()
    st.hashes.delete(95)
    expect(await t.poll()).toEqual([])
    expect(t.status(TX)?.tier).toBe('trusted')
  })
})

describe('rpc errors', () => {
  it('getTxTier fails closed to unknown with an error message', async () => {
    const { st, client, mine } = fakeChain()
    mine(TX, 15)
    st.failing.add('eth_getTransactionReceipt')
    const s = await createFinalityTracker({ client }).getTxTier(TX)
    expect(s.tier).toBe('unknown')
    expect(s.error).toMatch(/ECONNRESET|fetch failed|HTTP|failed/i)
  })

  it('transient errors do not downgrade the detected mode', async () => {
    const { st, client } = fakeChain()
    st.failing.add('zkevm_verifiedBatchNumber')
    const t = createFinalityTracker({ client })
    expect((await t.getTxTier(TX)).tier).toBe('unknown')
    st.failing.clear()
    expect(await t.getMode()).toBe('cdk')
  })

  it('poll keeps state on per-tx errors and rejects when the snapshot fails', async () => {
    const { st, client, mine } = fakeChain()
    const onError = vi.fn()
    const t = createFinalityTracker({ client, onError })
    mine(TX, 95)
    t.track(TX)
    await t.poll()
    st.failing.add('eth_getTransactionReceipt')
    expect(await t.poll()).toEqual([])
    expect(onError).toHaveBeenCalledTimes(1)
    expect(t.status(TX)?.tier).toBe('trusted')
    st.failing.add('eth_blockNumber')
    await expect(t.poll()).rejects.toThrow()
  })

  it('watch polls in the background and backs off exponentially on errors', async () => {
    vi.useFakeTimers()
    const { st, client, mine } = fakeChain()
    const onError = vi.fn()
    const t = createFinalityTracker({ client, pollMs: 1000, maxBackoffMs: 8000, onError })
    const seen: Transition[] = []
    st.failing.add('eth_blockNumber')
    const stop = t.watch(TX, (x) => seen.push(x))
    await vi.advanceTimersByTimeAsync(0) // fail #1 -> next in 2s
    await vi.advanceTimersByTimeAsync(2000) // fail #2 -> next in 4s
    expect(onError).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(3999)
    expect(onError).toHaveBeenCalledTimes(2)
    st.failing.clear()
    mine(TX, 95)
    await vi.advanceTimersByTimeAsync(1)
    expect(seen.map((x) => x.to)).toEqual(['trusted'])
    st.virtualBatch = 9
    await vi.advanceTimersByTimeAsync(1000) // back to normal cadence
    expect(seen.map((x) => x.to)).toEqual(['trusted', 'virtual'])
    stop()
    const n = st.calls.length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(st.calls.length).toBe(n)
    t.close()
  })
})

describe('fallback modes', () => {
  it('uses safe/finalized tags when zkevm_* is unavailable', async () => {
    const { st, client, mine } = fakeChain()
    st.unsupported.add('zkevm_*')
    const t = createFinalityTracker({ client })
    expect(await t.getMode()).toBe('tags')
    mine(TX, 20)
    expect(await t.getTxTier(TX)).toMatchObject({ mode: 'tags', tier: 'verified', batchNumber: undefined })
    expect((await t.getBlockTier(50n)).tier).toBe('trusted')
    const c = await t.getChainTiers()
    expect(c).toMatchObject({ mode: 'tags', finalizedBlock: 29n, safeBlock: 29n })
    expect(c.lagSeconds.verified).toBe(71)
  })

  it('uses confirmation depth when tags are unsupported too', async () => {
    const { st, client } = fakeChain()
    st.unsupported.add('zkevm_*')
    // make 'finalized' tag unknown to the node
    st.unsupported.add('eth_getBlockByNumber')
    const t = createFinalityTracker({ client, depth: { safe: 5, final: 20 } })
    expect(await t.getMode()).toBe('depth')
    st.unsupported.delete('eth_getBlockByNumber')
    expect((await t.getBlockTier(81n)).tier).toBe('verified') // 20 confirmations
    expect((await t.getBlockTier(82n)).tier).toBe('virtual')
    expect((await t.getBlockTier(96n)).tier).toBe('virtual') // 5 confirmations
    expect((await t.getBlockTier(97n)).tier).toBe('trusted')
  })

  it('a transport failure on the finalized tag does not downgrade tags -> depth', async () => {
    const { st, client } = fakeChain()
    st.unsupported.add('zkevm_*')
    st.failing.add('eth_getBlockByNumber')
    const t = createFinalityTracker({ client })
    await expect(t.getMode()).rejects.toThrow()
    st.failing.clear()
    expect(await t.getMode()).toBe('tags')
  })

  it('honours a forced mode', async () => {
    const { client } = fakeChain()
    const t = createFinalityTracker({ client, mode: 'tags' })
    expect(await t.getMode()).toBe('tags')
    expect((await t.getBlockTier(25n)).tier).toBe('verified')
  })
})
