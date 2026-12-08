// SPDX-License-Identifier: Apache-2.0
import { DASH, formatInt, formatUnits, median, toBig } from '../lib/format'
import type { Bench, BenchChannel, BenchExact, BenchLabel, OnchainTx } from '../lib/types'
import { MockTag, TxLink } from './primitives'

export const CHANNEL_KINDS = ['deposit', 'claim', 'settle', 'refund', 'initiateWithdraw', 'finalizeWithdraw']
const NOT_ON_CHAIN = new Set(['rolled_back', 'reorged', 'dropped'])
const NS = [1, 10, 100, 1000]

// ------------------------------------------------------------ labels ----

type Tag = 'R' | 'F' | 'X' | 'S'

const TAGS: Record<Tag, string> = {
  R: 'testnet-receipt: gasUsed from a receipt on QDay Aevum testnet (chain 44005)',
  F: 'fork-measured: gasUsed from a receipt on a local anvil fork of Aevum testnet',
  X: 'extrapolated: arithmetic over [R]/[F] inputs, not a receipt',
  S: 'SAMPLE: placeholder, not measured',
}

export function tagOf(label: BenchLabel | undefined): Tag {
  if (label === 'testnet-receipt') return 'R'
  if (label === 'fork-measured') return 'F'
  if (label === 'SAMPLE-NOT-MEASURED') return 'S'
  return 'X'
}

/** Weakest label wins: S < X < F < R (same order as bench/compute.ts). */
function worst(...tags: Tag[]): Tag {
  for (const t of ['S', 'X', 'F'] as Tag[]) if (tags.includes(t)) return t
  return 'R'
}

function T({ tag }: { tag: Tag }) {
  return (
    <abbr className={`tag tag-${tag}`} title={TAGS[tag]}>
      [{tag}]
    </abbr>
  )
}

function Num({ v, tag }: { v: number | bigint | null | undefined; tag?: Tag }) {
  if (v === null || v === undefined) return <span className="muted">{DASH}</span>
  return (
    <>
      {formatInt(typeof v === 'number' ? BigInt(Math.round(v)) : v)} {tag && <T tag={tag} />}
    </>
  )
}

// ------------------------------------------------------------- model ----
// Same model as bench/compute.ts (the generator of bench/RESULTS.md).

export interface ExactModel {
  first: number
  subsequent: number
  tag: Tag
  total: (n: number) => number
}

export function exactModel(exact: BenchExact | null | undefined): ExactModel | undefined {
  const first = exact?.summary?.first_payment_fresh_payee?.median
  const subsequent = exact?.summary?.subsequent_payment_same_payee?.median
  if (typeof first !== 'number' || typeof subsequent !== 'number') return undefined
  return { first, subsequent, tag: tagOf(exact?.label), total: (n) => first + (n - 1) * subsequent }
}

export interface ChannelPoint {
  gas: number | null
  txs: number
  topUps: number
  tag: Tag
}

export function channelModel(c: BenchChannel): (n: number) => ChannelPoint {
  const s = c.steps
  const incRefund = (c.includeRefundInLifecycle ?? true) && !!s.refundOrWithdraw
  const fixed = [s.deposit, s.claim, s.settle, ...(incRefund && s.refundOrWithdraw ? [s.refundOrWithdraw] : [])]
  const unknownFixed = fixed.some((x) => x.gasUsed === null)
  const fixedGas = fixed.reduce((a, x) => a + (x.gasUsed ?? 0), 0)
  const fixedTx = fixed.reduce((a, x) => a + x.txCount, 0)
  const deposit = BigInt(c.lockedCapital.depositBaseUnits)
  const price = BigInt(c.lockedCapital.pricePerRequestBaseUnits)
  const base = c.sample ? 'S' : worst(...fixed.map((x) => tagOf(x.label)))
  return (n) => {
    const need = price * BigInt(n)
    const topUps = deposit === 0n ? Infinity : Math.max(0, Number((need + deposit - 1n) / deposit) - 1)
    const topUpGas = s.topUp?.gasUsed ?? null
    const unknown = unknownFixed || (topUps > 0 && topUpGas === null)
    const measured = (c.measuredAtN ?? []).includes(n) && topUps === 0
    return {
      gas: unknown ? null : fixedGas + topUps * (topUpGas ?? 0),
      txs: fixedTx + topUps * (s.topUp?.txCount ?? 1),
      topUps,
      tag: base === 'S' ? 'S' : measured ? base : 'X',
    }
  }
}

