// SPDX-License-Identifier: Apache-2.0
/**
 * ABI fragments of the Shanghai build of `x402BatchSettlement`
 * (contracts/out/x402BatchSettlement.sol/x402BatchSettlement.json) and a viem-backed
 * {@link ChainReader}.
 */
import { BlockNotFoundError, decodeEventLog, TransactionReceiptNotFoundError, type Hex, type Log, type PublicClient } from 'viem'
import type { ChainReader, SettlementEvent } from './types.ts'

/** Maps viem's "not found" error to null and rethrows everything else. */
const notFound =
  (E: abstract new (...a: never[]) => Error) =>
  (err: unknown): null => {
    if (err instanceof E || (err instanceof Error && 'walk' in err && typeof (err as { walk: (f: (e: unknown) => boolean) => unknown }).walk === 'function' && (err as { walk: (f: (e: unknown) => boolean) => unknown }).walk(e => e instanceof E)))
      return null
    throw err
  }

const id = (name: string) => ({ name, type: 'bytes32', internalType: 'bytes32' }) as const
const u128 = (name: string, indexed = false) => ({ name, type: 'uint128', indexed, internalType: 'uint128' }) as const
const addr = (name: string, indexed = true) => ({ name, type: 'address', indexed, internalType: 'address' }) as const

export const settlementAbi = [
  { type: 'event', name: 'Claimed', anonymous: false, inputs: [{ ...id('channelId'), indexed: true }, addr('sender'), u128('claimAmount'), u128('newTotalClaimed')] },
  { type: 'event', name: 'Settled', anonymous: false, inputs: [addr('receiver'), addr('token'), addr('sender'), u128('amount')] },
  { type: 'event', name: 'Deposited', anonymous: false, inputs: [{ ...id('channelId'), indexed: true }, addr('sender'), u128('amount'), u128('newBalance')] },
  { type: 'event', name: 'WithdrawInitiated', anonymous: false, inputs: [{ ...id('channelId'), indexed: true }, u128('amount'), { name: 'finalizeAfter', type: 'uint40', indexed: false, internalType: 'uint40' }] },
  { type: 'event', name: 'WithdrawFinalized', anonymous: false, inputs: [{ ...id('channelId'), indexed: true }, addr('sender'), u128('amount')] },
  { type: 'event', name: 'Refunded', anonymous: false, inputs: [{ ...id('channelId'), indexed: true }, addr('sender'), u128('amount')] },
  { type: 'function', name: 'channels', stateMutability: 'view', inputs: [id('channelId')], outputs: [{ name: 'balance', type: 'uint128', internalType: 'uint128' }, { name: 'totalClaimed', type: 'uint128', internalType: 'uint128' }] },
  { type: 'function', name: 'pendingWithdrawals', stateMutability: 'view', inputs: [id('channelId')], outputs: [{ name: 'amount', type: 'uint128', internalType: 'uint128' }, { name: 'initiatedAt', type: 'uint40', internalType: 'uint40' }] },
  { type: 'function', name: 'receivers', stateMutability: 'view', inputs: [{ name: 'receiver', type: 'address', internalType: 'address' }, { name: 'token', type: 'address', internalType: 'address' }], outputs: [{ name: 'totalClaimed', type: 'uint128', internalType: 'uint128' }, { name: 'totalSettled', type: 'uint128', internalType: 'uint128' }] },
] as const

/**
 * Decodes settlement-contract events from raw logs, ignoring logs from other addresses
 * and events this package does not track.
 */
export function decodeSettlementLogs(logs: readonly Log[], settlement: Hex): SettlementEvent[] {
  const out: SettlementEvent[] = []
  for (const log of logs) {
    if (log.address.toLowerCase() !== settlement.toLowerCase()) continue
    let ev
    try {
      ev = decodeEventLog({ abi: settlementAbi, data: log.data, topics: log.topics })
    } catch {
      continue
    }
    const a = ev.args as Record<string, any>
    const blockNumber = log.blockNumber ?? 0n
    const txHash = (log.transactionHash ?? '0x') as Hex
    switch (ev.eventName) {
      case 'Claimed': out.push({ kind: 'claimed', channelId: a.channelId, newTotalClaimed: a.newTotalClaimed }); break
      case 'Deposited': out.push({ kind: 'deposited', channelId: a.channelId, amount: a.amount, newBalance: a.newBalance }); break
      case 'Settled': out.push({ kind: 'settled', receiver: a.receiver, token: a.token, amount: a.amount }); break
      case 'WithdrawInitiated': out.push({ kind: 'withdrawInitiated', channelId: a.channelId, amount: a.amount, finalizeAfter: Number(a.finalizeAfter), blockNumber, txHash }); break
      case 'WithdrawFinalized': out.push({ kind: 'withdrawFinalized', channelId: a.channelId, amount: a.amount, blockNumber, txHash }); break
    }
  }
  return out
}

/** Builds a {@link ChainReader} over a viem public client and the deployed settlement address. */
export function createViemChainReader(client: PublicClient, settlement: Hex): ChainReader {
  const read = (functionName: 'channels' | 'pendingWithdrawals' | 'receivers', args: readonly unknown[], blockTag?: 'latest' | 'finalized') =>
    client.readContract({ address: settlement, abi: settlementAbi, functionName, args: args as any, ...(blockTag ? { blockTag } : {}) }) as Promise<readonly [bigint, bigint | number]>
  return {
    getBlockNumber: () => client.getBlockNumber({ cacheTime: 0 }),
    // null only when the node says the block / receipt does not exist; any other RPC error is
    // rethrown, so a flaky read is retried on the next poll instead of looking like a rollback.
    async getBlockHash(blockNumber) {
      const b = await client.getBlock({ blockNumber }).catch(notFound(BlockNotFoundError))
      return b?.hash ?? null
    },
    async getReceipt(hash) {
      const r = await client.getTransactionReceipt({ hash }).catch(notFound(TransactionReceiptNotFoundError))
      if (!r) return null
      return { status: r.status, blockNumber: r.blockNumber, blockHash: r.blockHash, events: decodeSettlementLogs(r.logs, settlement) }
    },
    async readChannel(channelId, blockTag) {
      const [balance, totalClaimed] = await read('channels', [channelId], blockTag)
      return { balance, totalClaimed: BigInt(totalClaimed) }
    },
    async readPendingWithdrawal(channelId) {
      const [amount, initiatedAt] = await read('pendingWithdrawals', [channelId])
      return { amount, initiatedAt: Number(initiatedAt) }
    },
    async readReceiver(receiver, token) {
      const [totalClaimed, totalSettled] = await read('receivers', [receiver, token])
      return { totalClaimed, totalSettled: BigInt(totalSettled) }
    },
    async getWithdrawLogs(fromBlock, toBlock) {
      const logs = await client.getLogs({
        address: settlement,
        events: settlementAbi.filter(x => x.name === 'WithdrawInitiated' || x.name === 'WithdrawFinalized') as any,
        fromBlock,
        toBlock,
      })
      return decodeSettlementLogs(logs as Log[], settlement)
    },
  }
}
