// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Hex } from 'viem'
import { describe, expect, it } from 'vitest'
import { DecisionLog } from '../src/decisionLog.ts'
import { TxJournal } from '../src/journal.ts'
import { TierReconciler } from '../src/reconciler.ts'
import type { Decision } from '../src/types.ts'
import { FileWatcherStateStore, MemoryWatcherStateStore, WithdrawWatcher, type WatcherStateStore } from '../src/watcher.ts'
import { CH, CH2, FakeChain, FakeHost, FakeStorage, FakeTiers, RECEIVER, TOKEN, row } from './fakes.ts'

const FINALIZE_AFTER = 1_700_007_200

function setup(store: WatcherStateStore = new MemoryWatcherStateStore(), extra: Partial<ConstructorParameters<typeof WithdrawWatcher>[0]> = {}) {
  const storage = new FakeStorage([row(CH, { chargedCumulativeAmount: '300', signedMaxClaimable: '500' })])
  const chain = new FakeChain()
  chain.ch(CH).balance = 1000n
  const tiers = new FakeTiers()
  const host = new FakeHost(storage, chain, tiers)
  const log = new DecisionLog()
  const rec = new TierReconciler({ host, chain, tiers, journal: new TxJournal(), log, receiver: RECEIVER, token: TOKEN })
  const w = new WithdrawWatcher({ host, chain, reconciler: rec, log, store, startBlock: 1n, ...extra })
  return { storage, chain, host, log, rec, w }
}

const initiated = (channelId: Hex, blockNumber: bigint) =>
  ({ kind: 'withdrawInitiated', channelId, amount: 1000n, finalizeAfter: FINALIZE_AFTER, blockNumber, txHash: ('0x' + blockNumber.toString(16).padStart(64, '0')) as Hex }) as const

describe('WithdrawWatcher', () => {
  it('pages ≤1000 blocks, persists the cursor, marks the row and claims immediately', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'sp-w-')), 'watch.json')
    const { chain, storage, host, w, log, rec } = setup(new FileWatcherStateStore(path))
    chain.head = 3500n
    chain.withdrawLogs.push(initiated(CH, 1500n), initiated(CH2, 2600n))
    chain.pending.set(CH, { amount: 1000n, initiatedAt: FINALIZE_AFTER - 7200 })
    await w.poll()
    expect(chain.logCalls).toEqual([[1n, 1000n], [1001n, 2000n], [2001n, 3000n], [3001n, 3500n]])
    expect(w.cursor).toBe(3500n)
    expect((await storage.get(CH))!.withdrawRequestedAt).toBe(FINALIZE_AFTER - 7200)
    expect(host.claims).toEqual([[CH]])
    expect(chain.ch(CH).totalClaimed).toBe(300n)
    expect(log.recent().map(d => d.type)).toEqual(expect.arrayContaining(['withdraw.detected', 'claim.triggered', 'withdraw.ignored']))

    // restart: a fresh watcher resumes from the persisted cursor and keeps tracked withdrawals
    chain.head = 3600n
    chain.logCalls = []
    const again = new WithdrawWatcher({ host, chain, reconciler: rec, log, store: new FileWatcherStateStore(path), startBlock: 1n })
    expect(again.withdrawals().map(x => x.channelId)).toEqual([CH])
    await again.poll()
    expect(chain.logCalls[0]).toEqual([3501n, 3600n])
  })

  it('bounds pages per poll and resumes on the next poll', async () => {
    const { chain, w } = setup(new MemoryWatcherStateStore(), { maxPagesPerPoll: 2 })
    chain.head = 3500n
    await w.poll()
    expect(w.cursor).toBe(2000n)
    await w.poll()
    expect(w.cursor).toBe(3500n)
    expect(chain.logCalls.every(([a, b]) => b - a + 1n <= 1000n)).toBe(true)
  })

  it('deadline guard: alerts and pauses deposits when the claim has not reached TRUSTED; resumes when fixed', async () => {
    let now = FINALIZE_AFTER - 3600
    const alerts: Decision[] = []
    const { chain, host, w, log } = setup(new MemoryWatcherStateStore(), { nowSecs: () => now, onAlert: d => alerts.push(d) })
    host.claim = async () => { throw new Error('facilitator unreachable') } // claim path broken
    chain.head = 10n
    chain.withdrawLogs.push(initiated(CH, 5n))
    chain.pending.set(CH, { amount: 1000n, initiatedAt: FINALIZE_AFTER - 7200 })
    await w.poll()
    expect(log.recent().some(d => d.type === 'claim.error')).toBe(true)
    expect(w.depositsPaused).toBe(false) // outside the 30-min margin
    now = FINALIZE_AFTER - 1000
    await w.poll()
    expect(w.depositsPaused).toBe(true)
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ type: 'deadline.alert', level: 'alert', channelId: CH })
    await w.poll()
    expect(alerts).toHaveLength(1) // no duplicate alert
    chain.ch(CH).totalClaimed = 300n // claim finally lands at trusted
    await w.checkDeadlines()
    expect(w.depositsPaused).toBe(false)
    expect(log.recent().at(-1)!.type).toBe('deposits.resumed')
  })

  it('WithdrawFinalized or a cleared pending slot stops tracking', async () => {
    const { chain, w } = setup(new MemoryWatcherStateStore(), { nowSecs: () => FINALIZE_AFTER })
    chain.head = 10n
    chain.withdrawLogs.push(initiated(CH, 5n))
    chain.pending.set(CH, { amount: 1000n, initiatedAt: 1 })
    await w.poll()
    expect(w.withdrawals()).toHaveLength(1)
    chain.head = 20n
    chain.withdrawLogs.push({ kind: 'withdrawFinalized', channelId: CH, amount: 700n, blockNumber: 15n, txHash: '0x01' })
    await w.poll()
    expect(w.withdrawals()).toHaveLength(0)
  })
})
