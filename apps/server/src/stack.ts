// SPDX-License-Identifier: Apache-2.0
/**
 * The x402 batch-settlement stack in one process (self-managed server mode):
 * in-process facilitator (LEGACY txs) + resource server with FileChannelStorage + ChannelManager,
 * optionally wrapped by the finality-aware SettlementPolicy and the admission hook.
 */
import { join } from 'node:path'
import { createFinalityTracker } from '@aevum-channels/finality'
import {
  AEVUM_RECOMMENDED, SettlementPolicy, createViemChainReader, decodeSettlementLogs, x402PolicyHost,
} from '@aevum-channels/settlement-policy'
import { x402Facilitator } from '@x402/core/facilitator'
import type { FacilitatorClient } from '@x402/core/server'
import { x402ResourceServer } from '@x402/express'
import { toFacilitatorEvmSigner } from '@x402/evm'
import { registerBatchSettlementDeployment } from '@x402/evm/batch-settlement'
import { BatchSettlementEvmScheme as FacilitatorScheme } from '@x402/evm/batch-settlement/facilitator'
import { BatchSettlementEvmScheme as ServerScheme } from '@x402/evm/batch-settlement/server'
import { FileChannelStorage } from '@x402/evm/batch-settlement/server/file-storage'
import type { Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { admissionHook, depositTiersFromJournal, ERR_DEPOSITS_PAUSED } from './admission.ts'
import type { Clients } from './chain.ts'
import type { Config } from './config.ts'
import { trackerTierSource } from './tiers.ts'
import { kindOf, TxRegistry } from './txs.ts'

export interface StackOptions {
  cfg: Config
  clients: Clients
  stateDir: string
  /** Wrap the upstream server with the settlement policy (default true). */
  withPolicy?: boolean
  /** First block for the withdraw watcher (fork: current head). */
  watchFromBlock?: bigint
}

export type Stack = Awaited<ReturnType<typeof createStack>>

export async function createStack({ cfg, clients, stateDir, withPolicy = true, watchFromBlock }: StackOptions) {
  const { publicClient } = clients
  registerBatchSettlementDeployment(cfg.network, { settlement: cfg.settlement, erc3009DepositCollector: cfg.collector })

  const tracker = createFinalityTracker({ client: publicClient })
  const tiers = trackerTierSource(tracker)
  /** Sum of `Deposited` amounts per channel (lowercase id), from receipts of deposits seen by this process. */
  const deposited = new Map<string, bigint>()
  const txs = new TxRegistry({
    client: publicClient, tiers: tracker, explorer: cfg.explorer,
    onReceipt: (t, r) => {
      if (t.kind !== 'deposit' || r.status !== 'success') return
      for (const ev of decodeSettlementLogs(r.logs, cfg.settlement)) {
        if (ev.kind === 'deposited') deposited.set(ev.channelId.toLowerCase(), (deposited.get(ev.channelId.toLowerCase()) ?? 0n) + ev.amount)
      }
    },
  })
  let policy: SettlementPolicy | undefined

  // ---- facilitator (gas payer). Every tx it sends is registered and journaled.
  const facAccount = privateKeyToAccount(cfg.keys.facilitator)
  const facWallet = clients.walletFor(cfg.keys.facilitator)
  const onFacilitatorTx = (functionName: string, hash: Hex) => {
    const kind = kindOf(functionName)
    if (!kind) return
    txs.add(hash, kind, `facilitator ${functionName}`)
    if (kind === 'claim') policy?.recordClaim(hash)
    else if (kind === 'settle') policy?.recordSettle(hash)
    else if (kind === 'refund') policy?.reconciler.record('refund', hash)
  }
  const facSigner = toFacilitatorEvmSigner({
    address: facAccount.address,
    readContract: args => publicClient.readContract(args as never),
    verifyTypedData: args => publicClient.verifyTypedData(args as never),
    writeContract: async args => {
      const hash = await facWallet.writeContract({ ...(args as object), type: 'legacy' } as never)
      onFacilitatorTx(args.functionName, hash)
      return hash
    },
    sendTransaction: args => facWallet.sendTransaction({ ...args, type: 'legacy' }),
    waitForTransactionReceipt: args => publicClient.waitForTransactionReceipt(args),
    getCode: args => publicClient.getCode(args),
  })
  const facilitator = new x402Facilitator().register(cfg.network, new FacilitatorScheme(facSigner))
  const facilitatorClient: FacilitatorClient = {
    verify: (p, r) => facilitator.verify(p, r),
    settle: (p, r) => facilitator.settle(p, r),
    getSupported: async () => facilitator.getSupported() as Awaited<ReturnType<FacilitatorClient['getSupported']>>,
  }

  // ---- resource server (self-managed vouchers; server key = receiverAuthorizer only)
  const serverAccount = privateKeyToAccount(cfg.keys.server)
  const storage = new FileChannelStorage({ directory: join(stateDir, 'server') })
  const scheme = new ServerScheme(cfg.receiver, {
    receiverAuthorizerSigner: { address: serverAccount.address, signTypedData: msg => serverAccount.signTypedData(msg as never) },
    withdrawDelay: cfg.withdrawDelay,
    storage,
  })
  const resourceServer = new x402ResourceServer(facilitatorClient).register(cfg.network, scheme)
  const manager = scheme.createChannelManager(facilitatorClient, cfg.network, cfg.token)

  // ---- settlement policy
  let operatorPause = false
  if (withPolicy) {
    policy = new SettlementPolicy({
      host: x402PolicyHost(manager, storage),
      chain: createViemChainReader(publicClient, cfg.settlement),
      tiers,
      receiver: cfg.receiver,
      token: cfg.token,
      journalPath: join(stateDir, 'policy', 'journal.jsonl'),
      watcherState: join(stateDir, 'policy', 'watcher.json'),
      startBlock: watchFromBlock,
      reconcileIntervalMs: cfg.reconcileIntervalMs,
      watchIntervalMs: cfg.watchIntervalMs,
    })
    policy.log.subscribe(d => {
      if (d.txHash && d.type === 'claim.rolled_back') txs.setTier(d.txHash, 'rolled_back')
    })
    const p = policy
    resourceServer.onBeforeVerify(
      admissionHook(
        {
          depositsPaused: () => operatorPause || p.depositsPaused,
          getChannel: id => storage.get(id),
          listChannels: () => storage.list(),
          deposits: id => depositTiersFromJournal(p.journal.all(), id),
          caps: cfg.provisionalCap !== undefined ? { perChannel: cfg.provisionalCap, global: cfg.provisionalGlobalCap } : undefined,
        },
        (a, channelId) => p.log.add({ type: a.reason === ERR_DEPOSITS_PAUSED ? 'deposits.refused' : 'admission.refused', level: 'warn', channelId, message: `402 ${a.reason}: ${a.message}` }),
      ) as never,
    )
    resourceServer.onAfterSettle(async ctx => {
      const payload = ctx.paymentPayload.payload as { type?: string; voucher?: { channelId?: string }; deposit?: { amount?: string } }
      if (payload.type === 'deposit' && ctx.result.transaction && payload.voucher?.channelId) {
        p.recordDeposit(ctx.result.transaction, payload.voucher.channelId, { amount: payload.deposit?.amount })
      }
    })
  }

  return {
    cfg, clients, tracker, txs, deposited, facilitatorClient, resourceServer, scheme, manager, storage, policy,
    receiverAuthorizer: serverAccount,
    /** Operator override on top of the policy's deadline guard. */
    setDepositsPaused(v: boolean) {
      operatorPause = v
      policy?.log.add({ type: v ? 'deposits.paused' : 'deposits.resumed', level: v ? 'warn' : 'info', message: v ? 'operator paused new deposits' : 'operator resumed deposits' })
    },
    get depositsPaused() {
      return operatorPause || (policy?.depositsPaused ?? false)
    },
    /** Starts upstream auto-settlement (with policy hooks) and the policy loops. */
    async start(opts: { autoSettle?: boolean } = {}) {
      if (opts.autoSettle !== false) {
        manager.start({
          claimIntervalSecs: cfg.claimIntervalSecs,
          settleIntervalSecs: cfg.settleIntervalSecs,
          ...(policy ? policy.hooks() : {}),
          onError: err => policy?.log.add({ type: 'autosettle.error', level: 'warn', message: String(err) }),
        })
      }
      await policy?.start()
    },
    async stop() {
      await manager.stop().catch(() => undefined)
      policy?.stop()
    },
  }
}

export { AEVUM_RECOMMENDED }
export type { Decision } from '@aevum-channels/settlement-policy'
