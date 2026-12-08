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
})
