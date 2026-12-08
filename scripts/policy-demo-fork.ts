/**
 * Aevum Channels — settlement policy demonstration on a LOCAL anvil fork of QDay Aevum (chain 440050).
 *
 *   cd scripts && pnpm policy:fork          (after building x402-ts, packages/* and `make build`)
 *
 * (a) Claim rolled back from the trusted tier (evm_snapshot → claim → evm_revert), run twice:
 *     WITH the policy  → reconciler sees ROLLED_BACK, lowers the row to chain truth, re-claims; after the
 *                        withdraw delay the payer can only take escrow minus what was served.
 *     WITHOUT (upstream server alone) → the row keeps the inflated totalClaimed, nothing is re-claimed, and
 *                        the payer's finalizeWithdraw takes the whole escrow after the delay.
 * (b) initiateWithdraw while the server's cached on-chain snapshot is fresh, run twice:
 *     WITHOUT the watcher → the next voucher is accepted (HTTP 200, as in lifecycle-fork) and no claim is sent.
 *     WITH the watcher    → row marked withdraw-pending, claim tx sent immediately, next voucher refused (402).
 *
 * Uses the apps/server modules (same wiring as the demo server). Only anvil dev keys, only on the fork.
 * Each scenario runs in its own evm_snapshot and is reverted afterwards: the tx hashes in the result file
 * existed on that fork run only.
 * Env: ANVIL_RPC (reuse a running fork on 8555-compatible chain 440050), KEEP_ANVIL=1.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'

import { createAgent } from '../apps/server/src/agent.ts'
import { createApp } from '../apps/server/src/app.ts'
import { balanceOf, ensureAnvil, ensureDeployed, fundOnFork, makeClients, warp } from '../apps/server/src/chain.ts'
import { addresses, loadConfig, type Config } from '../apps/server/src/config.ts'
import { readChannel } from '../apps/server/src/demo.ts'
import { EventHub, RequestStats } from '../apps/server/src/events.ts'
import { createStack, type Decision, type Stack } from '../apps/server/src/stack.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const REPO = join(HERE, '..')
const runId = `${Date.now()}`
const stateRoot = join(HERE, '.aevum-state', `policy-${runId}`)
const baseCfg = loadConfig({ MODE: 'fork', RPC_URL: process.env.ANVIL_RPC ?? 'http://127.0.0.1:8555', DEMO_CONTROLS: '0' })
const clients = makeClients(baseCfg)
const toStr = (v: unknown) => JSON.parse(JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x)))

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`)
}

async function receipt(hash: `0x${string}`) {
  const r = await clients.publicClient.getTransactionReceipt({ hash })
  return { hash, status: r.status, gasUsed: Number(r.gasUsed), block: Number(r.blockNumber) }
}

/** One scenario: fresh receiver, state dir, stack (with/without policy), HTTP server and agent (fresh salt). */
async function boot(name: string, withPolicy: boolean) {
  const receiver = `0x${randomBytes(20).toString('hex')}`
  const cfg: Config = { ...baseCfg, receiver: receiver as `0x${string}`, stateDir: join(stateRoot, name), claimIntervalSecs: 3600, settleIntervalSecs: 3600 }
  const head = await clients.publicClient.getBlockNumber()
  const stack = await createStack({ cfg, clients, stateDir: cfg.stateDir, withPolicy, watchFromBlock: head })
  const app = createApp({ stack, getAgent: () => undefined, hub: new EventHub(), stats: new RequestStats() })
  const http = app.listen(0, '127.0.0.1')
  await new Promise(r => http.once('listening', r))
  const agent = createAgent({
    clients, network: cfg.network, settlement: cfg.settlement, token: cfg.token,
    payerKey: cfg.keys.agentPayer!, authorizerKey: cfg.keys.agentAuthorizer!,
    url: `http://127.0.0.1:${(http.address() as AddressInfo).port}/api/quote?symbol=QDAY`,
    stateDir: join(cfg.stateDir, 'agent'), priceMax: cfg.priceMax, minDeposit: cfg.minDeposit,
  })
  await stack.start({ autoSettle: false }) // claims are driven explicitly below
  const decisions: Decision[] = []
  stack.policy?.log.subscribe(d => decisions.push(d))
  const pay = async (n: number) => {
    let charged = 0n
    for (let i = 0; i < n; i++) {
      const r = await agent.payOnce()
      assert(r.status === 200, `${name}: request ${i} HTTP ${r.status} ${r.reason}`)
      charged += BigInt(r.charged!)
    }
    return charged
  }
  const close = async () => {
    await new Promise(r => http.close(r))
    http.closeAllConnections?.()
    await stack.stop()
  }
  return { cfg, stack, agent, pay, decisions, close }
}

const row = async (stack: Stack, id: string) => (await stack.storage.get(id))!

