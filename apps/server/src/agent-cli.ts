#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
/**
 * aevum-agent: standalone paying agent (a separate process from the server, as in a real deployment).
 *
 *   SERVER_URL=http://127.0.0.1:8402 N=20 node src/agent-cli.ts            # fork defaults
 *   MODE=testnet AGENT_PAYER_PRIVATE_KEY=… AGENT_AUTHORIZER_PRIVATE_KEY=… SERVER_URL=… node src/agent-cli.ts
 *
 * Contract addresses come from local config (env or the CREATE2 defaults), never from the server, so a
 * server cannot redirect the agent's deposit authorization; /api/config is only cross-checked.
 */
import { join } from 'node:path'
import { registerBatchSettlementDeployment } from '@x402/evm/batch-settlement'
import type { Hex } from 'viem'
import { createAgent } from './agent.ts'
import { fundOnFork, makeClients } from './chain.ts'
import { ANVIL_KEYS, DEFAULT_COLLECTOR, DEFAULT_SETTLEMENT, FORK_CHAIN_ID, isDevKey, TESTNET_CHAIN_ID, TESTNET_RPC, TUSD8 } from './config.ts'
import { percentile } from './events.ts'

/** anvil dev accounts #6/#7: distinct from the server's built-in demo agent. */
const FORK_PAYER = '0x92db14e403b83dfe3df233f83dfa3a0d7096f21ca9b0d6d6b8d88b2b4ec1564e' as const
const FORK_AUTHORIZER = '0x4bbbf85ce3377467afe5d46f804f221813b2bb87f24d81f60f1fcdbf7cbf4356' as const

async function main() {
  const env = process.env
  const fork = (env.MODE ?? 'fork') === 'fork'
  const chainId = fork ? FORK_CHAIN_ID : TESTNET_CHAIN_ID
  const network = `eip155:${chainId}` as const
  const serverUrl = (env.SERVER_URL ?? 'http://127.0.0.1:8402').replace(/\/$/, '')
  const n = Number(env.N ?? process.argv[2] ?? 20)
  const payerKey = (env.AGENT_PAYER_PRIVATE_KEY || (fork ? FORK_PAYER : '')) as Hex
  const authorizerKey = (env.AGENT_AUTHORIZER_PRIVATE_KEY || (fork ? FORK_AUTHORIZER : '')) as Hex
  if (!payerKey || !authorizerKey) throw new Error('set AGENT_PAYER_PRIVATE_KEY and AGENT_AUTHORIZER_PRIVATE_KEY')
  if (!fork && (isDevKey(payerKey) || isDevKey(authorizerKey))) throw new Error('refusing a public anvil/hardhat dev key on testnet')
  if (authorizerKey.toLowerCase() === ANVIL_KEYS.server && fork) throw new Error('agent key must differ from the server key')

  const settlement = (env.SETTLEMENT_ADDRESS ?? DEFAULT_SETTLEMENT) as Hex
  const collector = (env.COLLECTOR_ADDRESS ?? DEFAULT_COLLECTOR) as Hex
  const token = (env.TOKEN_ADDRESS ?? TUSD8) as Hex
  const rpcUrl = env.RPC_URL || (fork ? 'http://127.0.0.1:8555' : TESTNET_RPC)
  registerBatchSettlementDeployment(network, { settlement, erc3009DepositCollector: collector })

  const remote = (await (await fetch(`${serverUrl}/api/config`)).json()) as { chainId: number; contracts: { settlement: string } }
  if (remote.chainId !== chainId || remote.contracts.settlement.toLowerCase() !== settlement.toLowerCase()) {
    throw new Error(`server config (chain ${remote.chainId}, settlement ${remote.contracts.settlement}) does not match local (chain ${chainId}, ${settlement})`)
  }

  const clients = makeClients({ chainId, rpcUrl, mode: fork ? 'fork' : 'testnet' })
  const agent = createAgent({
    clients, network, settlement, token, payerKey, authorizerKey,
    url: `${serverUrl}/api/quote?symbol=QDAY`,
    stateDir: env.AGENT_STATE_DIR ?? join(process.cwd(), '.aevum-state', `agent-cli-${fork ? 'fork' : 'testnet'}`),
    priceMax: 1000n, minDeposit: BigInt(env.MIN_DEPOSIT ?? 1_000_000),
  })
  if (fork) await fundOnFork(clients, token, agent.payer, 10_000_000n)
  await agent.ensureOpenChannel()
  console.log(`agent payer ${agent.payer}  payerAuthorizer ${agent.payerAuthorizer}  → ${serverUrl} (${network}), ${n} requests`)

  const lat: number[] = []
  let paid = 0
  let spent = 0n
  const t0 = Date.now()
  for (let i = 0; i < n; i++) {
    const r = await agent.payOnce()
    if (r.status === 200) {
      paid++
      lat.push(r.latencyMs)
      spent += BigInt(r.charged ?? 0)
    }
    console.log(`#${String(i + 1).padStart(4)}  ${r.status}  charge ${(r.charged ?? '-').padStart(5)}  cumulative ${(r.cumulative ?? '-').padStart(8)}  ${r.latencyMs.toFixed(1).padStart(7)} ms${r.reason ? `  ${r.reason}` : ''}`)
  }
  const s = [...lat].sort((a, b) => a - b)
  console.log(JSON.stringify({
    requests: n, paid, rejected: n - paid, channelId: agent.channelId, spentBaseUnits: spent.toString(),
    latencyMs: { p50: percentile(s, 50), p95: percentile(s, 95), max: s.length ? Math.round(s[s.length - 1] * 100) / 100 : 0, scope: 'client-side incl. 402 probe' },
    wallClockMs: Date.now() - t0,
  }, null, 2))
  if (paid < n) process.exitCode = 2
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err)
  process.exit(1)
})
