// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { useReveal } from '../lib/useReveal'
import {
  channel,
  comparison,
  DEFAULT_EXPLORER,
  exact,
  exactGas,
  fmtCompact,
  fmtInt,
  forkChannel,
  measuredRun,
  NS,
  overclaim,
  receipts,
  shortHash,
  SOURCE_LABEL,
  SOURCE_TITLE,
  voucherStats,
  type Source,
} from './evidenceData'
import './sections.css'

// ------------------------------------------------------------------ helpers ----

function Src({ s }: { s: Source }) {
  return (
    <abbr className={`ev-src ev-src-${s}`} title={`${SOURCE_LABEL[s]}: ${SOURCE_TITLE[s]}`}>
      {SOURCE_LABEL[s]}
    </abbr>
  )
}

function useWidth<T extends HTMLElement>(fallback: number) {
  const ref = useRef<T>(null)
  const [w, setW] = useState(fallback)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const read = () => {
      const cw = el.getBoundingClientRect().width
      if (cw > 0) setW(Math.round(cw))
    }
    read()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(read)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, w] as const
}

const log10 = Math.log10

// -------------------------------------------------------------------- chart ----

function GasChart() {
  const [wrapRef, width] = useWidth<HTMLDivElement>(760)
  const [hover, setHover] = useState<number | null>(null)
  const W = Math.max(300, width)
  const narrow = W < 560
  const Hh = narrow ? 340 : 420
  const m = { l: narrow ? 46 : 64, r: narrow ? 70 : 168, t: 28, b: 54 }
  const iw = W - m.l - m.r
  const ih = Hh - m.t - m.b

  const xDom = [log10(0.8), log10(1300)]
  const yDom = [log10(5e4), log10(2e8)]
  const x = (n: number) => m.l + ((log10(n) - xDom[0]) / (xDom[1] - xDom[0])) * iw
  const y = (g: number) => m.t + ih - ((log10(g) - yDom[0]) / (yDom[1] - yDom[0])) * ih

  const samples = useMemo(() => {
    const out: number[] = []
    for (let k = 0; k <= 60; k++) {
      const n = Math.round(10 ** ((k / 60) * 3))
      if (!out.includes(n)) out.push(n)
    }
    return out
  }, [])
  const exactPts = samples.map((n) => [x(n), y(exactGas(n))] as const)
  const chanPts = samples.map((n) => [x(n), y(channel.point(n).gas)] as const)
  const polyLen = (pts: readonly (readonly [number, number])[]) =>
    pts.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]) : 0), 0)
  const exactPath = samples.map((n, i) => `${i ? 'L' : 'M'} ${x(n).toFixed(1)} ${y(exactGas(n)).toFixed(1)}`).join(' ')
  const chanPath = samples.map((n, i) => `${i ? 'L' : 'M'} ${x(n).toFixed(1)} ${y(channel.point(n).gas).toFixed(1)}`).join(' ')

  const be = channel.breakEven
  const beChannel = channel.point(be).gas
  const beExact = exactGas(be)
  const last = comparison[comparison.length - 1]
  const yTicks = [1e5, 1e6, 1e7, 1e8]

  const summary =
    `Log-log line chart of total gas versus number of paid requests. x402 exact grows linearly from ${fmtInt(comparison[0].exactGas)} gas at N = 1 ` +
    `to ${fmtInt(last.exactGas)} gas at N = ${last.n}. The channel lifecycle stays at ${fmtInt(channel.fixedGas)} gas in ${channel.fixedTx} transactions. ` +
    `Break-even at N = ${be}. A real testnet run of ${measuredRun.n} requests used ${fmtInt(measuredRun.gas)} gas.`

  const hv = hover === null ? null : comparison[hover]

  return (
    <figure className="ev-chart-fig">
      <div className="ev-legend" aria-hidden="true">
        <span><i className="ev-key ev-key-exact" /> x402 <code>exact</code>: one transfer per paid request</span>
        <span><i className="ev-key ev-key-channel" /> Channel lifecycle: deposit + claim + settle</span>
        <span><i className="ev-key-dot ev-key-filled" /> measured receipt</span>
        <span><i className="ev-key-dot" /> extrapolated</span>
      </div>
      <div ref={wrapRef} className="ev-chart-wrap reveal">
        <svg
          className="ev-chart"
          width={W}
          height={Hh}
          viewBox={`0 0 ${W} ${Hh}`}
          role="img"
          aria-label={summary}
          data-testid="gas-chart"
        >
          {/* grid + y axis */}
          {yTicks.map((g) => (
            <g key={g} className="ev-grid">
              <line x1={m.l} x2={m.l + iw} y1={y(g)} y2={y(g)} />
              <text x={m.l - 10} y={y(g) + 4} textAnchor="end" className="ev-tick">{g >= 1e6 ? `${g / 1e6}M` : `${g / 1e3}k`}</text>
            </g>
          ))}
          <text className="ev-axis-title" transform={`translate(${narrow ? 12 : 18} ${m.t + ih / 2}) rotate(-90)`} textAnchor="middle">
            Total gas · log scale
          </text>

          {/* x axis */}
          <line x1={m.l} x2={m.l + iw} y1={m.t + ih} y2={m.t + ih} className="ev-axis" />
          {NS.map((n) => (
            <g key={n}>
              <line x1={x(n)} x2={x(n)} y1={m.t + ih} y2={m.t + ih + 5} className="ev-axis" />
              <text x={x(n)} y={m.t + ih + 20} textAnchor="middle" className="ev-tick">{fmtInt(n)}</text>
            </g>
          ))}
          <text x={m.l + iw / 2} y={Hh - 8} textAnchor="middle" className="ev-axis-title">
            Paid requests N · log scale
          </text>

          {/* area between the curves (the saving) */}
          <path
            className="ev-area"
            d={(() => {
              const from = samples.filter((n) => n >= channel.breakEven)
              const top = from.map((n, i) => `${i ? 'L' : 'M'} ${x(n).toFixed(1)} ${y(exactGas(n)).toFixed(1)}`).join(' ')
              const bottom = from.slice().reverse().map((n) => `L ${x(n).toFixed(1)} ${y(channel.point(n).gas).toFixed(1)}`).join(' ')
              return `${top} ${bottom} Z`
            })()}
          />

          {/* break-even */}
          <g className="ev-be">
            <line x1={x(be)} x2={x(be)} y1={m.t + 6} y2={m.t + ih} />
            <circle cx={x(be)} cy={y(beChannel)} r={5} />
            <text x={x(be) + 8} y={m.t + 14} className="ev-be-label">
              break-even N = {be}
            </text>
            {!narrow && (
              <text x={x(be) + 8} y={m.t + 30} className="ev-be-sub">
                {fmtCompact(beChannel)} ≤ {fmtCompact(beExact)} gas · extrapolated
              </text>
            )}
          </g>

          {/* lines */}
          <path d={exactPath} className="ev-line ev-line-exact"style={{ '--len': polyLen(exactPts).toFixed(1) } as CSSProperties} />
          <path d={chanPath} className="ev-line ev-line-channel"style={{ '--len': polyLen(chanPts).toFixed(1) } as CSSProperties} />

          {/* markers at N values: filled = measured, hollow = extrapolated */}
          {comparison.map((r, i) => (
            <g key={r.n} className="ev-marks" style={{ animationDelay: `${0.5 + i * 0.15}s` }}>
              <circle cx={x(r.n)} cy={y(r.exactGas)} r={5} className={`ev-m ev-m-exact${r.exactSource === 'X' ? ' ev-m-hollow' : ''}`} />
              <circle cx={x(r.n)} cy={y(r.channelGas)} r={5} className={`ev-m ev-m-channel${r.channelSource === 'X' ? ' ev-m-hollow' : ''}`} />
            </g>
          ))}

          {/* the real testnet run */}
          <g className="ev-run">
            <circle cx={x(measuredRun.n)} cy={y(measuredRun.gas)} r={11} className="ev-run-ring" />
            <circle cx={x(measuredRun.n)} cy={y(measuredRun.gas)} r={6} className="ev-run-dot" />
            <text x={x(measuredRun.n)} y={y(measuredRun.gas) + 28} textAnchor="middle" className="ev-run-label">
              testnet run · N = {measuredRun.n}
            </text>
            <text x={x(measuredRun.n)} y={y(measuredRun.gas) + 43} textAnchor="middle" className="ev-run-sub">
              {fmtInt(measuredRun.gas)} gas · {measuredRun.txs} txs
            </text>
          </g>

          {/* direct labels at line ends */}
          <g className="ev-endlabels">
            <text x={x(1000) + 10} y={y(last.exactGas) + 4} className="ev-end ev-end-exact">
              {narrow ? fmtCompact(last.exactGas) : `exact · ${fmtCompact(last.exactGas)}`}
            </text>
            {!narrow && (
              <text x={x(1000) + 10} y={y(last.exactGas) + 20} className="ev-end-sub">{fmtInt(last.exactTxs)} txs</text>
            )}
            <text x={x(1000) + 10} y={y(last.channelGas) + 4} className="ev-end ev-end-channel">
              {narrow ? fmtCompact(last.channelGas) : `channel · ${fmtCompact(last.channelGas)}`}
            </text>
            {!narrow && (
              <text x={x(1000) + 10} y={y(last.channelGas) + 20} className="ev-end-sub">{last.channelTxs} txs</text>
            )}
          </g>

          {/* hover targets */}
          {comparison.map((r, i) => {
            const prev = i === 0 ? m.l : (x(comparison[i - 1].n) + x(r.n)) / 2
            const next = i === comparison.length - 1 ? m.l + iw : (x(r.n) + x(comparison[i + 1].n)) / 2
            return (
              <rect
                key={r.n}
                x={prev}
                y={m.t}
                width={next - prev}
                height={ih}
                className="ev-hit"
                onMouseEnter={() => setHover(i)}
                onMouseLeave={() => setHover(null)}
              />
            )
          })}
          {hv && <line x1={x(hv.n)} x2={x(hv.n)} y1={m.t} y2={m.t + ih} className="ev-cross" />}
        </svg>
        {hv && (
          <div
            className="ev-tip lp-card"
            style={{ left: Math.min(Math.max(x(hv.n) - 110, 4), W - 224), top: Math.max(y(hv.exactGas) - 120, 4) }}
            role="presentation"
          >
            <div className="ev-tip-n">N = {fmtInt(hv.n)}</div>
            <div className="ev-tip-row">
              <i className="ev-key ev-key-exact" /> exact <b>{fmtInt(hv.exactGas)}</b> · {fmtInt(hv.exactTxs)} txs <Src s={hv.exactSource} />
            </div>
            <div className="ev-tip-row">
              <i className="ev-key ev-key-channel" /> channel <b>{fmtInt(hv.channelGas)}</b> · {hv.channelTxs} txs <Src s={hv.channelSource} />
            </div>
          </div>
        )}
      </div>
      <figcaption className="ev-cap">
        Exact model = first payment {fmtInt(exact.first)} + (N − 1) × {fmtInt(exact.subsequent)} gas: medians of {exact.firstN} and{' '}
        {exact.subsequentN} <code>transferWithAuthorization</code> receipts on an anvil fork of Aevum (block {fmtInt(exact.forkBlock)}),
        which match public Aevum receipts of the same call. Channel = sum of the testnet deposit, claim and settle receipts; it is flat
        because vouchers are off-chain and one claim covers any N (no top-up needed up to N = {fmtInt(last.n)} at the max price). Including
        a cooperative refund (fork-measured), the lifecycle is {fmtInt(forkChannel.fixedGas)} gas and breaks even at N = {forkChannel.breakEven}.
        Gas only; gas price and who pays it are not modelled.
      </figcaption>

      <table className="lp-sr-only" data-testid="evidence-table">
        <caption>Total gas by number of paid requests, with source of each value</caption>
        <thead>
          <tr>
            <th scope="col">N</th>
            <th scope="col">Channel gas</th>
            <th scope="col">Channel source</th>
            <th scope="col">Channel txs</th>
            <th scope="col">Exact gas</th>
            <th scope="col">Exact source</th>
            <th scope="col">Exact txs</th>
          </tr>
        </thead>
        <tbody>
          {comparison.map((r) => (
            <tr key={r.n} data-n={r.n}>
              <th scope="row">{fmtInt(r.n)}</th>
              <td>{fmtInt(r.channelGas)}</td>
              <td>{SOURCE_LABEL[r.channelSource]}</td>
              <td>{r.channelTxs}</td>
              <td>{fmtInt(r.exactGas)}</td>
              <td>{SOURCE_LABEL[r.exactSource]}</td>
              <td>{fmtInt(r.exactTxs)}</td>
            </tr>
          ))}
          <tr data-n={measuredRun.n}>
            <th scope="row">{fmtInt(measuredRun.n)} (testnet run)</th>
            <td>{fmtInt(measuredRun.gas)}</td>
            <td>{SOURCE_LABEL[measuredRun.source]}</td>
            <td>{measuredRun.txs}</td>
            <td>{fmtInt(measuredRun.exactGas)}</td>
            <td>{SOURCE_LABEL.X}</td>
            <td>{fmtInt(measuredRun.n)}</td>
          </tr>
        </tbody>
      </table>
    </figure>
  )
}

