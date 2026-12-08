// SPDX-License-Identifier: Apache-2.0
// Generates src/mock/fixture.json: a scripted, deterministic replay of the demo server's
// API (apps/API.md) for developing the lab UI without a backend (open the app with ?mock=1).
// Every value in it is invented and is shown on screen under a "MOCK DATA" label.
// Run: node apps/web/scripts/make-fixture.mjs
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const hex = (seed, bytes = 32) => '0x' + createHash('sha256').update(String(seed)).digest('hex').slice(0, bytes * 2)
let rnd = 42
const rand = () => ((rnd = (rnd * 1103515245 + 12345) % 2 ** 31) / 2 ** 31)

const payer = hex('payer', 20)
const receiver = hex('receiver', 20)
const channelId = hex('channel-1')
const DEPOSIT = 1_000_000n // 1 tUSD8
const MAX_PRICE = 1000n

const st = {
  depositsPaused: false,
  receiver: { receiver, token: hex('token', 20), claimed: '0', settled: '0' },
  channels: [],
  decisions: [],
  chain: { latestBlock: 5_216_900, virtualBatch: 41_200, verifiedBatch: 41_180, finalizedBlock: 5_216_120, lagSeconds: { virtual: 1_740, verified: 5_100 } },
  requests: { total: 0, paid: 0, rejected: 0, p50ms: null, p95ms: null },
  onchainTxs: [],
}
const latencies = []
let ch // the channel row view
let block = st.chain.latestBlock

const snap = () => {
  const s = structuredClone(st)
  s.at = 0 // replaced with Date.now() by the replayer
  return s
}
const pct = (p) => {
  if (!latencies.length) return null
  const s = [...latencies].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}
const recalc = () => {
  if (!ch) return
  const acc = BigInt(ch.accepted)
  const nn = (x) => (x > 0n ? x : 0n)
  ch.atRisk = nn(acc - BigInt(ch.claimed.virtual)).toString()
  ch.outstanding = nn(acc - BigInt(ch.claimed.trusted)).toString()
  st.requests.p50ms = pct(50)
  st.requests.p95ms = pct(95)
}
const decision = (type, level, message, extra = {}) => {
  const d = { at: 0, type, level, message, ...extra }
  st.decisions.push(d)
  return { type: 'decision', data: d }
}
const tx = (kind, seed, gasUsed, tier = 'trusted') => {
  block += 3
  const t = { hash: hex(seed), kind, gasUsed: String(gasUsed), tier, block }
  st.onchainTxs.push(t)
  if (ch) ch.txs.push({ hash: t.hash, kind, state: tier.toUpperCase(), blockNumber: String(block), updatedAt: 0 })
  st.chain.latestBlock = block
  return { type: 'tx', data: { ...t } }
}
const retier = (hash, tier, after) => {
  const t = st.onchainTxs.find((x) => x.hash === hash)
  t.tier = tier
  const j = ch?.txs.find((x) => x.hash === hash)
  if (j) j.state = tier.toUpperCase()
  return { after, type: 'tx', data: { ...t } }
}
const ev = (after, e) => ({ after, ...e })

