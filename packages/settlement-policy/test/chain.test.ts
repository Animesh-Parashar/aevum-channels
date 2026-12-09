// SPDX-License-Identifier: Apache-2.0
import { readFileSync, existsSync } from 'node:fs'
import { BlockNotFoundError, encodeAbiParameters, encodeEventTopics, TransactionReceiptNotFoundError, type Hex, type Log, type PublicClient } from 'viem'
import { describe, expect, it } from 'vitest'
import { createViemChainReader, decodeSettlementLogs, settlementAbi } from '../src/chain.ts'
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

describe('createViemChainReader: not found vs RPC error', () => {
  const S = '0x0000000000000000000000000000000000000001'
  const client = (impl: Partial<Record<'getBlock' | 'getTransactionReceipt', () => Promise<unknown>>>) => impl as unknown as PublicClient

  it('returns null only when the node says the block or receipt does not exist', async () => {
    const r = createViemChainReader(
      client({
        getBlock: async () => { throw new BlockNotFoundError({ blockNumber: 5n }) },
        getTransactionReceipt: async () => { throw new TransactionReceiptNotFoundError({ hash: `0x${'ab'.repeat(32)}` }) },
      }),
      S,
    )
    expect(await r.getBlockHash(5n)).toBeNull()
    expect(await r.getReceipt(`0x${'ab'.repeat(32)}`)).toBeNull()
  })

  it('rethrows other RPC errors so a flaky read is not mistaken for a rollback', async () => {
    const boom = async () => { throw new Error('upstream request timed out') }
    const r = createViemChainReader(client({ getBlock: boom, getTransactionReceipt: boom }), S)
    await expect(r.getBlockHash(5n)).rejects.toThrow('timed out')
    await expect(r.getReceipt(`0x${'ab'.repeat(32)}`)).rejects.toThrow('timed out')
  })
})
