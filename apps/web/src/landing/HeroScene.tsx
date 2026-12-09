// SPDX-License-Identifier: Apache-2.0
// Hero panel: a flat replay of the testnet run. Every request fills one cell (a signed voucher,
// no transaction), then all of them collapse into one claim tx, then one settle tx.
// Every number comes from measured.ts (bench/results/channel-testnet-lifecycle.json).
import { useEffect, useRef } from 'react'
import { MEASURED, NA, type MeasuredTx } from './measured'

const COLS = 25

// Timeline in ms. One loop is about 9 s; the fill itself takes 3.4 s.
const T_FILL0 = 500
const T_FILL1 = 3900
const T_CLAIM = 4400 // cells collapse, claim bar grows
const T_CLAIM_TX = 4950 // tx counter goes to 1
const T_SETTLE = 5700
const T_SETTLE_TX = 6150 // tx counter goes to 2
const T_RESET = 8300
const T_LOOP = 8900

type Phase = 'idle' | 'fill' | 'claim' | 'settle' | 'reset' | 'static'

const easeInOut = (p: number) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2)

const shortHash = (h: string) => `${h.slice(0, 6)}…${h.slice(-4)}`
const fmtInt = (v: number) => v.toLocaleString('en-US')

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

function ceilingText(n: number): string {
  const { maxPriceBaseUnits: p, decimals: d } = MEASURED
  if (p === undefined || d === undefined) return NA
  return ((n * p) / 10 ** d).toFixed(3)
}

function phaseAt(t: number): Phase {
  if (t < T_FILL0) return 'idle'
  if (t < T_CLAIM) return 'fill'
  if (t < T_SETTLE) return 'claim'
  if (t < T_RESET) return 'settle'
  return 'reset'
}

const PHASE_LABEL: Record<Phase, string> = {
  idle: 'channel open',
  fill: 'signing vouchers',
  claim: 'claiming',
  settle: 'settled',
  reset: 'settled',
  static: 'settled',
}

function TxRow({ kind, label, tx, explorer }: { kind: 'claim' | 'settle'; label: string; tx?: MeasuredTx; explorer?: string }) {
  return (
    <div className={`hs-tx hs-tx--${kind}`}>
      <div className="hs-tx-track">
        <div className="hs-tx-bar">
          <span className="hs-tx-label">{label}</span>
          {tx &&
            (explorer ? (
              <a className="hs-tx-hash" href={`${explorer}/tx/${tx.hash}`} target="_blank" rel="noreferrer" tabIndex={-1}>
                {shortHash(tx.hash)}
              </a>
            ) : (
              <span className="hs-tx-hash">{shortHash(tx.hash)}</span>
            ))}
        </div>
      </div>
      <span className="hs-tx-gas">{tx ? `${fmtInt(tx.gas)} gas` : NA}</span>
    </div>
  )
}