// ---- agent/run: open channel (deposit), one 402 then 300 paid requests ----
const run = []
run.push(ev(200, { type: 'request', data: { at: 0, status: 402, latencyMs: 4, reason: 'payment required: no voucher attached (first contact)' } }))
st.requests.total++
st.requests.rejected++
const dep = tx('deposit', 'deposit-1', 118_437)
ch = {
  channelId,
  payer,
  accepted: '0',
  signedCeiling: '0',
  escrow: DEPOSIT.toString(),
  deposited: DEPOSIT.toString(),
  claimed: { trusted: '0', virtual: '0', verified: '0' },
  atRisk: '0',
  outstanding: '0',
  withdrawal: { pending: false },
  unbacked: false,
  txs: [],
}
ch.txs.push({ hash: dep.data.hash, kind: 'deposit', state: 'TRUSTED', blockNumber: String(dep.data.block), updatedAt: 0 })
st.channels.push(ch)
run.push(ev(400, dep))
run.push(ev(10, decision('deposit.recorded', 'info', 'Channel opened: deposit of 1.000000 tUSD8 recorded in the journal (trusted).', { channelId, txHash: dep.data.hash })))
run.push(ev(10, { type: 'status', data: snap() }))
let cumulative = 0n
for (let i = 1; i <= 300; i++) {
  const charged = 100n + BigInt(Math.floor(rand() * 901))
  cumulative += charged
  const ceiling = BigInt(ch.accepted) + MAX_PRICE // voucher signs up to previous charged + max price
  ch.accepted = cumulative.toString()
  ch.signedCeiling = ceiling.toString()
  const latencyMs = 6 + Math.floor(rand() * 14) + (i === 1 ? 30 : 0)
  latencies.push(latencyMs)
  st.requests.total++
  st.requests.paid++
  recalc()
  run.push(ev(25, { type: 'request', data: { at: 0, channelId, status: 200, charged: charged.toString(), cumulative: cumulative.toString(), signedCeiling: ceiling.toString(), latencyMs } }))
  if (i % 50 === 0) run.push(ev(0, { type: 'status', data: snap() }))
}
run.push(ev(10, decision('run.done', 'info', 'agent run done: 300 paid, 0 rejected of 300', { channelId })))
run.push(retier(dep.data.hash, 'virtual', 300))
run.push(ev(0, { type: 'status', data: snap() }))

// ---- claim: one claim tx covering all 300 vouchers, then tier progression ----
const claim = []
const c1 = tx('claim', 'claim-1', 74_912)
ch.claimed.trusted = ch.accepted
recalc()
st.receiver.claimed = ch.accepted
claim.push(ev(600, c1))
claim.push(ev(10, decision('claim.recorded', 'info', `Claim sent for ${ch.accepted} base units (300 vouchers in one transaction). Tracking it through trusted → virtual → verified.`, { channelId, txHash: c1.data.hash })))
claim.push(ev(0, { type: 'status', data: snap() }))
claim.push(retier(c1.data.hash, 'virtual', 2500))
ch.claimed.virtual = ch.claimed.trusted
recalc()
claim.push(ev(0, { type: 'status', data: snap() }))
claim.push(retier(c1.data.hash, 'verified', 3000))
ch.claimed.verified = ch.claimed.virtual
recalc()
claim.push(ev(0, { type: 'status', data: snap() }))

// ---- settle ----
const settle = []
const s1 = tx('settle', 'settle-1', 52_301)
st.receiver.settled = st.receiver.claimed
settle.push(ev(600, s1))
settle.push(ev(10, decision('settle.recorded', 'info', `Settled ${st.receiver.settled} base units to the receiver.`, { txHash: s1.data.hash })))
settle.push(ev(0, { type: 'status', data: snap() }))

// ---- attack/overclaim ----
const overclaim = []
overclaim.push(ev(500, decision('attack.overclaim', 'alert', 'Over-claim rejected by the contract: execution reverted: ClaimExceedsCeiling(claimed 301000, ceiling 300412). No funds moved.', { channelId })))

