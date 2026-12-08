// SPDX-License-Identifier: Apache-2.0
/** Boots chain (fork: anvil + deploy + funding), the x402 stack, the policy, HTTP and the demo agent. */
import { rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { toHex } from 'viem'
import { createAgent, type Agent } from './agent.ts'
import { buildStatus, createApp } from './app.ts'
import { ensureAnvil, ensureDeployed, fundOnFork, makeClients } from './chain.ts'
import { addresses, type Config } from './config.ts'
import { EventHub, RequestStats } from './events.ts'
import { createStack } from './stack.ts'

export async function startServer(cfg: Config, log: (msg: string) => void = console.log) {
  const clients = makeClients(cfg)
  const a = addresses(cfg)
  let anvil: Awaited<ReturnType<typeof ensureAnvil>> | undefined
  if (cfg.mode === 'fork') {
    anvil = await ensureAnvil(cfg, clients)
    log(anvil.started ? `anvil fork started at ${cfg.rpcUrl} (chain ${cfg.chainId})` : `attached to ${cfg.rpcUrl} (chain ${cfg.chainId})`)
    // A fresh fork has none of the channels a previous run stored: start from clean server state.
    if (anvil.started) rmSync(cfg.stateDir, { recursive: true, force: true })
  } else {
    const id = await clients.publicClient.getChainId()
    if (id !== cfg.chainId) throw new Error(`RPC chain id ${id} != ${cfg.chainId}`)
  }

  const deploys = await ensureDeployed(cfg, clients)
  const funding: { label: string; hash: `0x${string}` }[] = []
  if (cfg.mode === 'fork') {
    await clients.rpc('anvil_setBalance', [a.facilitator, toHex(10n ** 21n)])
    if (a.agentAuthorizer) await clients.rpc('anvil_setBalance', [a.agentAuthorizer, toHex(10n ** 20n)])
    if (a.agentPayer) {
      const h = await fundOnFork(clients, cfg.token, a.agentPayer, 10_000_000n)
      if (h) funding.push({ label: 'fund demo payer (tUSD8 owner impersonated, fork only)', hash: h })
    }
  }

  const head = await clients.publicClient.getBlockNumber()
  const stack = await createStack({ cfg, clients, stateDir: cfg.stateDir, watchFromBlock: cfg.mode === 'fork' ? head : undefined })
  for (const d of deploys) stack.txs.add(d.hash, 'deploy', d.label, true)
  for (const f of funding) stack.txs.add(f.hash, 'fund', f.label, true)

  const hub = new EventHub()
  const stats = new RequestStats()
  stack.policy?.log.subscribe(d => hub.send('decision', d))
  stack.txs.subscribe(t => hub.send('tx', t))

  let agent: Agent | undefined
  const app = createApp({ stack, getAgent: () => agent, hub, stats })
  const http = app.listen(cfg.port, cfg.host)
  await new Promise<void>((res, rej) => http.once('listening', res).once('error', rej))
  const url = `http://${cfg.host === '0.0.0.0' ? '127.0.0.1' : cfg.host}:${(http.address() as AddressInfo).port}`

  if (cfg.keys.agentPayer && cfg.keys.agentAuthorizer) {
    agent = createAgent({
      clients, network: cfg.network, settlement: cfg.settlement, token: cfg.token,
      payerKey: cfg.keys.agentPayer, authorizerKey: cfg.keys.agentAuthorizer,
      url: `${url}/api/quote?symbol=QDAY`, stateDir: join(cfg.stateDir, 'agent'), priceMax: cfg.priceMax, minDeposit: cfg.minDeposit,
    })
  }

  await stack.start()
  const timers = [
    setInterval(() => void stack.txs.refresh().catch(() => undefined), 3000),
    setInterval(() => {
      if (hub.size) void buildStatus(stack, stats).then(s => hub.send('status', s), () => undefined)
    }, 2000),
  ]

  log(`Aevum Channels server (${cfg.mode}) on ${url}${cfg.webDist ? ' (web lab at /)' : ''}`)
  log(`  settlement ${cfg.settlement}  collector ${cfg.collector}  token ${cfg.token}`)
  log(`  receiver ${cfg.receiver}  receiverAuthorizer ${a.receiverAuthorizer}  facilitator ${a.facilitator}`)
  if (agent) log(`  demo agent payer ${agent.payer}  payerAuthorizer ${agent.payerAuthorizer}`)
  log(`  withdrawDelay ${cfg.withdrawDelay}s  claim every ${cfg.claimIntervalSecs}s  settle every ${cfg.settleIntervalSecs}s  demo controls ${cfg.demoControls ? (cfg.demoToken ? 'ON (x-demo-token required)' : 'ON') : 'off'}  P3 cap ${cfg.provisionalCap ?? 'off'}`)

  return {
    url, stack, stats, hub, clients,
    get agent() { return agent },
    async close() {
      for (const t of timers) clearInterval(t)
      hub.close()
      await new Promise(r => http.close(r))
      http.closeAllConnections?.()
      await stack.stop()
      if (anvil?.proc && process.env.KEEP_ANVIL !== '1') anvil.proc.kill()
    },
  }
}