// ---------------------------------------------------------------- receipts ----

function Receipts({ explorer }: { explorer: string }) {
  return (
    <div className="ev-receipts">
      <h3 className="hiw-h3 reveal">
        On-chain receipts <span className="hiw-h3-sub">QDay Aevum testnet · every card links to the explorer</span>
      </h3>
      <div className="ev-rgrid">
        {receipts.map((r, i) => (
          <a
            key={r.key}
            className={`ev-rcard lp-card reveal ev-rcard-${r.group}`}
            href={`${explorer}/tx/${r.hash}`}
            target="_blank"
            rel="noreferrer"
            style={{ transitionDelay: `${(i % 4) * 70}ms` }}
            data-testid="receipt"
          >
            <div className="ev-rtop">
              <span className="ev-rkind">{r.kind}</span>
              <Src s="R" />
            </div>
            <div className="ev-rfn">{r.fn}</div>
            <div className="ev-rgas">
              <span className="ev-rgas-n">{fmtInt(r.gasUsed)}</span> <span className="ev-rgas-u">gas</span>
            </div>
            <p className="ev-rmeaning">{r.meaning}</p>
            {r.note && <p className="ev-rnote">{r.note}</p>}
            <div className="ev-rhash">
              <code>{shortHash(r.hash)}</code>
              <span aria-hidden="true" className="ev-rarrow">↗</span>
            </div>
          </a>
        ))}
      </div>
    </div>
  )
}

