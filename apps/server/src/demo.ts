// SPDX-License-Identifier: Apache-2.0
/** Demo-only operations: over-claim attack and (fork-only) claim rollback. */
import type { Decision } from '@aevum-channels/settlement-policy'
import { batchSettlementABI, computeChannelId } from '@x402/evm/batch-settlement'
import type { Channel } from '@x402/evm/batch-settlement/server'
import { BaseError, ContractFunctionRevertedError, getAddress, parseAbi, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { Stack } from './stack.ts'

/** Custom errors of x402BatchSettlement (the SDK ABI ships without them). */
export const settlementErrorsAbi = parseAbi([
  'error InvalidChannel()', 'error ZeroDeposit()', 'error DepositOverflow()', 'error InvalidSignature()',
  'error NotReceiverAuthorizer()', 'error NotAuthorizedToClaim()', 'error NotAuthorizedToRefund()',
  'error ClaimExceedsCeiling()', 'error ClaimExceedsBalance()', 'error WithdrawalAlreadyPending()',
  'error WithdrawalNotPending()', 'error NotAuthorizedToFinalizeWithdraw()', 'error WithdrawDelayNotElapsed()',
  'error NothingToWithdraw()', 'error WithdrawAmountExceedsAvailable()', 'error WithdrawDelayOutOfRange()',
  'error EmptyBatch()', 'error DepositCollectionFailed()', 'error InvalidCollector()', 'error InvalidRefundNonce()', 'error ZeroRefund()',
])
const abi = [...batchSettlementABI, ...settlementErrorsAbi]

const claimBatchTypes = {
  ClaimBatch: [{ name: 'claims', type: 'ClaimEntry[]' }],
  ClaimEntry: [
    { name: 'channelId', type: 'bytes32' },
    { name: 'maxClaimableAmount', type: 'uint128' },
    { name: 'totalClaimed', type: 'uint128' },
  ],
} as const

/** Revert error name from a viem error (simulation or call). */
export function revertReason(err: unknown): string {
  if (err instanceof BaseError) {
    const r = err.walk(e => e instanceof ContractFunctionRevertedError) as ContractFunctionRevertedError | null
    if (r?.data?.errorName) return r.data.errorName
    if (r?.reason) return r.reason
    return err.shortMessage
  }
  return String(err)
}

function contractConfig(c: Channel['channelConfig']) {
  return {
    payer: getAddress(c.payer), payerAuthorizer: getAddress(c.payerAuthorizer), receiver: getAddress(c.receiver),
    receiverAuthorizer: getAddress(c.receiverAuthorizer), token: getAddress(c.token), withdrawDelay: c.withdrawDelay, salt: c.salt as Hex,
  }
}

export async function readChannel(stack: Stack, id: string) {
  const [balance, totalClaimed] = (await stack.clients.publicClient.readContract({ address: stack.cfg.settlement, abi: batchSettlementABI, functionName: 'channels', args: [id as Hex] })) as readonly [bigint, bigint]
  return { balance, totalClaimed }
}

async function latestSignedRow(stack: Stack, channelId?: string): Promise<Channel | undefined> {
  if (channelId) return stack.storage.get(channelId)
  const rows = (await stack.storage.list()).filter(r => r.signature && BigInt(r.signedMaxClaimable) > 0n)
  return rows.sort((a, b) => b.lastRequestTimestamp - a.lastRequestTimestamp)[0]
}

/**
 * The server (holder of receiverAuthorizer) tries to claim MORE than the payer's latest signed
 * voucher ceiling. The contract must refuse: `vc.totalClaimed > vc.voucher.maxClaimableAmount`
 * → `ClaimExceedsCeiling`. Simulated with eth_call; optionally also sent (forced gas) to obtain a
 * reverted receipt.
 */
export async function overclaim(stack: Stack, opts: { channelId?: string; send?: boolean } = {}) {
  const { cfg, clients, policy } = stack
  const row = await latestSignedRow(stack, opts.channelId)
  if (!row) throw new Error('no channel with a signed voucher yet: run the agent first')
  const ceiling = BigInt(row.signedMaxClaimable)
  const totalClaimed = ceiling + 1_000n
  const channel = contractConfig(row.channelConfig)
  const channelId = computeChannelId(row.channelConfig, cfg.network)
  const signature = await stack.receiverAuthorizer.signTypedData({
    domain: { name: 'x402 Batch Settlement', version: '1', chainId: cfg.chainId, verifyingContract: cfg.settlement },
    types: claimBatchTypes,
    primaryType: 'ClaimBatch',
    message: { claims: [{ channelId, maxClaimableAmount: ceiling, totalClaimed }] },
  })
  const args = [[{ voucher: { channel, maxClaimableAmount: ceiling }, signature: row.signature as Hex, totalClaimed }], signature] as const
  const facilitator = privateKeyToAccount(cfg.keys.facilitator).address
  let simulated: string
  try {
    await clients.publicClient.simulateContract({ address: cfg.settlement, abi, functionName: 'claimWithSignature', args: args as never, account: facilitator })
    simulated = 'NO REVERT (unexpected)'
  } catch (err) {
    simulated = revertReason(err)
  }
  let txHash: Hex | undefined
  let receiptStatus: string | undefined
  let gasUsed: string | undefined
  if (opts.send) {
    txHash = await clients.walletFor(cfg.keys.facilitator).writeContract({ address: cfg.settlement, abi, functionName: 'claimWithSignature', args: args as never, type: 'legacy', gas: 300_000n, chain: clients.chain })
    stack.txs.add(txHash, 'attack', 'over-claim (expected revert)')
    const r = await clients.publicClient.waitForTransactionReceipt({ hash: txHash })
    receiptStatus = r.status
    gasUsed = r.gasUsed.toString()
  }
  const message = `over-claim: totalClaimed ${totalClaimed} > signed ceiling ${ceiling} → eth_call reverted with ${simulated}` +
    (txHash ? `; sent tx ${receiptStatus} (gasUsed ${gasUsed})` : '')
  policy?.log.add({ type: 'attack.overclaim', level: simulated === 'ClaimExceedsCeiling' ? 'info' : 'alert', channelId: row.channelId, txHash, message })
  return { ok: simulated === 'ClaimExceedsCeiling', channelId: row.channelId, signedCeiling: ceiling.toString(), attemptedTotalClaimed: totalClaimed.toString(), simulatedRevert: simulated, txHash, receiptStatus, gasUsed, message }
}

/**
 * Fork only. evm_snapshot → server claims (included at the trusted tier, journaled) → evm_revert,
 * so the claim vanishes while the upstream row keeps the inflated totalClaimed. Then the policy
 * reconciler runs: ROLLED_BACK → row lowered to on-chain truth → immediate re-claim.
 */
export async function rollbackClaim(stack: Stack) {
  const { clients, policy, manager, storage } = stack
  if (stack.cfg.mode !== 'fork') throw new Error('rollback-claim is fork-only')
  if (!policy) throw new Error('policy disabled')
  const since = Date.now()
  const decisions: Decision[] = []
  const unsub = policy.log.subscribe(d => decisions.push(d))
  try {
    const snapshot = await clients.rpc<Hex>('evm_snapshot')
    const claims = await manager.claim()
    const hashes = claims.map(c => c.transaction).filter(Boolean)
    if (!hashes.length) {
      await clients.rpc('evm_revert', [snapshot])
      throw new Error('nothing to claim: run the agent first')
    }
    for (const h of hashes) policy.recordClaim(h)
    await policy.reconciler.poll() // SENT → TRUSTED (block hash recorded)
    const ids = hashes.flatMap(h => policy.journal.get(h)?.claims?.map(c => c.channelId) ?? [])
    const rowsBefore = await Promise.all(ids.map(async id => ({ id, totalClaimed: (await storage.get(id))?.totalClaimed })))
    await clients.rpc('evm_revert', [snapshot])
    await clients.rpc('evm_mine')
    const onchainAfterRevert = await Promise.all(ids.map(async id => ({ id, totalClaimed: (await readChannel(stack, id)).totalClaimed.toString() })))
    await policy.reconciler.poll() // TRUSTED → ROLLED_BACK → row.lowered → re-claim
    await policy.reconciler.poll() // re-claim SENT → TRUSTED
    const rowsAfter = await Promise.all(ids.map(async id => ({ id, totalClaimed: (await storage.get(id))?.totalClaimed })))
    const reclaims = decisions.filter(d => d.type === 'claim.triggered').map(d => d.txHash).filter(Boolean)
    return {
      rolledBackClaims: hashes, reclaimTxs: reclaims, rowsBefore, onchainAfterRevert, rowsAfter,
      decisions: decisions.filter(d => d.at >= since),
      message: `claim ${hashes.join(',')} rolled back; policy lowered row and re-claimed (${reclaims.join(',') || 'none'})`,
    }
  } finally {
    unsub()
  }
}
