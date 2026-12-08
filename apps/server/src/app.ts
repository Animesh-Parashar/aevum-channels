// SPDX-License-Identifier: Apache-2.0
/** Express app: paid `/api/quote`, lab endpoints, SSE and demo controls (apps/API.md). */
import { createHash, timingSafeEqual } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { decodePaymentRequiredHeader, decodePaymentResponseHeader, decodePaymentSignatureHeader } from '@x402/core/http'
import { paymentMiddleware, setSettlementOverrides } from '@x402/express'
import express, { type Request, type RequestHandler, type Response } from 'express'
import type { Agent } from './agent.ts'
import { warp } from './chain.ts'
import { publicConfig } from './config.ts'
import { overclaim, rollbackClaim } from './demo.ts'
import { EventHub, RequestStats } from './events.ts'
import type { Stack } from './stack.ts'

/** x402 batch-settlement error for a voucher on a channel with a pending withdrawal (upstream `ErrWithdrawalPending`). */
export const ERR_WITHDRAWAL_PENDING = 'invalid_batch_settlement_evm_withdrawal_pending'

/**
 * DEMO_TOKEN guard for `POST /api/demo/*`: requires header `x-demo-token: <token>`, else 403.
 * Both sides are hashed to fixed-length digests and compared with `timingSafeEqual` (constant time,
 * no length leak).
 */
export function demoTokenGuard(token: string): RequestHandler {
  const expected = createHash('sha256').update(token).digest()
  return (req, res, next) => {
    if (req.method !== 'POST') return next()
    const got = createHash('sha256').update(header(req.headers['x-demo-token']) ?? '').digest()
    if (timingSafeEqual(got, expected)) return next()
    res.status(403).json({ ok: false, error: 'demo controls need a valid x-demo-token header' })
  }
}

/** Deterministic "actual usage" charge in [100, 1000] base units for request i. */
export const chargeFor = (i: number) => 100n + BigInt((i * 7919) % 901)

const header = (v: unknown) => (Array.isArray(v) ? v[0] : typeof v === 'string' ? v : undefined)

