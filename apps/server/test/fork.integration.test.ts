// SPDX-License-Identifier: Apache-2.0
/**
 * Boots the server in fork mode against its own anvil fork (port 8557) and runs 50 paid requests,
 * then claim + settle. Skipped when anvil or the contract artifacts are unavailable, or SKIP_FORK=1.
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { balanceOf } from '../src/chain.ts'
import { loadConfig } from '../src/config.ts'
import { readChannel } from '../src/demo.ts'
import { startServer } from '../src/server.ts'

const foundry = [join(process.env.HOME ?? '', '.config/.foundry/bin'), join(process.env.HOME ?? '', '.foundry/bin')]
function hasAnvil() {
  try {
    execFileSync('anvil', ['--version'], { stdio: 'ignore', env: { ...process.env, PATH: `${process.env.PATH}:${foundry.join(':')}` } })
    return true
  } catch { return false }
}
const artifacts = existsSync(join(__dirname, '../../../contracts/out/x402BatchSettlement.sol/x402BatchSettlement.json'))
const enabled = process.env.SKIP_FORK !== '1' && artifacts && hasAnvil()

describe.skipIf(!enabled)('fork integration: 50 paid requests + claim + settle', () => {
  let server: Awaited<ReturnType<typeof startServer>>
  const stateDir = mkdtempSync(join(tmpdir(), 'aevum-server-test-'))

  beforeAll(async () => {
    const cfg = loadConfig({ MODE: 'fork', RPC_URL: 'http://127.0.0.1:8557', PORT: '0', STATE_DIR: stateDir, DEMO_CONTROLS: '1', CLAIM_INTERVAL_SECS: '3600', SETTLE_INTERVAL_SECS: '3600', RECEIVER_ADDRESS: '0x000000000000000000000000000000000000dEaD' })
    server = await startServer(cfg, () => undefined)
  }, 120_000)

  afterAll(async () => {
    await server?.close()
    rmSync(stateDir, { recursive: true, force: true })
  })

  it('serves, claims and settles', async () => {
    const { stack, agent, url } = server
    const { cfg, clients } = stack
    const before = await balanceOf(clients, cfg.token, cfg.receiver)
    let charged = 0n
    for (let i = 0; i < 50; i++) {
      const r = await agent!.payOnce()
      expect(r.status, r.reason).toBe(200)
      charged += BigInt(r.charged!)
    }
    const status = await (await fetch(`${url}/api/status`)).json()
    expect(status.requests).toMatchObject({ total: 50, paid: 50, rejected: 0 })
    expect(status.channels[0].accepted).toBe(charged.toString())
    expect(status.chain.latestBlock).toBeGreaterThan(0)

    const claim = await (await fetch(`${url}/api/demo/claim`, { method: 'POST' })).json()
    expect(claim.ok).toBe(true)
    expect(claim.txHash).toMatch(/^0x/)
    const settle = await (await fetch(`${url}/api/demo/settle`, { method: 'POST' })).json()
    expect(settle.txHash).toMatch(/^0x/)

    const ch = await readChannel(stack, agent!.channelId!)
    expect(ch.totalClaimed).toBe(charged)
    expect((await balanceOf(clients, cfg.token, cfg.receiver)) - before).toBe(charged)

    await stack.txs.refresh()
    const kinds = stack.txs.list().filter(t => !t.prestaged).map(t => t.kind)
    expect(kinds).toEqual(expect.arrayContaining(['deposit', 'claim', 'settle']))
    expect(stack.txs.list().every(t => t.prestaged || BigInt(t.gasUsed) > 0n)).toBe(true)
    await stack.policy!.reconciler.poll()
    expect(stack.policy!.journal.all().map(e => e.state)).not.toContain('SENT')
  }, 180_000)

  it('refuses a voucher on a channel with a pending withdrawal (stale-voucher demo)', async () => {
    const { stack, agent, url, hub } = server
    // A few more paid requests so there is accepted-but-unclaimed value, then the agent withdraws.
    for (let i = 0; i < 3; i++) expect((await agent!.payOnce()).status).toBe(200)
    const channelId = agent!.channelId!
    const init = await (await fetch(`${url}/api/demo/withdraw/initiate`, { method: 'POST' })).json()
    expect(init.ok, init.error).toBe(true)
    await stack.policy!.watcher.poll() // marks the row withdraw-pending (and claims)
    expect((await stack.storage.get(channelId))?.withdrawRequestedAt).toBeGreaterThan(0)

    const events: string[] = []
    const send = hub.send.bind(hub)
    hub.send = (type, data) => {
      const d = data as { type?: string; reason?: string }
      events.push(`${type}:${d.type ?? d.reason ?? ''}`)
      send(type, data)
    }
    const txsBefore = new Set(stack.txs.list().map(t => t.hash))
    const balanceBefore = (await readChannel(stack, channelId)).balance
    try {
      const r = await (await fetch(`${url}/api/demo/agent/stale-voucher`, { method: 'POST' })).json()
      expect(r).toMatchObject({ ok: true, status: 402, reason: 'invalid_batch_settlement_evm_withdrawal_pending', channelId })
    } finally {
      hub.send = send
    }
    expect(events).toContain('request:invalid_batch_settlement_evm_withdrawal_pending')
    expect(events).toContain('decision:withdraw.voucher_refused')
    // The refused voucher itself causes no on-chain transaction (no deposit, escrow unchanged).
    expect(stack.txs.list().filter(t => !txsBefore.has(t.hash)).map(t => t.kind)).not.toContain('deposit')
    expect((await readChannel(stack, channelId)).balance).toBe(balanceBefore)
  }, 120_000)
})
