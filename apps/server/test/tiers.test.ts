// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import type { Hex } from 'viem'
import { trackerTierSource } from '../src/tiers.ts'
import { kindOf } from '../src/txs.ts'
import { isDevKey, loadConfig } from '../src/config.ts'

const H = ('0x' + '11'.repeat(32)) as Hex
const BH = ('0x' + '22'.repeat(32)) as Hex

describe('trackerTierSource', () => {
  it('passes tier, block number and hash through', async () => {
    const src = trackerTierSource({ getTxTier: async () => ({ tier: 'virtual', blockNumber: 7n, blockHash: BH, observedAt: 1 } as never) })
    expect(await src.getTxTier(H)).toEqual({ tier: 'virtual', blockNumber: 7n, blockHash: BH })
  })
  it('omits absent block info', async () => {
    const src = trackerTierSource({ getTxTier: async () => ({ tier: 'pending' }) })
    expect(await src.getTxTier(H)).toEqual({ tier: 'pending' })
  })
  it('fails closed to unknown on errors and unknown tiers', async () => {
    expect(await trackerTierSource({ getTxTier: async () => { throw new Error('rpc down') } }).getTxTier(H)).toEqual({ tier: 'unknown' })
    expect(await trackerTierSource({ getTxTier: async () => ({ tier: 'finalised-ish' }) }).getTxTier(H)).toEqual({ tier: 'unknown' })
  })
  it('keeps reorged/dropped so the reconciler can detect rollbacks', async () => {
    for (const tier of ['reorged', 'dropped', 'verified', 'trusted']) {
      expect((await trackerTierSource({ getTxTier: async () => ({ tier }) }).getTxTier(H)).tier).toBe(tier)
    }
  })
})

describe('tx kinds', () => {
  it('maps facilitator functions', () => {
    expect(['deposit', 'claimWithSignature', 'settle', 'multicall', 'refundWithSignature', 'balanceOf'].map(kindOf)).toEqual(['deposit', 'claim', 'settle', 'refund', 'refund', undefined])
  })
})

describe('config', () => {
  const k = '0x' + '5a'.repeat(32)
  it('fork mode defaults to dev keys and 440050', () => {
    const c = loadConfig({ MODE: 'fork' })
    expect(c.chainId).toBe(440050)
    expect(c.withdrawDelay).toBe(7200)
    expect(isDevKey(c.keys.server)).toBe(true)
  })
  it('testnet requires keys and refuses dev keys', () => {
    expect(() => loadConfig({ MODE: 'testnet' })).toThrow(/requires/)
    expect(() => loadConfig({ MODE: 'testnet', SERVER_PRIVATE_KEY: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80', FACILITATOR_PRIVATE_KEY: k, RECEIVER_ADDRESS: '0x' + '11'.repeat(20) })).toThrow(/dev key/)
    const c = loadConfig({ MODE: 'testnet', SERVER_PRIVATE_KEY: k, FACILITATOR_PRIVATE_KEY: '0x' + '6b'.repeat(32), RECEIVER_ADDRESS: '0x' + '11'.repeat(20) })
    expect(c.chainId).toBe(44005)
    expect(c.keys.server).toBe(k)
  })
  it('publicConfig never contains private keys', async () => {
    const { publicConfig } = await import('../src/config.ts')
    const c = loadConfig({ MODE: 'testnet', SERVER_PRIVATE_KEY: k, FACILITATOR_PRIVATE_KEY: '0x' + '6b'.repeat(32), RECEIVER_ADDRESS: '0x' + '11'.repeat(20) })
    const s = JSON.stringify(publicConfig(c))
    expect(s).not.toContain(k.slice(2))
    expect(s).not.toContain('6b'.repeat(32))
  })
})
