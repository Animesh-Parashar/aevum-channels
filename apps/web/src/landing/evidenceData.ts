// SPDX-License-Identifier: Apache-2.0
/**
 * Every number the landing sections show is derived here from the committed measurement files.
 * Nothing numeric is typed in by hand except the N values of the comparison (1, 10, 100, 1000).
 * Model: the same one as bench/compute.ts (the generator of bench/RESULTS.md).
 */
import testnetRun from '../../../../bench/results/channel-testnet-lifecycle.json'
import forkRun from '../../../../bench/results/channel-fork-lifecycle.json'
import exactFork from '../../../../bench/results/exact-fork.json'
import finality from '../../../../bench/results/testnet-finality.json'
import deployment from '../../../../deployments/aevum-testnet.json'

/** R = Aevum testnet receipt · F = receipt on an anvil fork of Aevum · X = arithmetic over R/F values. */
export type Source = 'R' | 'F' | 'X'

export const SOURCE_LABEL: Record<Source, string> = {
  R: 'testnet-measured',
  F: 'fork-measured',
  X: 'extrapolated',
}

export const SOURCE_TITLE: Record<Source, string> = {
  R: 'gasUsed read from a receipt on QDay Aevum testnet (chain 44005)',
  F: 'gasUsed read from a receipt on a local anvil fork of Aevum testnet (Shanghai rules)',
  X: 'linear arithmetic over measured per-transaction gas; not a receipt',
}

export const NS = [1, 10, 100, 1000] as const

const labelToSource = (l: string): Source => (l === 'testnet-receipt' ? 'R' : l === 'fork-measured' ? 'F' : 'X')

// ---------------------------------------------------------------- exact ----

/** x402 `exact`: one transferWithAuthorization per paid request. First to a fresh payee, then repeat. */
export const exact = {
  first: exactFork.summary.first_payment_fresh_payee.median,
  subsequent: exactFork.summary.subsequent_payment_same_payee.median,
  firstN: exactFork.summary.first_payment_fresh_payee.n,
  subsequentN: exactFork.summary.subsequent_payment_same_payee.n,
  forkBlock: exactFork.method.measuredOn.forkBlock,
  source: labelToSource(exactFork.label),
}

export function exactGas(n: number): number {
  return exact.first + (n - 1) * exact.subsequent
}
/** Only N = 1 is a measured median; every other N is first + (N−1) × subsequent. */
export function exactSource(n: number): Source {
  return n === 1 ? exact.source : 'X'
}

// -------------------------------------------------------------- channel ----

interface Step { gasUsed: number; txCount: number; label: string; txHashes?: string[] }
interface Run {
  label: string
  measuredAtN: number[]
  includeRefundInLifecycle: boolean
  lockedCapital: { depositBaseUnits: string; pricePerRequestBaseUnits: string; decimals: number }
  steps: { deposit: Step; topUp?: Step; claim: Step; settle: Step; refundOrWithdraw?: Step }
}

function lifecycle(run: Run) {
  const s = run.steps
  const fixed = [s.deposit, s.claim, s.settle, ...(run.includeRefundInLifecycle && s.refundOrWithdraw ? [s.refundOrWithdraw] : [])]
  const fixedGas = fixed.reduce((a, x) => a + x.gasUsed, 0)
  const fixedTx = fixed.reduce((a, x) => a + x.txCount, 0)
  const deposit = BigInt(run.lockedCapital.depositBaseUnits)
  const price = BigInt(run.lockedCapital.pricePerRequestBaseUnits)
  const base = labelToSource(run.label)
  const point = (n: number) => {
    const need = price * BigInt(n)
    const topUps = Math.max(0, Number((need + deposit - 1n) / deposit) - 1)
    const measured = run.measuredAtN.includes(n) && topUps === 0
    return {
      gas: fixedGas + topUps * (s.topUp?.gasUsed ?? 0),
      txs: fixedTx + topUps * (s.topUp?.txCount ?? 1),
      topUps,
      source: (measured ? base : 'X') as Source,
    }
  }
  let breakEven = 0
  for (let n = 1; n <= 100_000; n++) if (point(n).gas <= exactGas(n)) { breakEven = n; break }
  return { fixedGas, fixedTx, point, breakEven, base, measuredAtN: run.measuredAtN }
}

/** Testnet run: deposit + claim + settle (refund not part of that run). */
export const channel = lifecycle(testnetRun as Run)
/** Fork run: deposit + claim + settle + cooperative refund. */
export const forkChannel = lifecycle(forkRun as Run)

export interface ComparisonRow {
  n: number
  channelGas: number
  channelTxs: number
  channelSource: Source
  exactGas: number
  exactTxs: number
  exactSource: Source
  ratio: number
}

export const comparison: ComparisonRow[] = NS.map((n) => {
  const c = channel.point(n)
  const e = exactGas(n)
  return { n, channelGas: c.gas, channelTxs: c.txs, channelSource: c.source, exactGas: e, exactTxs: n, exactSource: exactSource(n), ratio: c.gas / e }
})

/** The real testnet run itself: N = measuredAtN[0], total = sum of receipts. */
export const measuredRun = (() => {
  const n = testnetRun.measuredAtN[0]
  const p = channel.point(n)
  return { n, gas: p.gas, txs: p.txs, source: p.source, exactGas: exactGas(n) }
})()

// ------------------------------------------------------------- receipts ----

export interface Receipt {
  key: string
  kind: string
  fn: string
  gasUsed: number
  hash: string
  meaning: string
  note?: string
  group: 'deploy' | 'lifecycle' | 'withdrawal'
}

const t = testnetRun.steps
const rel = testnetRun.related
const dep = deployment.contracts

