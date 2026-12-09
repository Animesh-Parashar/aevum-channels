// SPDX-License-Identifier: Apache-2.0
// Landing-page numbers, derived from the committed benchmark files so every figure
// traces to bench/results/*.json. A missing field renders as "n/a"; nothing is hard-coded.
import testnetRun from '../../../../bench/results/channel-testnet-lifecycle.json'
import finality from '../../../../bench/results/testnet-finality.json'
import exactFork from '../../../../bench/results/exact-fork.json'
import { breakEven, channelModel, exactModel } from '../components/CostTable'
import type { BenchChannel, BenchExact } from '../lib/types'

/** Placeholder for a value the bench files do not provide. */
export const NA = 'n/a'

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined)

function minutesBetween(from: unknown, to: unknown): number | undefined {
  if (typeof from !== 'string' || typeof to !== 'string') return undefined
  const a = Date.parse(from)
  const b = Date.parse(to)
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return undefined
  return Math.round(((b - a) / 60_000) * 10) / 10
}

const run = testnetRun as unknown as BenchChannel & {
  voucher?: { onchainGasPerVoucher?: number; verifyLatencyMs?: { p50?: number; p95?: number; n?: number } }
}
const isTestnet = run.label === 'testnet-receipt' && !run.sample

/** Paid requests in the testnet run (measuredAtN). */
const paidRequests = isTestnet ? num(run.measuredAtN?.[0]) : undefined
/** Vouchers cost no gas, so no transaction is sent per request. */
const txsDuringRequests = isTestnet && num(run.voucher?.onchainGasPerVoucher) === 0 ? 0 : undefined
/** Transactions in the claim that covered all of the requests. */
const claimTxs = isTestnet ? num(run.steps?.claim?.txCount) : undefined

/** Smallest N at which deposit+claim+settle uses no more gas than N `exact` payments (same model as bench/compute.ts). */
function computeBreakEven(): number | undefined {
  try {
    const ex = exactModel(exactFork as unknown as BenchExact)
    if (!ex || !isTestnet) return undefined
    return breakEven(channelModel(run), ex)
  } catch {
    return undefined
  }
}

type FinalityTx = { kind?: string; minedAt?: string; virtualObservedBy?: string; verifiedObservedBy?: string }
const claimFinality = ((finality as { transactions?: FinalityTx[] }).transactions ?? []).find((t) => t.kind === 'claimWithSignature')
const finalityIsTestnet = (finality as { label?: string }).label === 'testnet-receipt'

const latency = run.voucher?.verifyLatencyMs

export interface MeasuredTx {
  hash: string
  gas: number
}

function stepTx(step: { gasUsed?: unknown; txHashes?: unknown } | undefined): MeasuredTx | undefined {
  const hash = Array.isArray(step?.txHashes) ? step.txHashes[0] : undefined
  const gas = num(step?.gasUsed)
  if (!isTestnet || typeof hash !== 'string' || gas === undefined) return undefined
  return { hash, gas }
}

/** lockedCapital fields may be JSON numbers or numeric strings. */
const numLike = (v: unknown): number | undefined => (typeof v === 'string' && v.trim() !== '' ? num(Number(v)) : num(v))

export interface MeasuredNumbers {
  paidRequests?: number
  txsDuringRequests?: number
  claimTxs?: number
  breakEvenN?: number
  /** Minutes from the claim being mined until it was observed as virtual / verified (upper bounds). */
  virtualMin?: number
  verifiedMin?: number
  /** Server-side handling time of a voucher-paid request. Not settlement time. */
  latencyP50Ms?: number
  latencyN?: number
  contract?: string
  /** The single claim tx that covered every request, and the settle tx after it. */
  claimTx?: MeasuredTx
  settleTx?: MeasuredTx
  /** Max price per request in base units, and token decimals (lockedCapital). */
  maxPriceBaseUnits?: number
  decimals?: number
}

export const MEASURED: MeasuredNumbers = {
  paidRequests,
  txsDuringRequests,
  claimTxs,
  breakEvenN: computeBreakEven(),
  virtualMin: finalityIsTestnet ? minutesBetween(claimFinality?.minedAt, claimFinality?.virtualObservedBy) : undefined,
  verifiedMin: finalityIsTestnet ? minutesBetween(claimFinality?.minedAt, claimFinality?.verifiedObservedBy) : undefined,
  latencyP50Ms: isTestnet ? num(latency?.p50) : undefined,
  latencyN: isTestnet ? num(latency?.n) : undefined,
  contract: typeof run.measuredOn?.contract === 'string' ? run.measuredOn.contract : undefined,
  claimTx: stepTx(run.steps?.claim),
  settleTx: stepTx(run.steps?.settle),
  maxPriceBaseUnits: isTestnet ? numLike(run.lockedCapital?.pricePerRequestBaseUnits) : undefined,
  decimals: isTestnet ? numLike(run.lockedCapital?.decimals) : undefined,
}

export const SOURCES = {
  lifecycle: 'testnet run, bench/results/channel-testnet-lifecycle.json',
  breakEven: 'modelled from the testnet lifecycle (deposit+claim+settle) vs fork-measured exact, bench/results',
  finality: 'testnet claim tx, bench/results/testnet-finality.json',
  latency: 'testnet run, bench/results/channel-testnet-lifecycle.json (voucher.verifyLatencyMs)',
} as const