// ---- fork/rollback-claim: a fresh claim is rolled back, row lowered, re-claimed ----
const rollback = []
const extra = 41_000n
ch.accepted = (BigInt(ch.accepted) + extra).toString()
ch.signedCeiling = (BigInt(ch.accepted) + MAX_PRICE).toString()
recalc()
rollback.push(ev(100, { type: 'status', data: snap() }))
const rb = tx('claim', 'claim-rolled-back', 74_880)
ch.claimed.trusted = ch.accepted
recalc()
rollback.push(ev(400, rb))
rollback.push(ev(0, { type: 'status', data: snap() }))
rollback.push(ev(1500, decision('claim.rolled_back', 'warn', 'Claim transaction is no longer in the canonical chain (evm_revert). Trusted state rolled back.', { channelId, txHash: rb.data.hash })))
st.onchainTxs.find((t) => t.hash === rb.data.hash).tier = 'rolled_back'
ch.txs.find((t) => t.hash === rb.data.hash).state = 'ROLLED_BACK'
ch.claimed.trusted = ch.claimed.virtual
recalc()
rollback.push(ev(10, decision('row.lowered', 'warn', `Channel row lowered: totalClaimed back to ${ch.claimed.trusted} (on-chain value).`, { channelId })))
rollback.push(ev(0, { type: 'tx', data: { ...st.onchainTxs.find((t) => t.hash === rb.data.hash) } }))
rollback.push(ev(0, { type: 'status', data: snap() }))
const rc = tx('claim', 'claim-reclaim', 74_880)
ch.claimed.trusted = ch.accepted
recalc()
rollback.push(ev(800, decision('claim.triggered', 'info', 'Re-claiming the rolled-back vouchers.', { channelId })))
rollback.push(ev(400, rc))
rollback.push(ev(0, { type: 'status', data: snap() }))

// ---- withdraw/initiate: watcher sees it, claims immediately, refuses new vouchers ----
const withdraw = []
const wi = tx('initiateWithdraw', 'withdraw-1', 48_210)
ch.withdrawal = { pending: true, finalizeAfter: 0 } // replayer sets now + withdrawDelay
withdraw.push(ev(500, wi))
withdraw.push(ev(800, decision('withdraw.detected', 'warn', 'WithdrawInitiated seen for this channel. Claiming everything accepted now and refusing new vouchers.', { channelId, txHash: wi.data.hash })))
withdraw.push(ev(10, decision('claim.triggered', 'info', 'Immediate claim triggered by the withdrawal watcher.', { channelId })))
withdraw.push(ev(0, { type: 'status', data: snap() }))
for (let i = 0; i < 3; i++) {
  st.requests.total++
  st.requests.rejected++
  withdraw.push(ev(300, { type: 'request', data: { at: 0, channelId, status: 402, latencyMs: 3, reason: 'channel withdrawal pending: new vouchers refused' } }))
}
withdraw.push(ev(0, { type: 'status', data: snap() }))

// ---- agent/stale-voucher: one deliberate voucher on the withdrawing channel, refused with 402 ----
const WD_PENDING = 'invalid_batch_settlement_evm_withdrawal_pending'
const staleVoucher = [
  ev(200, { type: 'request', data: { at: 0, channelId, status: 402, signedCeiling: '216741', latencyMs: 4.1, reason: WD_PENDING } }),
  ev(10, decision('withdraw.voucher_refused', 'info', `voucher (ceiling 216741) on a channel with a pending withdrawal refused: 402 ${WD_PENDING}`, { channelId })),
]

// ---- refund ----
const refund = []
const rf = tx('refund', 'refund-1', 55_604)
refund.push(ev(600, rf))
refund.push(ev(10, decision('withdraw.closed', 'info', 'Channel refunded cooperatively; remaining escrow returned to the payer.', { channelId, txHash: rf.data.hash })))
ch.escrow = ch.claimed.trusted
ch.withdrawal = { pending: false }
recalc()
refund.push(ev(0, { type: 'status', data: snap() }))

const initial = {
  at: 0,
  depositsPaused: false,
  receiver: { receiver, token: st.receiver.token, claimed: '0', settled: '0' },
  channels: [],
  decisions: [{ at: 0, type: 'boot', level: 'info', message: 'Settlement policy started; journal empty, nothing to reconcile.' }],
  chain: { latestBlock: 5_216_900, virtualBatch: 41_200, verifiedBatch: 41_180, finalizedBlock: 5_216_120, lagSeconds: { virtual: 1_740, verified: 5_100 } },
  requests: { total: 0, paid: 0, rejected: 0 },
  onchainTxs: [{ hash: hex('exact-baseline-1'), kind: 'exact-baseline', gasUsed: '103210', tier: 'verified', block: 5_216_485, prestaged: true }, { hash: hex('exact-baseline-2'), kind: 'exact-baseline', gasUsed: '86110', tier: 'verified', block: 5_216_490, prestaged: true }],
}
st.onchainTxs.unshift(...initial.onchainTxs)
// keep baselines in every later snapshot too
for (const script of [run, claim, settle, rollback, withdraw, refund]) for (const e of script) if (e.type === 'status' && !e.data.onchainTxs.some((t) => t.kind === 'exact-baseline')) e.data.onchainTxs.unshift(...initial.onchainTxs)
st.decisions.unshift(initial.decisions[0])