export const receipts: Receipt[] = [
  {
    key: 'deploy-settlement',
    kind: 'Deploy',
    fn: 'x402BatchSettlement (CREATE2)',
    gasUsed: dep.x402BatchSettlement.gasUsed,
    hash: dep.x402BatchSettlement.deployTx,
    meaning: 'The channel contract, built for Shanghai and placed at a deterministic address.',
    group: 'deploy',
  },
  {
    key: 'deploy-collector',
    kind: 'Deploy',
    fn: 'ERC3009DepositCollector',
    gasUsed: dep.ERC3009DepositCollector.gasUsed,
    hash: dep.ERC3009DepositCollector.deployTx,
    meaning: 'Lets the agent fund a channel with a gasless ERC-3009 signature.',
    group: 'deploy',
  },
  {
    key: 'deposit',
    kind: 'Deposit',
    fn: 'deposit via collector',
    gasUsed: t.deposit.gasUsed,
    hash: t.deposit.txHashes[0],
    meaning: 'The agent locks tUSD8 in the channel once, before any request.',
    group: 'lifecycle',
  },
  {
    key: 'claim',
    kind: 'Claim',
    fn: 'claimWithSignature',
    gasUsed: t.claim.gasUsed,
    hash: t.claim.txHashes[0],
    meaning: `One transaction redeems the latest voucher, covering all ${testnetRun.measuredAtN[0]} paid requests.`,
    group: 'lifecycle',
  },
  {
    key: 'settle',
    kind: 'Settle',
    fn: 'settle',
    gasUsed: t.settle.gasUsed,
    hash: t.settle.txHashes[0],
    meaning: 'Moves the claimed amount out of escrow to the receiver.',
    group: 'lifecycle',
  },
  {
    key: 'initiate-withdraw',
    kind: 'Withdraw start',
    fn: 'initiateWithdraw',
    gasUsed: rel.initiateWithdraw.gasUsed,
    hash: rel.initiateWithdraw.txHash,
    meaning: 'The agent starts a timed withdrawal of its unspent balance.',
    group: 'withdrawal',
  },
  {
    key: 'watcher-claim',
    kind: 'Watcher claim',
    fn: 'claimWithSignature',
    gasUsed: rel.claimTriggeredByWithdrawWatcher.gasUsed,
    hash: rel.claimTriggeredByWithdrawWatcher.txHash,
    meaning: 'The server saw the withdrawal, stopped accepting vouchers and claimed what it was owed.',
    note: rel.claimTriggeredByWithdrawWatcher.note,
    group: 'withdrawal',
  },
  {
    key: 'finalize-withdraw',
    kind: 'Withdraw final',
    fn: 'finalizeWithdraw',
    gasUsed: rel.finalizeWithdraw.gasUsed,
    hash: rel.finalizeWithdraw.txHash,
    meaning: 'After the delay the payer received only the unclaimed remainder.',
    note: rel.finalizeWithdraw.note,
    group: 'withdrawal',
  },
]

// ------------------------------------------------------------ highlights ----

/** Parsed from the recorded simulation string, not typed in. */
export const overclaim = (() => {
  const s = rel.overclaimSimulation
  const m = /totalClaimed (\d+) > signed ceiling (\d+).*?with (\w+)/.exec(s)
  return {
    text: s,
    attempted: m ? Number(m[1]) : undefined,
    ceiling: m ? Number(m[2]) : undefined,
    error: m ? m[3] : undefined,
    broadcast: !/not broadcast/.test(s),
  }
})()

export const voucherStats = {
  requests: testnetRun.measuredAtN[0],
  onchainGasPerVoucher: testnetRun.voucher.onchainGasPerVoucher,
  signatureBytes: testnetRun.voucher.signatureBytes,
  p50: testnetRun.voucher.verifyLatencyMs.p50,
  p95: testnetRun.voucher.verifyLatencyMs.p95,
  latencyN: testnetRun.voucher.verifyLatencyMs.n,
  latencyMethod: testnetRun.voucher.verifyLatencyMs.method,
  txsDuringRequests: 0 as const, // stated in the run description: "0 on-chain txs during the requests"
  description: testnetRun.description,
}

// -------------------------------------------------------------- finality ----

const claimFinality = finality.transactions.find((x) => x.kind === 'claimWithSignature') ?? finality.transactions[0]
const minutesBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60_000
const trustedMatch = /trusted ~([\d.]+) s/.exec(finality.summary)

export const finalityObserved = {
  txHash: claimFinality.txHash,
  block: claimFinality.block,
  batch: claimFinality.batch,
  minedAt: claimFinality.minedAt,
  trustedSecs: trustedMatch ? Number(trustedMatch[1]) : undefined,
  /** Upper bounds: the tracker polled every 30 s. */
  virtualMin: Math.round(minutesBetween(claimFinality.minedAt, claimFinality.virtualObservedBy) * 10) / 10,
  verifiedMin: Math.round(minutesBetween(claimFinality.minedAt, claimFinality.verifiedObservedBy) * 10) / 10,
  method: finality.method,
}

export const contractAddress = dep.x402BatchSettlement.address
export const chainId = deployment.chainId
export const DEFAULT_EXPLORER = deployment.explorer

// -------------------------------------------------------------- format ----

export const fmtInt = (v: number) => Math.round(v).toLocaleString('en-US')
export const fmtCompact = (v: number) => {
  if (v >= 1e6) return `${(v / 1e6).toFixed(v >= 1e7 ? 1 : 2)}M`
  if (v >= 1e3) return `${Math.round(v / 1e3)}k`
  return String(v)
}
export const shortHash = (h: string) => `${h.slice(0, 10)}…${h.slice(-6)}`