export default function HeroScene({ explorer }: { explorer?: string }) {
  const total = MEASURED.paidRequests ?? 0
  const rootRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const paidRef = useRef<HTMLSpanElement>(null)
  const ceilRef = useRef<HTMLSpanElement>(null)
  const txRef = useRef<HTMLSpanElement>(null)
  const phaseRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    const root = rootRef.current
    const grid = gridRef.current
    if (!root || !grid || total === 0) return
    const cells = Array.from(grid.children) as HTMLElement[]

    let filled = 0
    let phase: Phase | undefined
    let txs = -1
    const setFilled = (n: number) => {
      if (n === filled) return
      if (n > filled) for (let i = filled; i < n; i++) cells[i]?.classList.add('on')
      else for (let i = n; i < filled; i++) cells[i]?.classList.remove('on')
      filled = n
      if (paidRef.current) paidRef.current.textContent = fmtInt(n)
      if (ceilRef.current) ceilRef.current.textContent = ceilingText(n)
    }
    const setPhase = (p: Phase) => {
      if (p === phase) return
      phase = p
      root.dataset.phase = p
      if (phaseRef.current) phaseRef.current.textContent = PHASE_LABEL[p]
    }
    const setTxs = (n: number) => {
      if (n === txs) return
      txs = n
      if (txRef.current) txRef.current.textContent = String(n)
    }

    const paint = (t: number) => {
      const p = Math.max(0, Math.min(1, (t - T_FILL0) / (T_FILL1 - T_FILL0)))
      const ph = phaseAt(t)
      if (ph === 'idle') setFilled(0)
      else if (ph === 'fill') setFilled(Math.round(easeInOut(p) * total))
      else setFilled(total)
      setTxs(t >= T_SETTLE_TX ? 2 : t >= T_CLAIM_TX ? 1 : 0)
      setPhase(ph)
    }

    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      setFilled(total)
      setTxs(2)
      setPhase('static')
      return
    }

    // Time only advances while the panel is on screen and the tab is visible.
    let elapsed = 0
    let last = 0
    let raf = 0
    let inView = true
    const tick = (now: number) => {
      if (last) elapsed += Math.min(now - last, 100)
      last = now
      if (elapsed >= T_LOOP) elapsed -= T_LOOP
      paint(elapsed)
      raf = requestAnimationFrame(tick)
    }
    const start = () => {
      if (raf || !inView || document.hidden) return
      last = 0
      raf = requestAnimationFrame(tick)
    }
    const stop = () => {
      cancelAnimationFrame(raf)
      raf = 0
    }
    const onVis = () => (document.hidden ? stop() : start())
    document.addEventListener('visibilitychange', onVis)
    let io: IntersectionObserver | undefined
    if (typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver((entries) => {
        inView = entries.some((e) => e.isIntersecting)
        if (inView) start()
        else stop()
      })
      io.observe(root)
    }
    paint(0)
    start()
    return () => {
      stop()
      io?.disconnect()
      document.removeEventListener('visibilitychange', onVis)
    }
  }, [total])

  if (total === 0) return null
  const priceText = MEASURED.maxPriceBaseUnits !== undefined && MEASURED.decimals !== undefined ? (MEASURED.maxPriceBaseUnits / 10 ** MEASURED.decimals).toFixed(3) : NA

  return (
    <figure className="hs" ref={rootRef} data-phase="idle" aria-labelledby="hs-caption">
      <div className="hs-head">
        <span className="hs-title">agent → api · aevum testnet</span>
        <span className="hs-phase" ref={phaseRef} aria-hidden="true">
          {PHASE_LABEL.idle}
        </span>
      </div>

      <div className="hs-body" aria-hidden="true">
        <dl className="hs-counters">
          <div>
            <dt>requests paid</dt>
            <dd>
              <span ref={paidRef}>0</span>
              <span className="hs-of"> / {fmtInt(total)}</span>
            </dd>
          </div>
          <div>
            <dt>voucher ceiling</dt>
            <dd>
              <span className="hs-le">≤</span> <span ref={ceilRef}>{ceilingText(0)}</span>
              <span className="hs-unit"> tUSD8</span>
            </dd>
          </div>
          <div className="hs-counter-tx">
            <dt>on-chain txs</dt>
            <dd>
              <span ref={txRef}>0</span>
            </dd>
          </div>
        </dl>

        <div className="hs-grid" ref={gridRef} style={{ ['--cols' as string]: COLS }}>
          {Array.from({ length: total }, (_, i) => (
            <span key={i} className="hs-cell" style={{ ['--row' as string]: Math.floor(i / COLS) }} />
          ))}
        </div>

        <div className="hs-txs">
          <TxRow kind="claim" label="1 claim tx" tx={MEASURED.claimTx} explorer={explorer} />
          <TxRow kind="settle" label="1 settle tx" tx={MEASURED.settleTx} explorer={explorer} />
        </div>
      </div>

      <figcaption className="hs-foot" id="hs-caption">
        <span className="lp-sr">
          Replay of the testnet run: {fmtInt(total)} requests, each paid with an off-chain voucher and no transaction, then one claim transaction
          {MEASURED.claimTx ? ` (${fmtInt(MEASURED.claimTx.gas)} gas)` : ''} and one settle transaction.{' '}
        </span>
        <span aria-hidden="true">Replay of the testnet run. Ceiling = requests × max price ({priceText} tUSD8). Txs counted after the one deposit.</span>
      </figcaption>
    </figure>
  )
}
