// SPDX-License-Identifier: Apache-2.0
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { DecisionLog } from '../src/decisionLog.ts'
import { TxJournal } from '../src/journal.ts'
import { TierReconciler } from '../src/reconciler.ts'
import { CH, CH2, FakeChain, FakeHost, FakeStorage, FakeTiers, RECEIVER, TOKEN, finalizePayout, row } from './fakes.ts'

function setup(opts: { journalPath?: string; rows?: ReturnType<typeof row>[] } = {}) {
  const storage = new FakeStorage(opts.rows ?? [row(CH, { chargedCumulativeAmount: '300', signedMaxClaimable: '500' })])
  const chain = new FakeChain()
  for (const r of storage.rows.values()) chain.ch(r.channelId).balance = BigInt(r.balance)
  const tiers = new FakeTiers()
  const host = new FakeHost(storage, chain, tiers)
  const journal = new TxJournal(opts.journalPath)
  const log = new DecisionLog()
  let t = 1_000_000
  const clock = { now: () => t, advance: (ms: number) => (t += ms) }
  const rec = new TierReconciler({ host, chain, tiers, journal, log, receiver: RECEIVER, token: TOKEN, now: clock.now })
  return { storage, chain, tiers, host, journal, log, rec, clock }
}

const stored = async (s: FakeStorage, id = CH) => (await s.get(id))!.totalClaimed

describe('upstream behaviour being guarded against (no reconciler)', () => {
  it('a rolled-back claim leaves totalClaimed inflated, nothing is re-claimed, and the payer finalizes the escrow', async () => {
    const { storage, chain, host } = setup()
    const [r] = await host.claim()
    expect(chain.ch(CH).totalClaimed).toBe(300n)
    chain.rollback(r.transaction) // trusted-state rollback (cdk-erigon L1 recovery)
    expect(chain.ch(CH).totalClaimed).toBe(0n)
    // upstream max-merge: the row still says 300 claimed, so selection skips it forever
    expect(await stored(storage)).toBe('300')
    expect(await host.claim()).toEqual([])
    // payer's finalizeWithdraw takes min(pending, balance − totalClaimed) = everything
    expect(finalizePayout(chain, CH, 1000n)).toBe(1000n) // the 300 already served is lost
  })
})