/** (a) claim rolled back from the trusted tier. */
async function rollbackScenario(withPolicy: boolean) {
  const name = withPolicy ? 'a-rollback-with-policy' : 'a-rollback-upstream-only'
  const s = await boot(name, withPolicy)
  try {
    const { stack, agent, cfg } = s
    const charged = await s.pay(20)
    const channelId = agent.channelId!
    const deposit = (await readChannel(stack, channelId)).balance

    const snapshot = await clients.rpc<`0x${string}`>('evm_snapshot')
    const [claim] = await stack.manager.claim()
    assert(claim?.transaction, 'claim tx')
    const claimReceipt = await receipt(claim.transaction as `0x${string}`)
    if (stack.policy) {
      stack.policy.recordClaim(claim.transaction, [channelId])
      await stack.policy.reconciler.poll() // SENT → TRUSTED
    }
    await clients.rpc('evm_revert', [snapshot])
    await clients.rpc('evm_mine')
    const rowAfterRevert = (await row(stack, channelId)).totalClaimed
    const onchainAfterRevert = (await readChannel(stack, channelId)).totalClaimed

    // Policy: next reconcile pass. Upstream: the next scheduled claim (modelled by an explicit claim()).
    let reclaimTx: string | undefined
    if (stack.policy) {
      await stack.policy.reconciler.poll() // ROLLED_BACK → row.lowered → re-claim
      reclaimTx = s.decisions.find(d => d.type === 'claim.triggered')?.txHash
    } else {
      const again = await stack.manager.claim()
      reclaimTx = again[0]?.transaction
    }
    const onchainAfterRecovery = (await readChannel(stack, channelId)).totalClaimed
    const rowAfterRecovery = (await row(stack, channelId)).totalClaimed

    // Payer exits by timed withdrawal of everything not claimed on chain.
    const payer = agent.payer
    const initHash = await agent.initiateWithdraw()
    const init = await clients.publicClient.waitForTransactionReceipt({ hash: initHash })
    if (stack.policy) await stack.policy.watcher.poll()
    else await stack.manager.claim() // upstream's next scheduled claim: still nothing (row inflated)
    await warp(clients, cfg.withdrawDelay + 1)
    const payerBefore = await balanceOf(clients, cfg.token, payer)
    const finHash = await agent.finalizeWithdraw()
    await clients.publicClient.waitForTransactionReceipt({ hash: finHash })
    const withdrawnToPayer = (await balanceOf(clients, cfg.token, payer)) - payerBefore
    const settle = await stack.manager.settle()
    const receiverGot = await balanceOf(clients, cfg.token, cfg.receiver)
    const lost = charged - receiverGot

    if (withPolicy) {
      assert(onchainAfterRecovery === charged, `with policy: on-chain totalClaimed ${onchainAfterRecovery} != served ${charged}`)
      assert(BigInt(rowAfterRecovery) === charged, 'with policy: row should equal on-chain truth after re-claim')
      assert(withdrawnToPayer === deposit - charged, `with policy: payer withdrew ${withdrawnToPayer}, expected ${deposit - charged}`)
      assert(receiverGot === charged && lost === 0n, `with policy: receiver got ${receiverGot}`)
    } else {
      assert(BigInt(rowAfterRecovery) === charged, 'upstream: row stays inflated at the rolled-back value')
      assert(onchainAfterRecovery === 0n && !reclaimTx, 'upstream: nothing re-claimed')
      assert(withdrawnToPayer === deposit, `upstream: payer withdrew ${withdrawnToPayer}, expected the whole escrow ${deposit}`)
      assert(receiverGot === 0n && lost === charged, `upstream: receiver got ${receiverGot}`)
    }
    return {
      policy: withPolicy, channelId, served: charged, deposit,
      rolledBackClaim: claimReceipt,
      rowTotalClaimedAfterRevert: rowAfterRevert, onchainTotalClaimedAfterRevert: onchainAfterRevert,
      reclaim: reclaimTx ? await receipt(reclaimTx as `0x${string}`) : null,
      rowTotalClaimedAfterRecovery: rowAfterRecovery, onchainTotalClaimedAfterRecovery: onchainAfterRecovery,
      initiateWithdraw: await receipt(init.transactionHash), finalizeWithdraw: await receipt(finHash),
      settle: settle.transaction ? await receipt(settle.transaction as `0x${string}`) : null,
      withdrawnToPayer, receiverGot, receiverLoss: lost,
      decisions: s.decisions.map(d => `${d.type}: ${d.message}`),
    }
  } finally {
    await s.close()
  }
}