export function createApp({ stack, getAgent, hub, stats }: { stack: Stack; getAgent: () => Agent | undefined; hub: EventHub; stats: RequestStats }) {
  const { cfg, policy, txs, manager } = stack
  const app = express()
  app.use(express.json())
  app.use((req, res, next) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Allow-Headers', '*')
    res.setHeader('Access-Control-Expose-Headers', 'PAYMENT-REQUIRED, PAYMENT-RESPONSE')
    if (req.method === 'OPTIONS') return void res.sendStatus(204)
    next()
  })

  // ---- request instrumentation for the paid route (before the payment middleware)
  app.use('/api/quote', (req, res, next) => {
    const t0 = performance.now()
    res.on('finish', () => {
      const latencyMs = Math.round((performance.now() - t0) * 100) / 100
      const sig = header(req.headers['payment-signature'])
      let channelId: string | undefined
      let signedCeiling: string | undefined
      try {
        const p = sig ? (decodePaymentSignatureHeader(sig).payload as { voucher?: { channelId?: string; maxClaimableAmount?: string } }) : undefined
        channelId = p?.voucher?.channelId
        signedCeiling = p?.voucher?.maxClaimableAmount
      } catch { /* malformed header: counted, not decoded */ }
      let charged: string | undefined
      let cumulative: string | undefined
      let reason: string | undefined
      try {
        const pr = header(res.getHeader('PAYMENT-RESPONSE'))
        if (pr) {
          const extra = decodePaymentResponseHeader(pr).extra as { chargedAmount?: string; channelState?: { chargedCumulativeAmount?: string } } | undefined
          charged = extra?.chargedAmount
          cumulative = extra?.channelState?.chargedCumulativeAmount
        }
        const reqd = header(res.getHeader('PAYMENT-REQUIRED'))
        if (res.statusCode === 402) reason = (reqd && decodePaymentRequiredHeader(reqd).error) || 'payment_rejected'
      } catch { /* ignore */ }
      stats.record(res.statusCode, latencyMs, !!sig)
      if (!sig) return // the unpaid 402 probe of the x402 handshake is not a payment attempt
      hub.send('request', { at: Date.now(), channelId, status: res.statusCode, charged, cumulative, signedCeiling, latencyMs, ...(reason ? { reason } : {}) })
    })
    next()
  })

  let served = 0
  app.use(
    paymentMiddleware(
      {
        'GET /api/quote': {
          accepts: {
            scheme: 'batch-settlement',
            network: cfg.network,
            payTo: cfg.receiver,
            price: { amount: cfg.priceMax.toString(), asset: cfg.token, extra: { name: 'tUSD8', version: '2' } },
            extra: { minDeposit: cfg.minDeposit.toString() },
          },
          description: 'QDAY quote (max 0.001 tUSD8, billed by usage)',
        },
      },
      stack.resourceServer,
    ),
  )
  app.get('/api/quote', (req, res) => {
    const amount = chargeFor(served++)
    setSettlementOverrides(res, { amount: amount.toString() })
    const symbol = String(req.query.symbol ?? 'QDAY')
    res.json({ symbol, price: 1 + (served % 97) / 1000, charged: amount.toString(), unit: 'tUSD8 base units', at: Date.now() })
  })

  // ---- lab endpoints
  app.get('/api/config', (_req, res) => void res.json(publicConfig(cfg)))
  app.get('/api/status', async (_req, res, next) => {
    try { res.json(await buildStatus(stack, stats)) } catch (e) { next(e) }
  })
  app.get('/api/events', (_req, res) => hub.attach(res))
  app.get('/api/bench', (_req, res) => void res.json(readBench()))

  // ---- demo controls
  if (cfg.demoControls) {
    if (cfg.demoToken) app.use('/api/demo', demoTokenGuard(cfg.demoToken))
    const ok = (res: Response, message: string, extra: Record<string, unknown> = {}) => res.json({ ok: true, message, ...extra })
    const route = (path: string, fn: (req: Request, res: Response) => Promise<unknown>) =>
      app.post(path, (req, res) => {
        fn(req, res).catch((err: unknown) => {
          const error = err instanceof Error ? err.message : String(err)
          policy?.log.add({ type: 'demo.error', level: 'warn', message: `${path}: ${error}` })
          if (!res.headersSent) res.status(400).json({ ok: false, error })
        })
      })
    const needAgent = () => {
      const agent = getAgent()
      if (!agent) throw new Error('built-in agent disabled (set AGENT_PAYER_PRIVATE_KEY and AGENT_AUTHORIZER_PRIVATE_KEY)')
      return agent
    }
    let running: Promise<void> | undefined
    route('/api/demo/agent/run', async (req, res) => {
      const a = needAgent()
      if (running) throw new Error('agent run already in progress')
      const n = Math.max(1, Math.min(5000, Number(req.body?.requests ?? 100)))
      const fresh = await a.ensureOpenChannel()
      running = (async () => {
        let paid = 0
        let rejected = 0
        const reasons = new Set<string>()
        for (let i = 0; i < n; i++) {
          const r = await a.payOnce()
          if (r.status === 200) paid++
          else {
            rejected++
            if (r.reason) reasons.add(r.reason)
          }
        }
        policy?.log.add({
          type: 'run.done', level: rejected ? 'warn' : 'info', channelId: a.channelId,
          message: `agent run done: ${paid} paid, ${rejected} rejected of ${n}${reasons.size ? ` (${[...reasons].join(', ')})` : ''}`,
        })
      })().finally(() => (running = undefined))
      ok(res, `agent started: ${n} requests${fresh ? ' on a fresh channel' : ''}`, { channelId: a.channelId ?? null })
    })
    route('/api/demo/agent/reset-state', async (_req, res) => {
      needAgent().resetState()
      ok(res, 'agent voucher state wiped; next request recovers from the corrective 402')
    })
    route('/api/demo/claim', async (_req, res) => {
      const r = await manager.claim()
      for (const c of r) policy?.recordClaim(c.transaction)
      ok(res, r.length ? `claimed ${r.reduce((s, c) => s + c.vouchers, 0)} vouchers in ${r.length} tx` : 'nothing to claim', { txHash: r[0]?.transaction })
    })
    route('/api/demo/settle', async (_req, res) => {
      const r = await manager.settle()
      if (r.transaction) policy?.recordSettle(r.transaction)
      ok(res, r.transaction ? 'settled' : 'nothing to settle', { txHash: r.transaction || undefined })
    })
    route('/api/demo/withdraw/initiate', async (_req, res) => {
      const a = needAgent()
      const hash = await a.initiateWithdraw()
      txs.add(hash, 'initiateWithdraw', 'agent initiateWithdraw (payerAuthorizer)')
      const r = await stack.clients.publicClient.waitForTransactionReceipt({ hash })
      ok(res, `initiateWithdraw ${r.status}; the withdraw watcher marks the row and claims on its next poll (${cfg.watchIntervalMs} ms)`, { txHash: hash })
    })
    route('/api/demo/agent/stale-voucher', async (_req, res) => {
      const a = needAgent()
      if (running) throw new Error('agent run in progress: wait for it to finish')
      const r = await a.payStaleVoucher()
      const refused = r.status === 402 && r.reason === ERR_WITHDRAWAL_PENDING
      policy?.log.add({
        type: 'withdraw.voucher_refused', level: refused ? 'info' : 'alert', channelId: r.channelId,
        message: refused
          ? `voucher (ceiling ${r.signedCeiling}) on a channel with a pending withdrawal refused: 402 ${r.reason}`
          : `voucher (ceiling ${r.signedCeiling}) on a withdrawing channel was NOT refused as expected: HTTP ${r.status}${r.reason ? ` ${r.reason}` : ''}`,
      })
      res.json({
        ok: refused, status: r.status, reason: r.reason ?? null, channelId: r.channelId,
        message: refused ? 'the server refused the voucher on the withdrawing channel (402)' : `unexpected answer: HTTP ${r.status}`,
        ...(refused ? {} : { error: `expected 402 ${ERR_WITHDRAWAL_PENDING}, got HTTP ${r.status}${r.reason ? ` ${r.reason}` : ''}` }),
        result: { signedCeiling: r.signedCeiling, latencyMs: r.latencyMs },
      })
    })
    route('/api/demo/refund', async (_req, res) => {
      const r = await needAgent().refund()
      if (!r.success) throw new Error(`refund failed: ${r.errorReason ?? 'unknown'} ${r.errorMessage ?? ''}`)
      ok(res, 'cooperative refund done; the next agent run opens a fresh channel', { txHash: r.transaction })
    })
    route('/api/demo/attack/overclaim', async (req, res) => {
      const r = await overclaim(stack, { send: cfg.mode === 'fork' && req.body?.send !== false })
      // ok = the contract refused the over-claim as expected; `error` carries the revert name.
      res.json({ ok: r.ok, message: r.message, error: r.simulatedRevert, txHash: r.txHash, result: r })
    })
    route('/api/demo/deposits/pause', async (req, res) => {
      stack.setDepositsPaused(req.body?.paused !== false)
      ok(res, stack.depositsPaused ? 'new deposits are refused with 402 aevum_deposits_paused' : 'deposits accepted')
    })
    if (cfg.mode === 'fork') {
      route('/api/demo/fork/rollback-claim', async (_req, res) => {
        const r = await rollbackClaim(stack)
        ok(res, r.message, { txHash: r.reclaimTxs[0], result: r })
      })
      route('/api/demo/fork/warp', async (req, res) => {
        const seconds = Math.max(1, Number(req.body?.seconds ?? 7300))
        await warp(stack.clients, seconds)
        await policy?.watcher.checkDeadlines()
        ok(res, `chain time advanced by ${seconds}s`)
      })
    }
  }

  // ---- built web lab (same origin, so the page's relative /api calls hit this server)
  if (cfg.webDist) {
    const index = join(cfg.webDist, 'index.html')
    app.use(express.static(cfg.webDist, { index: 'index.html', maxAge: '1h', setHeaders: (r, p) => p.endsWith('.html') && r.setHeader('Cache-Control', 'no-cache') }))
    app.get(/^\/(?!api(\/|$)).*/, (_req, res) => res.sendFile(index, { headers: { 'Cache-Control': 'no-cache' } }))
  }

  app.use((err: unknown, _req: Request, res: Response, _next: unknown) => {
    res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) })
  })
  return app
}