describe('TierReconciler', () => {
  it('regression: poll() on an empty journal does not disable later polls', async () => {
    const { host, rec, journal } = setup()
    await rec.poll() // nothing to reconcile yet (the state at server boot)
    await rec.poll()
    const [r] = await host.claim()
    rec.hooks().onClaim(r)
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('TRUSTED')
  })

  it('KEY: claim journaled → TRUSTED → ROLLED_BACK lowers the row to on-chain value and re-claims', async () => {
    const { storage, chain, host, rec, log, journal } = setup()
    const [r] = await host.claim()
    rec.hooks().onClaim(r)
    await rec.poll()
    const e = journal.get(r.transaction)!
    expect(e.state).toBe('TRUSTED')
    expect(e.claims).toEqual([{ channelId: CH, target: '300' }]) // from the receipt's Claimed event
    expect(rec.claimedTiers(CH).trusted).toBe(300n)

    chain.rollback(r.transaction) // finality source still says "trusted": detection is by block hash
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('ROLLED_BACK')
    expect(host.claims.at(-1)).toEqual([CH]) // immediate targeted re-claim
    expect(chain.ch(CH).totalClaimed).toBe(300n) // re-claim landed
    expect(await stored(storage)).toBe('300')
    const types = log.recent().map(d => d.type)
    expect(types).toEqual(expect.arrayContaining(['claim.rolled_back', 'row.lowered', 'claim.triggered']))
    expect(log.recent().find(d => d.type === 'row.lowered')!.message).toContain('300 → 0')
    const reclaim = journal.all().find(x => x.hash !== r.transaction && x.kind === 'claim')!
    expect(reclaim.state).toBe('SENT')
    await rec.poll()
    expect(journal.get(reclaim.hash)!.state).toBe('TRUSTED')
    expect(finalizePayout(chain, CH, 1000n)).toBe(700n) // payer only gets the unclaimed remainder
  })

  it('a tier source saying reorged/pending while the block hash is unchanged is not a rollback', async () => {
    const { host, rec, tiers, journal, storage } = setup()
    const [r] = await host.claim()
    rec.record('claim', r.transaction)
    await rec.poll()
    const claimsBefore = host.claims.length
    for (const tier of ['reorged', 'pending', 'dropped'] as const) {
      tiers.set(r.transaction, tier)
      await rec.poll()
      expect(journal.get(r.transaction)!.state).toBe('TRUSTED') // the block still commits to the tx
    }
    expect(host.claims.length).toBe(claimsBefore) // no re-claim
    expect(await stored(storage)).toBe('300')
  })

  it('an RPC error while checking the block is retried, never treated as a rollback', async () => {
    const { chain, host, rec, journal, log } = setup()
    const [r] = await host.claim()
    rec.record('claim', r.transaction)
    await rec.poll()
    const real = chain.getBlockHash.bind(chain)
    chain.getBlockHash = async () => { throw new Error('upstream request timed out') }
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('TRUSTED')
    expect(log.recent().some(d => d.type === 'reconcile.error')).toBe(true)
    chain.getBlockHash = real
    chain.rollback(r.transaction) // a real rollback is still caught once the RPC answers
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('ROLLED_BACK')
  })

  it('dropped claim (no receipt after dropAfterMs) resyncs hinted channels and re-claims', async () => {
    const { storage, chain, host, rec, journal, clock } = setup()
    await storage.updateChannel(CH, c => ({ ...c!, totalClaimed: '300' })) // upstream advanced the row
    rec.record('claim', '0x' + 'ee'.repeat(32), { channelHints: [CH] })
    await rec.poll()
    expect(journal.all()[0].state).toBe('SENT')
    clock.advance(121_000)
    await rec.poll()
    expect(journal.get('0x' + 'ee'.repeat(32))!.state).toBe('DROPPED')
    expect(host.claims.at(-1)).toEqual([CH])
    expect(chain.ch(CH).totalClaimed).toBe(300n)
  })

  it('dropped claim without channel hints sweeps storage for inflated rows', async () => {
    const { storage, chain, host, rec, tiers } = setup({
      rows: [row(CH, { chargedCumulativeAmount: '300', totalClaimed: '300' }), row(CH2, { chargedCumulativeAmount: '50', totalClaimed: '50' })],
    })
    chain.ch(CH).balance = 1000n
    chain.ch(CH2).balance = 1000n
    chain.ch(CH2).totalClaimed = 50n // CH2 is consistent, CH is inflated
    const hash = '0x' + 'ef'.repeat(32)
    rec.record('claim', hash)
    tiers.set(hash, 'dropped')
    await rec.poll()
    expect(host.claims.at(-1)).toEqual([CH])
    expect(chain.ch(CH).totalClaimed).toBe(300n)
    expect(await stored(storage, CH2)).toBe('50')
  })

  it('reverted receipt → FAILED, no repair', async () => {
    const { chain, rec, host, journal } = setup()
    const hash = ('0x' + 'f0'.repeat(32)) as `0x${string}`
    chain.mine(hash, () => ({ undo: () => {}, events: [] }), 'reverted')
    rec.record('claim', hash)
    await rec.poll()
    expect(journal.get(hash)!.state).toBe('FAILED')
    expect(host.claims).toEqual([])
  })

  it('settle rollback re-runs settle()', async () => {
    const { chain, host, rec, journal } = setup()
    rec.hooks().onClaim((await host.claim())[0])
    const s = await host.settle()
    rec.hooks().onSettle(s)
    await rec.poll()
    expect(journal.get(s.transaction)!.state).toBe('TRUSTED')
    chain.rollback(s.transaction)
    expect(chain.receiver.totalSettled).toBe(0n)
    await rec.poll()
    expect(journal.get(s.transaction)!.state).toBe('ROLLED_BACK')
    expect(host.settles).toBe(2)
    expect(chain.receiver.totalSettled).toBe(300n)
    expect(journal.all().filter(e => e.kind === 'settle')).toHaveLength(2)
  })

  it('tiers are monotone: no downgrade, unknown is ignored, VERIFIED is terminal', async () => {
    const { host, rec, tiers, journal, chain } = setup()
    const [r] = await host.claim()
    rec.record('claim', r.transaction)
    await rec.poll()
    tiers.set(r.transaction, 'virtual')
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('VIRTUAL')
    expect(rec.claimedTiers(CH)).toEqual({ trusted: 300n, virtual: 300n, verified: 0n })
    tiers.set(r.transaction, 'trusted')
    await rec.poll()
    tiers.set(r.transaction, 'unknown')
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('VIRTUAL')
    tiers.set(r.transaction, 'verified')
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('VERIFIED')
    chain.rollback(r.transaction) // beyond our model; verified is the accounting boundary
    await rec.poll()
    expect(journal.get(r.transaction)!.state).toBe('VERIFIED')
    expect(rec.claimedTiers(CH).verified).toBe(300n)
  })

  it('boot: reconciles the persisted journal, lowers inflated rows, settles unsettled receiver balance', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'sp-')), 'journal.jsonl')
    const a = setup({ journalPath: path })
    const [r] = await a.host.claim()
    a.rec.record('claim', r.transaction)
    await a.rec.poll()
    a.journal.close()
    // process down; claim rolled back meanwhile
    a.chain.rollback(r.transaction)
    const journal = new TxJournal(path)
    expect(journal.get(r.transaction)!.state).toBe('TRUSTED')
    const log = new DecisionLog()
    const rec = new TierReconciler({ host: a.host, chain: a.chain, tiers: a.tiers, journal, log, receiver: RECEIVER, token: TOKEN })
    await rec.boot()
    expect(journal.get(r.transaction)!.state).toBe('ROLLED_BACK')
    expect(a.chain.ch(CH).totalClaimed).toBe(300n)
    // the re-claim left receiver claimed > settled → boot settled it
    expect(a.host.settles).toBe(1)
    expect(a.chain.receiver.totalSettled).toBe(300n)
    expect(log.recent().map(d => d.type)).toEqual(expect.arrayContaining(['boot', 'row.lowered', 'settle.boot']))
  })

  it('boot sweep repairs an inflated row with no journal entry', async () => {
    const { storage, chain, host, rec } = setup({ rows: [row(CH, { chargedCumulativeAmount: '300', totalClaimed: '300' })] })
    chain.ch(CH).balance = 1000n
    await rec.boot()
    expect(host.claims).toEqual([[CH]])
    expect(chain.ch(CH).totalClaimed).toBe(300n)
    expect(await stored(storage)).toBe('300')
  })

  it('lost deposit without a re-submit hook marks the channel unbacked', async () => {
    const { rec, tiers, log } = setup()
    const hash = '0x' + 'de'.repeat(32)
    rec.record('deposit', hash, { channelHints: [CH] })
    tiers.set(hash, 'dropped')
    await rec.poll()
    expect(rec.unbacked.has(CH)).toBe(true)
    expect(log.recent().some(d => d.type === 'deposit.unbacked' && d.level === 'alert')).toBe(true)
  })
})
