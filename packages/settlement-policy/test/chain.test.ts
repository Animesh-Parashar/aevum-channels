// SPDX-License-Identifier: Apache-2.0
import { readFileSync, existsSync } from 'node:fs'
import { encodeAbiParameters, encodeEventTopics, type Hex, type Log } from 'viem'
import { describe, expect, it } from 'vitest'
import { decodeSettlementLogs, settlementAbi } from '../src/chain.ts'
import { CH } from './fakes.ts'

const ADDR = ('0x' + '44'.repeat(20)) as Hex
const ARTIFACT = new URL('../../../contracts/out/x402BatchSettlement.sol/x402BatchSettlement.json', import.meta.url)

describe('settlement ABI fragments', () => {
  it.skipIf(!existsSync(ARTIFACT))('match the compiled contract artifact', () => {
    const abi = JSON.parse(readFileSync(ARTIFACT, 'utf8')).abi as { name?: string }[]
    for (const frag of settlementAbi) {
      const art = abi.find(x => x.name === frag.name && (x as any).type === frag.type)
      expect(art, frag.name).toBeDefined()
      const norm = (xs: any[]) => xs.map(x => ({ name: x.name, type: x.type, indexed: !!x.indexed }))
      expect(norm((frag as any).inputs)).toEqual(norm((art as any).inputs))
      if (frag.type === 'function') expect(norm(frag.outputs as any)).toEqual(norm((art as any).outputs))
    }
  })

  it('decodes Claimed and WithdrawInitiated, ignoring other addresses', () => {
    const mk = (eventName: 'Claimed' | 'WithdrawInitiated', args: any, data: Hex, address = ADDR): Log =>
      ({ address, topics: encodeEventTopics({ abi: settlementAbi, eventName, args }) as any, data, blockNumber: 9n, transactionHash: ('0x' + '01'.repeat(32)) as Hex } as Log)
    const logs = [
      mk('Claimed', { channelId: CH, sender: ADDR }, encodeAbiParameters([{ type: 'uint128' }, { type: 'uint128' }], [5n, 300n])),
      mk('WithdrawInitiated', { channelId: CH }, encodeAbiParameters([{ type: 'uint128' }, { type: 'uint40' }], [7n, 1234])),
      mk('Claimed', { channelId: CH, sender: ADDR }, encodeAbiParameters([{ type: 'uint128' }, { type: 'uint128' }], [1n, 1n]), ('0x' + '55'.repeat(20)) as Hex),
    ]
    expect(decodeSettlementLogs(logs, ADDR)).toEqual([
      { kind: 'claimed', channelId: CH, newTotalClaimed: 300n },
      { kind: 'withdrawInitiated', channelId: CH, amount: 7n, finalizeAfter: 1234, blockNumber: 9n, txHash: '0x' + '01'.repeat(32) },
    ])
  })
})