const BENCH = join(dirname(fileURLToPath(import.meta.url)), '../../../bench/results')
const readJson = (f: string) => (existsSync(join(BENCH, f)) ? JSON.parse(readFileSync(join(BENCH, f), 'utf8')) : null)

/** `/api/bench`: the JSON behind bench/RESULTS.md, as-is (SAMPLE and schema excluded). */
export function readBench() {
  const files = existsSync(BENCH) ? readdirSync(BENCH) : []
  return {
    channel: files.filter(f => /^channel-.*\.json$/.test(f) && !f.includes('SAMPLE') && !f.includes('schema')).sort().map(readJson),
    exact: readJson('exact-fork.json'),
    others: { onchainBaselines: readJson('onchain-baselines.json') },
  }
}

const num = (v: bigint | undefined) => (v === undefined ? 0 : Number(v))

/** `/api/status`: policy status + chain tiers + request stats + on-chain txs. */
export async function buildStatus(stack: Stack, stats: RequestStats) {
  const { policy, tracker, txs, cfg } = stack
  const base = policy
    ? await policy.getStatus()
    : { at: Date.now(), depositsPaused: false, receiver: { receiver: cfg.receiver, token: cfg.token }, channels: [], decisions: [] }
  let chain: Record<string, unknown>
  try {
    const t = await tracker.getChainTiers()
    chain = {
      mode: t.mode, latestBlock: num(t.latestBlock), virtualBatch: num(t.virtualBatch), verifiedBatch: num(t.verifiedBatch),
      finalizedBlock: num(t.finalizedBlock), lagSeconds: { virtual: t.lagSeconds.virtual ?? null, verified: t.lagSeconds.verified ?? null },
    }
  } catch (err) {
    chain = { error: String(err) }
  }
  const channels = base.channels.map(c => ({ ...c, deposited: stack.deposited.get(c.channelId.toLowerCase())?.toString() ?? null }))
  return { ...base, channels, depositsPaused: stack.depositsPaused, provisionalCap: cfg.provisionalCap?.toString() ?? null, chain, requests: stats.snapshot(), onchainTxs: txs.list() }
}