export function breakEven(model: (n: number) => ChannelPoint, exact: ExactModel): number | undefined {
  for (let n = 1; n <= 100_000; n++) {
    const m = model(n)
    if (m.gas === null) return undefined
    if (m.gas <= exact.total(n)) return n
  }
  return undefined
}

/** Prefer a real testnet run, then a fork run; never a SAMPLE. */
export function pickBenchChannel(bench: Bench | undefined): BenchChannel | undefined {
  const list = (bench?.channel ?? []).filter((c) => c && !c.sample)
  return list.find((c) => c.label === 'testnet-receipt') ?? list.find((c) => c.label === 'fork-measured') ?? list[0]
}

// ------------------------------------------------------- live session ----

export interface CostRows {
  paid?: number
  channel: { txs: number; gas?: bigint; perRequest?: bigint; pending: number }
  baseline: { measured: number; medianGas?: bigint; total?: bigint }
}

/** Pure computation over server data; exported for tests. Pre-staged (boot) txs are not part of the session. */
export function computeCost(txs: OnchainTx[], paid: number | undefined): CostRows {
  const ch = txs.filter((t) => CHANNEL_KINDS.includes(t.kind) && !t.prestaged && t.status !== 'reverted' && !NOT_ON_CHAIN.has((t.tier ?? '').toLowerCase()))
  const pending = ch.filter((t) => (t.tier ?? '').toLowerCase() === 'pending').length
  const gasList = ch.map((t) => toBig(t.gasUsed))
  const gas = !pending && gasList.length && gasList.every((g) => g !== undefined) ? gasList.reduce<bigint>((a, g) => a + (g as bigint), 0n) : undefined
  const base = txs.map((t) => (t.kind === 'exact-baseline' ? toBig(t.gasUsed) : undefined)).filter((g): g is bigint => g !== undefined)
  const medianGas = median(base)
  const n = typeof paid === 'number' && paid > 0 ? BigInt(paid) : undefined
  return {
    paid,
    channel: { txs: ch.length, gas, perRequest: gas !== undefined && n ? gas / n : undefined, pending },
    baseline: { measured: base.length, medianGas, total: medianGas !== undefined && n ? medianGas * n : undefined },
  }
}

const ratioPct = (a?: bigint | number | null, b?: bigint | number | null) => {
  if (a === undefined || a === null || b === undefined || b === null) return undefined
  const x = BigInt(Math.round(Number(a)))
  const y = BigInt(Math.round(Number(b)))
  return y > 0n ? Number((x * 10000n) / y) / 100 : undefined
}

// ------------------------------------------------------------- views ----

export function CostTable({ txs, paid, bench, benchError, mode }: { txs: OnchainTx[]; paid?: number; bench?: Bench; benchError?: string; mode?: string }) {
  return (
    <div className="cost">
      <BenchTable bench={bench} error={benchError} />
      <SessionTable txs={txs} paid={paid} exact={exactModel(bench?.exact)} mode={mode} />
      <p className="small legend">
        <T tag="R" /> {TAGS.R} · <T tag="F" /> {TAGS.F} · <T tag="X" /> {TAGS.X}
      </p>
    </div>
  )
}

