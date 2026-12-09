// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type ReactNode } from 'react'
import HeroScene from './HeroScene'
import { MEASURED, NA, SOURCES } from './measured'
import { LivePill, REPO_URL } from './Nav'
import './hero.css'

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

// ---------------------------------------------------------- count-up ----

function useInView<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [seen, setSeen] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') {
      setSeen(true)
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setSeen(true)
          io.disconnect()
        }
      },
      { threshold: 0.05 },
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return { ref, seen }
}

function fmt(v: number, decimals: number) {
  return v.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
}

/** Counts from 0 to `value` once `run` turns true. Shows the final value immediately without animation support. */
function CountUp({ value, decimals = 0, run, delay = 0 }: { value: number | undefined; decimals?: number; run: boolean; delay?: number }) {
  const animate = typeof requestAnimationFrame === 'function' && typeof IntersectionObserver !== 'undefined' && !prefersReducedMotion()
  const [shown, setShown] = useState(animate ? 0 : (value ?? 0))
  useEffect(() => {
    if (value === undefined) return
    if (!animate) {
      setShown(value)
      return
    }
    if (!run) return
    let raf = 0
    let t0 = 0
    const dur = 1500
    const tick = (now: number) => {
      if (!t0) t0 = now + delay
      const p = Math.max(0, Math.min(1, (now - t0) / dur))
      setShown(value * (1 - Math.pow(2, -10 * p)))
      if (p < 1) raf = requestAnimationFrame(tick)
      else setShown(value)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [value, run, animate, delay])

  if (value === undefined) return <span className="lp-num">{NA}</span>
  return (
    <span className="lp-num">
      <span aria-hidden="true">{fmt(shown, decimals)}</span>
      <span className="lp-sr">{fmt(value, decimals)}</span>
    </span>
  )
}

// ------------------------------------------------------------- stats ----

function Stat({ children, label, source, i }: { children: ReactNode; label: ReactNode; source: string; i: number }) {
  return (
    <li className="lp-stat" style={{ ['--i' as string]: i }}>
      <div className="lp-stat-value">{children}</div>
      <p className="lp-stat-label">{label}</p>
      <p className="lp-stat-src">
        <span className="lp-src-dot" aria-hidden="true" />
        {source}
      </p>
    </li>
  )
}

function Stats() {
  const { ref, seen } = useInView<HTMLUListElement>()
  const m = MEASURED
  return (
    <ul className="lp-stats" ref={ref} aria-label="Measured results">
      <Stat
        i={0}
        label={<>paid requests → on-chain txs while serving them{m.claimTxs !== undefined && <>, then {m.claimTxs} claim tx for all of them</>}</>}
        source={SOURCES.lifecycle}
      >
        <CountUp value={m.paidRequests} run={seen} />
        <span className="lp-arrow" aria-hidden="true">
          →
        </span>
        <span className="lp-sr"> to </span>
        <span className="lp-zero">{m.txsDuringRequests ?? NA}</span>
      </Stat>
      <Stat i={1} label="requests: break-even vs per-request exact, testnet lifecycle incl. deposit+claim+settle" source={SOURCES.breakEven}>
        <span className="lp-unit lp-unit--pre">N ≥</span>
        <CountUp value={m.breakEvenN} run={seen} delay={120} />
      </Stat>
      <Stat i={2} label="observed claim finality on testnet: virtual · verified (upper bounds)" source={SOURCES.finality}>
        <span className="lp-pair">
          <span>
            <CountUp value={m.virtualMin} decimals={1} run={seen} delay={240} />
            <span className="lp-unit">min</span>
          </span>
          <span className="lp-pair-sep" aria-hidden="true">
            ·
          </span>
          <span>
            <CountUp value={m.verifiedMin} decimals={1} run={seen} delay={360} />
            <span className="lp-unit">min</span>
          </span>
        </span>
      </Stat>
      <Stat
        i={3}
        label={<>p50 server-side handling of a voucher-paid request{m.latencyN !== undefined && <> (n = {m.latencyN})</>}. Request handling, not settlement</>}
        source={SOURCES.latency}
      >
        <CountUp value={m.latencyP50Ms} decimals={2} run={seen} delay={480} />
        <span className="lp-unit">ms</span>
      </Stat>
    </ul>
  )
}

// -------------------------------------------------------------- hero ----

export interface HeroProps {
  network?: string
  mode?: string
  conn: string
  settlement?: string
  explorer?: string
  children?: ReactNode
}

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-4)}`

export function Hero({ network, mode, conn, settlement, explorer, children }: HeroProps) {
  const contract = MEASURED.contract
  const explorerBase = explorer?.replace(/\/+$/, '')

  return (
    <section className="lp-hero" id="top" aria-labelledby="lp-hero-title">
      <div className="lp-hero-inner">
        <div className="lp-hero-grid">
          <div className="lp-hero-copy">
            <div className="lp-hero-eyebrow">
              <LivePill network={network} conn={conn} />
              <span className="lp-hero-eyebrow-text">
                x402 <code>batch-settlement</code> on QDay Aevum
              </span>
            </div>

            <h1 id="lp-hero-title" className="lp-hero-h1">
              <span className="lp-line">Pay per request.</span>
              <span className="lp-line lp-line--accent">Settle in batches.</span>
            </h1>

            <p className="lp-sub">
              An AI agent deposits tUSD8 into a payment channel <strong>once</strong>. Every HTTP request after that is paid with an off-chain voucher, a signature over the running
              total, so no transaction is sent per request. The API provider later claims all of them in <strong>one claim transaction</strong>, with a settlement policy that
              tracks Aevum’s trusted, virtual and verified finality.
            </p>

            <div className="lp-ctas">
              <a className="lp-btn lp-btn--primary" href="#lab">
                <span>Open the lab</span>
                <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="M3 8h9M8.5 4.5 12 8l-3.5 3.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </a>
              <a className="lp-btn lp-btn--ghost" href={REPO_URL} target="_blank" rel="noreferrer">
                <span>View source</span>
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="M5 3h8v8M13 3 3 13" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              </a>
            </div>

            {(mode || settlement || (explorerBase && contract)) && (
              <ul className="lp-meta" aria-label="Deployment">
                {mode && (
                  <li>
                    <span className="lp-meta-k">mode</span> {mode}
                  </li>
                )}
                {settlement && (
                  <li>
                    <span className="lp-meta-k">settlement</span> {settlement}
                  </li>
                )}
                {explorerBase && contract && (
                  <li>
                    <span className="lp-meta-k">testnet-run contract</span>{' '}
                    <a href={`${explorerBase}/address/${contract}`} target="_blank" rel="noreferrer">
                      {short(contract)} ↗
                    </a>
                  </li>
                )}
              </ul>
            )}
          </div>
          <div className="lp-hero-panel">
            <HeroScene explorer={explorerBase} />
          </div>
        </div>

        <Stats />
        {children && <div className="lp-hero-extra">{children}</div>}
      </div>
    </section>
  )
}
