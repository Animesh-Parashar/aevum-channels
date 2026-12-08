// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { admitCharge, ERR_PROVISIONAL_CREDIT_EXHAUSTED } from '../src/admit.ts'
import { SettlementPolicy } from '../src/policy.ts'
import { x402PolicyHost } from '../src/x402.ts'
import { CH, CH2, FakeChain, FakeHost, FakeStorage, FakeTiers, RECEIVER, TOKEN, row } from './fakes.ts'

describe('SettlementPolicy.getStatus (D)', () => {
  it('reports accepted / claimed per tier / atRisk / outstanding and the decision log', async () => {
    const storage = new FakeStorage([row(CH, { chargedCumulativeAmount: '300', signedMaxClaimable: '500' })])
    const chain = new FakeChain()
    chain.ch(CH).balance = 1000n
    const tiers = new FakeTiers()
    const host = new FakeHost(storage, chain, tiers)
    const policy = new SettlementPolicy({ host, chain, tiers, receiver: RECEIVER, token: TOKEN })
    const [r] = await host.claim()
    policy.hooks().onClaim(r)
    await policy.reconciler.poll()

    let s = await policy.getStatus()
    expect(s.channels[0]).toMatchObject({
      channelId: CH, accepted: '300', signedCeiling: '500', escrow: '1000',
      claimed: { trusted: '300', virtual: '0', verified: '0' },
      atRisk: '300', outstanding: '0', withdrawal: { pending: false }, unbacked: false,
    })
    expect(s.channels[0].txs).toEqual([expect.objectContaining({ hash: r.transaction, kind: 'claim', state: 'TRUSTED' })])
    expect(s.receiver).toMatchObject({ claimed: '300', settled: '0' })
    expect(s.decisions.map(d => d.type)).toEqual(['claim.sent', 'claim.trusted'])
    expect(s.decisions[1].txHash).toBe(r.transaction)

    tiers.set(r.transaction, 'virtual')
    await policy.reconciler.poll()
    s = await policy.getStatus()
    expect(s.channels[0].atRisk).toBe('0')
    expect(s.depositsPaused).toBe(false)
    policy.stop()
  })
})

describe('x402PolicyHost', () => {
  it('maps a targeted claim onto selectClaimChannels', async () => {
    let selected: string[] = []
    const rows = [row(CH), row(CH2)]
    const manager = {
      async claim(opts?: { selectClaimChannels?: (c: typeof rows, ctx: unknown) => typeof rows | Promise<typeof rows> }) {
        selected = (await opts!.selectClaimChannels!(rows, {})).map(r => r.channelId)
        return [{ transaction: '0x1' }]
      },
      settle: async () => ({ transaction: '' }),
    }
    const host = x402PolicyHost(manager, new FakeStorage(rows))
    await host.claim([CH2.toUpperCase().replace('0X', '0x')])
    expect(selected).toEqual([CH2])
  })
})

describe('admitCharge (P3)', () => {
  const caps = { perChannel: 50n }
  it('admits against virtual deposits without limit', () => {
    expect(admitCharge({ channel: { charged: 900n, balance: 1000n }, price: 10n, depositTiers: [{ amount: 1000n, tier: 'virtual' }], caps }).admit).toBe(true)
  })
  it('caps credit drawn from trusted-only deposits and suggests Retry-After', () => {
    const tiersArr = [{ amount: 100n, tier: 'virtual' as const }, { amount: 900n, tier: 'trusted' as const, ageSecs: 600 }]
    expect(admitCharge({ channel: { charged: 140n, balance: 1000n }, price: 10n, depositTiers: tiersArr, caps }).admit).toBe(true) // uses 50
    const r = admitCharge({ channel: { charged: 150n, balance: 1000n }, price: 10n, depositTiers: tiersArr, caps })
    expect(r).toMatchObject({ admit: false, reason: ERR_PROVISIONAL_CREDIT_EXHAUSTED, retryAfterSecs: 1200, provisional: 900n })
  })
  it('enforces the global cap and the balance', () => {
    const d = [{ amount: 100n, tier: 'pending' as const }]
    expect(admitCharge({ channel: { charged: 0n, balance: 100n }, price: 10n, depositTiers: d, caps: { perChannel: 50n, global: 100n, globalUsed: 95n } }).admit).toBe(false)
    expect(admitCharge({ channel: { charged: 95n, balance: 100n }, price: 10n, depositTiers: [], caps }).reason).toBe('insufficient_balance')
  })
})