function BenchTable({ bench, error }: { bench?: Bench; error?: string }) {
  const c = pickBenchChannel(bench)
  const exact = exactModel(bench?.exact)
  if (!c || !exact) {
    return (
      <div>
        <div className="machine-head">
          <h3>Measured lifecycle vs exact</h3>
        </div>
        <p className="muted small" data-testid="bench-missing">
          {error ? `Benchmark results unavailable (${error}).` : bench ? 'No measured channel lifecycle or exact baseline in bench/results.' : 'Loading benchmark results…'}
        </p>
      </div>
    )
  }
  const model = channelModel(c)
  const be = breakEven(model, exact)
  const s = c.steps
  const incRefund = (c.includeRefundInLifecycle ?? true) && !!s.refundOrWithdraw
  const stepList: [string, (typeof s)['deposit'] | undefined][] = [
    ['deposit', s.deposit],
    ['claim', s.claim],
    ['settle', s.settle],
    ...(incRefund ? ([['refund / withdraw', s.refundOrWithdraw]] as [string, (typeof s)['deposit'] | undefined][]) : []),
  ]
  const where = c.label === 'testnet-receipt' ? 'QDay Aevum testnet receipts' : c.label === 'fork-measured' ? 'receipts on a local fork of Aevum testnet' : String(c.label)
  return (
    <div>
      <div className="machine-head">
        <h3>Measured lifecycle vs exact</h3>
        <MockTag />
      </div>
      <p className="small">
        One channel (deposit → N vouchers off-chain → one claim → one settle{incRefund ? ' → refund' : ''}) from {where}
        {c.measuredAtN?.length ? `, run at N = ${c.measuredAtN.join(', ')}` : ''}, against x402 <code>exact</code>: one <code>transferWithAuthorization</code> per paid
        request ({formatInt(exact.first)} <T tag={exact.tag} /> gas for the first, {formatInt(exact.subsequent)} <T tag={exact.tag} /> for each later one).
      </p>
      <ul className="steps-gas small">
        {stepList.map(([k, st]) => (
          <li key={k}>
            <span>{k}</span> <Num v={st?.gasUsed} tag={tagOf(st?.label)} />
            {st?.txHashes?.[0] && c.label === 'testnet-receipt' && (
              <>
                {' '}
                <TxLink hash={st.txHashes[0]} forceTestnet />
              </>
            )}
          </li>
        ))}
        <li>
          <span>voucher</span> 0 gas (off-chain signature)
        </li>
      </ul>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Channel lifecycle gas versus exact, by number of paid requests">
        <table className="table" data-testid="bench-table">
          <thead>
            <tr>
              <th scope="col" className="r">N paid</th>
              <th scope="col" className="r">Channel txs</th>
              <th scope="col" className="r">Channel gas</th>
              <th scope="col" className="r">per request</th>
              <th scope="col" className="r">exact txs</th>
              <th scope="col" className="r">exact gas</th>
              <th scope="col" className="r">Channel ÷ exact</th>
            </tr>
          </thead>
          <tbody>
            {NS.map((n) => {
              const m = model(n)
              const ex = exact.total(n)
              const r = ratioPct(m.gas, ex)
              return (
                <tr key={n}>
                  <th scope="row" className="r num">
                    {formatInt(n)}
                  </th>
                  <td className="r num">
                    {m.txs}
                    {m.topUps > 0 && <span className="small muted"> (incl. {m.topUps} top-up)</span>}
                  </td>
                  <td className="r num">
                    <Num v={m.gas} tag={m.tag} />
                  </td>
                  <td className="r num">
                    <Num v={m.gas === null ? null : m.gas / n} tag={m.gas === null ? undefined : n === 1 ? m.tag : 'X'} />
                  </td>
                  <td className="r num">{formatInt(n)}</td>
                  <td className="r num">
                    <Num v={ex} tag={n === 1 ? exact.tag : 'X'} />
                  </td>
                  <td className="r num">{r === undefined ? DASH : <>{r}% <T tag="X" /></>}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="small">
        Break-even: the channel uses less gas than <code>exact</code> from <strong className="num">N = {be ?? DASH}</strong> paid requests <T tag="X" />. Locked capital:{' '}
        {formatUnits(c.lockedCapital.depositBaseUnits, c.lockedCapital.decimals ?? 6)} tUSD8 deposit, enough for{' '}
        {formatInt(BigInt(c.lockedCapital.depositBaseUnits) / BigInt(c.lockedCapital.pricePerRequestBaseUnits || '1'))} requests at the max price before a top-up; exact locks
        nothing.
      </p>
    </div>
  )
}

function SessionTable({ txs, paid, exact, mode }: { txs: OnchainTx[]; paid?: number; exact?: ExactModel; mode?: string }) {
  const c = computeCost(txs, paid)
  const liveTag: Tag = mode === 'fork' ? 'F' : 'R'
  // Prefer exact-baseline receipts reported by the server; else the bench model.
  const exTotal = c.baseline.total ?? (exact && paid ? BigInt(exact.total(paid)) : undefined)
  const exPer = c.baseline.medianGas ?? (exTotal !== undefined && paid ? exTotal / BigInt(paid) : undefined)
  const ratio = ratioPct(c.channel.gas, exTotal)
  return (
    <div>
      <div className="machine-head">
        <h3>This server session (live)</h3>
        <MockTag />
      </div>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Gas used by this server session">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Approach</th>
              <th scope="col" className="r">Paid requests</th>
              <th scope="col" className="r">On-chain txs</th>
              <th scope="col" className="r">Total gas</th>
              <th scope="col" className="r">Gas per request</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Aevum Channels (batch-settlement)</th>
              <td className="r num">{formatInt(c.paid)}</td>
              <td className="r num">{c.channel.txs}</td>
              <td className="r num">
                {c.channel.pending ? <span className="muted">waiting for {c.channel.pending} receipt{c.channel.pending === 1 ? '' : 's'}</span> : <Num v={c.channel.gas} tag={c.channel.gas === undefined ? undefined : liveTag} />}
              </td>
              <td className="r num">
                <Num v={c.channel.perRequest} tag={c.channel.perRequest === undefined ? undefined : 'X'} />
              </td>
            </tr>
            <tr>
              <th scope="row">x402 exact (one transfer per request)</th>
              {exTotal === undefined ? (
                <td colSpan={4} className="muted wrap" data-testid="baseline-missing">
                  Not measured yet — no <code>exact-baseline</code> receipts from the server and no bench results.
                </td>
              ) : (
                <>
                  <td className="r num">{formatInt(c.paid)}</td>
                  <td className="r num">{formatInt(c.paid)}</td>
                  <td className="r num">
                    <Num v={exTotal} tag="X" />
                  </td>
                  <td className="r num">
                    <Num v={exPer} tag="X" />
                  </td>
                </>
              )}
            </tr>
          </tbody>
        </table>
      </div>
      <ul className="small sources">
        <li>
          Channel: sum of receipt gasUsed of this session's channel transactions on the {mode === 'fork' ? 'local fork' : 'testnet'} (deposit, claim, settle, withdraw, refund;
          pre-staged and reverted transactions excluded).
        </li>
        <li>
          exact:{' '}
          {c.baseline.measured > 0
            ? `median of ${c.baseline.measured} exact-baseline receipt${c.baseline.measured === 1 ? '' : 's'} × paid requests.`
            : 'bench model, first + (N − 1) × subsequent transferWithAuthorization, with N = paid requests.'}
        </li>
      </ul>
      <p className="small">
        Channel gas ÷ exact gas for this session: <strong className="num">{ratio === undefined ? DASH : `${ratio}%`}</strong>
        {ratio !== undefined && ' (lower is cheaper)'}. Paid requests count every channel this server served, so several deposits may be included.
      </p>
    </div>
  )
}