// -------------------------------------------------------------- highlights ----

function Highlights() {
  const ratio = comparison[comparison.length - 1].exactGas / comparison[comparison.length - 1].channelGas
  return (
    <div className="ev-hl">
      <article className="ev-hl-card lp-card reveal ev-hl-zero">
        <span className="ev-hl-eyebrow">Testnet run</span>
        <div className="ev-hl-big">
          <span className="lp-accent">{voucherStats.requests}</span> requests <span className="ev-hl-sep">·</span>{' '}
          <span className="lp-accent">{voucherStats.txsDuringRequests}</span> txs
        </div>
        <p>
          {voucherStats.requests} paid requests, each with a {voucherStats.signatureBytes}-byte voucher and {voucherStats.onchainGasPerVoucher} on-chain
          gas. Then one claim and one settle covered all of them. Server-side handling per paid request: p50 {voucherStats.p50} ms, p95{' '}
          {voucherStats.p95} ms (n = {voucherStats.latencyN}; voucher check, not settlement; excludes network).
        </p>
        <Src s="R" />
      </article>
      <article className="ev-hl-card lp-card reveal ev-hl-reject">
        <span className="ev-hl-eyebrow">Over-claim rejected</span>
        <div className="ev-hl-big">
          <span className="ev-hl-strike">{overclaim.attempted !== undefined ? fmtInt(overclaim.attempted) : 'n/a'}</span>
          <span className="ev-hl-gt">&gt;</span>
          <span>{overclaim.ceiling !== undefined ? fmtInt(overclaim.ceiling) : 'n/a'}</span>
        </div>
        <p>
          A claim above the agent's signed ceiling (base units) reverts with <code>{overclaim.error ?? 'a revert'}</code>.
          {overclaim.broadcast ? '' : ' Simulated with eth_call on testnet; not broadcast.'}
        </p>
        <span className="ev-src ev-src-R" title="eth_call against QDay Aevum testnet state; no transaction was sent">testnet eth_call</span>
      </article>
      <article className="ev-hl-card lp-card reveal ev-hl-ratio">
        <span className="ev-hl-eyebrow">At N = {fmtInt(comparison[comparison.length - 1].n)}</span>
        <div className="ev-hl-big">
          <span className="lp-accent">{Math.round(ratio)}×</span> less gas
        </div>
        <p>
          {comparison[comparison.length - 1].channelTxs} transactions instead of {fmtInt(comparison[comparison.length - 1].exactTxs)}. Linear
          extrapolation from measured per-transaction gas.
        </p>
        <Src s="X" />
      </article>
    </div>
  )
}