/** (b) voucher right after initiateWithdraw. */
async function withdrawScenario(withWatcher: boolean) {
  const name = withWatcher ? 'b-withdraw-with-watcher' : 'b-withdraw-upstream-only'
  const s = await boot(name, withWatcher)
  try {
    const { stack, agent, cfg } = s
    const charged = await s.pay(5)
    const channelId = agent.channelId!
    const initHash = await agent.initiateWithdraw()
    const init = await clients.publicClient.waitForTransactionReceipt({ hash: initHash })
    const t0 = Date.now()
    if (stack.policy) await stack.policy.watcher.poll() // one tick of the watcher loop
    const detectMs = Date.now() - t0
    const claimTx = s.decisions.find(d => d.type === 'claim.triggered')?.txHash
    const marked = (await row(stack, channelId)).withdrawRequestedAt
    const next = await agent.payOnce()
    const onchain = await readChannel(stack, channelId)
    if (withWatcher) {
      assert(marked > 0, 'watcher must mark the row withdraw-pending')
      assert(claimTx, 'watcher must claim immediately')
      assert(next.status === 402 && /withdraw/.test(next.reason ?? ''), `voucher after initiateWithdraw: HTTP ${next.status} ${next.reason}`)
      assert(onchain.totalClaimed === charged, `claimed ${onchain.totalClaimed} != ${charged}`)
    } else {
      assert(next.status === 200, `upstream accepted the voucher within the cache TTL (got ${next.status} ${next.reason})`)
      assert(onchain.totalClaimed === 0n, 'upstream: no claim sent on initiateWithdraw')
    }
    return {
      watcher: withWatcher, channelId, servedBeforeWithdraw: charged,
      initiateWithdraw: await receipt(init.transactionHash),
      rowMarkedWithdrawPending: marked > 0, watcherTickMs: withWatcher ? detectMs : null,
      immediateClaim: claimTx ? await receipt(claimTx as `0x${string}`) : null,
      nextVoucher: { status: next.status, reason: next.reason ?? null, charged: next.charged ?? null },
      onchainTotalClaimed: onchain.totalClaimed,
      onchainStateTtlMs: stack.scheme.getOnchainStateTtlMs(),
      decisions: s.decisions.map(d => `${d.type}: ${d.message}`),
    }
  } finally {
    await s.close()
  }
}

async function main() {
  const anvil = await ensureAnvil(baseCfg, clients)
  mkdirSync(stateRoot, { recursive: true })
  try {
    const deploys = await ensureDeployed(baseCfg, clients)
    const acct = addresses(baseCfg)
    await clients.rpc('anvil_setBalance', [acct.facilitator, '0x3635c9adc5dea00000'])
    await clients.rpc('anvil_setBalance', [acct.agentAuthorizer!, '0x3635c9adc5dea00000'])
    await fundOnFork(clients, baseCfg.token, acct.agentPayer!, 10_000_000n)
    const forkBlock = Number(await clients.publicClient.getBlockNumber())

    // Each scenario runs inside its own evm_snapshot and is reverted afterwards, so the time warp of one
    // cannot expire the (wall-clock based) EIP-3009 deposit authorization of the next.
    const isolated = async <T>(f: () => Promise<T>) => {
      const snap = await clients.rpc<`0x${string}`>('evm_snapshot')
      try { return await f() } finally { await clients.rpc('evm_revert', [snap]) }
    }
    const a = { withPolicy: await isolated(() => rollbackScenario(true)), upstreamOnly: await isolated(() => rollbackScenario(false)) }
    const b = { upstreamOnly: await isolated(() => withdrawScenario(false)), withWatcher: await isolated(() => withdrawScenario(true)) }

    const result = toStr({
      network: baseCfg.network, forkOf: baseCfg.forkUpstream, runId, forkBlock,
      contracts: { settlement: baseCfg.settlement, collector: baseCfg.collector, token: baseCfg.token, deployedThisRun: deploys.map(d => d.hash) },
      withdrawDelay: baseCfg.withdrawDelay,
      a_rollbackClaim: a,
      b_withdrawWatcher: b,
      summary: {
        rollback: `served ${a.upstreamOnly.served}: upstream-only lost ${a.upstreamOnly.receiverLoss} (payer withdrew the whole escrow); with policy lost ${a.withPolicy.receiverLoss} (re-claim ${a.withPolicy.reclaim?.hash})`,
        withdraw: `voucher after initiateWithdraw: upstream-only HTTP ${b.upstreamOnly.nextVoucher.status}, with watcher HTTP ${b.withWatcher.nextVoucher.status} (${b.withWatcher.nextVoucher.reason}); immediate claim ${b.withWatcher.immediateClaim?.hash}`,
      },
      stateDir: process.env.KEEP_STATE === '1' ? relative(REPO, stateRoot) : null,
      result: 'PASS',
    })
    writeFileSync(join(HERE, 'policy-demo-fork.result.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(JSON.stringify(result.summary, null, 2))
    console.log(`PASS → ${relative(REPO, join(HERE, 'policy-demo-fork.result.json'))}`)
  } finally {
    if (anvil.proc && process.env.KEEP_ANVIL !== '1') anvil.proc.kill()
    if (process.env.KEEP_STATE !== '1') rmSync(stateRoot, { recursive: true, force: true })
  }
}

main().then(
  () => process.exit(0),
  err => {
    console.error(err)
    process.exit(1)
  },
)