const fixture = {
  _comment: 'MOCK DATA. Generated by scripts/make-fixture.mjs. Every value is invented for UI development; nothing here was measured.',
  config: {
    network: 'eip155:44005',
    chainId: 44005,
    mode: 'fork',
    rpcUrl: 'http://localhost:8560',
    explorer: 'https://explorer-test.qday.info',
    contracts: { settlement: hex('settlement', 20), collector: hex('collector', 20), token: st.receiver.token },
    receiver,
    receiverAuthorizer: hex('authorizer', 20),
    facilitator: hex('facilitator', 20),
    price: { max: '1000', decimals: 6, symbol: 'tUSD8' },
    policy: { withdrawDelay: 7200, claimIntervalSecs: 60, settleIntervalSecs: 300 },
  },
  status: initial,
  quote402: {
    status: 402,
    paymentRequired: { x402Version: 2, error: 'Payment required', accepts: [{ scheme: 'batch-settlement', network: 'eip155:44005', amount: '1000', asset: st.receiver.token, payTo: receiver }] },
  },
  scripts: {
    'agent/run': { response: { ok: true, message: 'Agent started: 300 paid requests (MOCK).' }, events: run },
    'agent/reset-state': { response: { ok: true, message: 'Agent voucher state wiped; the next request recovers the cumulative amount from the server (MOCK).' }, events: [ev(300, decision('agent.reset', 'info', 'Agent local voucher state wiped; it resynchronises from the server on the next request.', { channelId }))] },
    claim: { response: { ok: true, txHash: c1.data.hash, message: 'Claim submitted (MOCK).' }, events: claim },
    settle: { response: { ok: true, txHash: s1.data.hash, message: 'Settle submitted (MOCK).' }, events: settle },
    'attack/overclaim': {
      response: { ok: true, error: 'ClaimExceedsCeiling', message: 'over-claim refused by the contract: ClaimExceedsCeiling (MOCK)', result: { signedCeiling: '301000', attemptedTotalClaimed: '302000', simulatedRevert: 'ClaimExceedsCeiling' } },
      events: overclaim,
    },
    'deposits/pause': { response: { ok: true, message: 'new deposits are refused with 402 aevum_deposits_paused (MOCK)' }, events: [ev(200, decision('deposits.paused', 'warn', 'operator paused new deposits (MOCK)'))] },
    'fork/rollback-claim': { response: { ok: true, message: 'Snapshot → claim → revert done; watch the reconciler (MOCK).' }, events: rollback },
    'fork/warp': { response: { ok: true, message: 'Fork time advanced by 7300 s (MOCK).' }, events: [] },
    'withdraw/initiate': { response: { ok: true, txHash: wi.data.hash, message: 'initiateWithdraw sent (MOCK).' }, events: withdraw },
    'agent/stale-voucher': {
      response: { ok: true, status: 402, reason: WD_PENDING, channelId, message: 'the server refused the voucher on the withdrawing channel (402) (MOCK)', result: { signedCeiling: '216741', latencyMs: 4.1 } },
      events: staleVoucher,
    },
    refund: { response: { ok: true, txHash: rf.data.hash, message: 'Refund sent (MOCK).' }, events: refund },
  },
}

const out = fileURLToPath(new URL('../src/mock/fixture.json', import.meta.url))
writeFileSync(out, JSON.stringify(fixture) + '\n')
console.log('wrote', out)