// ----------------------------------------------------------------- section ----

export function Evidence({ explorer = DEFAULT_EXPLORER }: { explorer?: string }) {
  const ref = useReveal<HTMLElement>()
  const base = explorer.replace(/\/+$/, '')
  return (
    <section id="evidence" ref={ref} className="lp-section ev" aria-labelledby="evidence-title">
      <div className="lp-wrap">
        <header className="lp-head reveal">
          <span className="lp-eyebrow">Evidence</span>
          <h2 id="evidence-title" className="lp-title">
            Measured, not promised. <span className="lp-accent">Gas grows with N for exact; not for a channel.</span>
          </h2>
          <p className="lp-lede">
            Every number below is read from receipts in <code>bench/results</code> and labelled by source:{' '}
            <Src s="R" /> on Aevum testnet, <Src s="F" /> on an anvil fork of Aevum, <Src s="X" /> by linear arithmetic over measured
            per-transaction gas.
          </p>
        </header>

        <div className="ev-chart-card lp-card reveal">
          <div className="ev-chart-head">
            <h3 className="hiw-h3">Total gas for N paid requests</h3>
            <p className="ev-chart-kpi">
              break-even at <b>N = {channel.breakEven}</b> <Src s="X" />
            </p>
          </div>
          <GasChart />
        </div>

        <Highlights />
        <Receipts explorer={base} />
      </div>
    </section>
  )
}
