// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react'
import { useReveal } from '../lib/useReveal'
import { finalityObserved, shortHash } from './evidenceData'
import './sections.css'

// ------------------------------------------------------------------ motion ----

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
      : false,
  )
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    const on = () => setReduced(mq.matches)
    mq.addEventListener?.('change', on)
    return () => mq.removeEventListener?.('change', on)
  }, [])
  return reduced
}

function useOnScreen<T extends Element>(ref: React.RefObject<T | null>): boolean {
  const [visible, setVisible] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const io = new IntersectionObserver(([e]) => setVisible(e.isIntersecting), { threshold: 0.05 })
    io.observe(el)
    return () => io.disconnect()
  }, [ref])
  return visible
}

// ------------------------------------------------------------------- story ----

const STEPS = [
  {
    n: 1,
    title: 'Deposit once',
    where: 'on-chain · 1 tx',
    body: 'The agent locks tUSD8 in the channel contract with one gasless ERC-3009 deposit. This is the only transaction it needs before paying.',
  },
  {
    n: 2,
    title: 'Pay with vouchers',
    where: 'off-chain · 0 tx',
    body: 'Each request gets HTTP 402. The agent retries with an EIP-712 voucher for the new cumulative total ("you may claim up to X"). The server checks the signature locally and answers 200.',
  },
  {
    n: 3,
    title: 'Claim in one tx',
    where: 'on-chain · 1 tx',
    body: 'Later, the provider submits only the latest voucher. One claimWithSignature covers every request since the last claim; the contract refuses anything above the signed ceiling.',
  },
  {
    n: 4,
    title: 'Settle',
    where: 'on-chain · 1 tx',
    body: 'settle pays the claimed amount from escrow to the receiver. Unspent balance goes back to the agent by cooperative refund or a timed withdrawal.',
  },
] as const

/** Illustrative cumulative ceilings, the way vouchers grow; not measured values. */
const PARTICLES = 4
const LAPS = 4
const VOUCHERS = (() => {
  // Each voucher raises the cumulative ceiling by an illustrative 0.0001 to 0.0009 tUSD8.
  const steps = [4, 7, 3, 8, 5, 2, 9, 6, 4, 7, 5, 3, 8, 6, 2, 7]
  let total = 0
  return steps.slice(0, PARTICLES * LAPS).map((d) => `≤ ${((total += d) / 10_000).toFixed(4)}`)
})()

// ---------------------------------------------------------------- geometry ----

interface Box { x: number; y: number; w: number; h: number }
interface Geometry {
  name: 'h' | 'v'
  vb: [number, number]
  lanes: { off: Box; on: Box; offLabel: [number, number]; onLabel: [number, number] }
  agent: Box
  server: Box
  vault: Box
  receiver: Box
  paths: { deposit: string; request: string; challenge: string; claim: string; settle: string }
  label: { deposit: [number, number]; request: [number, number]; challenge: [number, number]; claim: [number, number]; settle: [number, number] }
  voucherLabelDx: number
  voucherLabelDy: number
}

const H: Geometry = {
  name: 'h',
  vb: [1000, 470],
  lanes: {
    off: { x: 10, y: 14, w: 980, h: 210 },
    on: { x: 10, y: 250, w: 980, h: 206 },
    offLabel: [30, 40],
    onLabel: [30, 276],
  },
  agent: { x: 40, y: 82, w: 214, h: 92 },
  server: { x: 700, y: 82, w: 190, h: 92 },
  vault: { x: 350, y: 312, w: 200, h: 104 },
  receiver: { x: 770, y: 322, w: 170, h: 84 },
  paths: {
    deposit: 'M 147 174 C 147 262, 400 240, 400 312',
    request: 'M 254 112 L 700 112',
    challenge: 'M 700 150 L 254 150',
    claim: 'M 795 174 C 795 262, 500 240, 500 312',
    settle: 'M 550 364 L 770 364',
  },
  label: {
    deposit: [30, 238],
    request: [477, 68],
    challenge: [477, 182],
    claim: [970, 238],
    settle: [660, 392],
  },
  voucherLabelDx: 0,
  voucherLabelDy: -16,
}

const V: Geometry = {
  name: 'v',
  vb: [360, 760],
  lanes: {
    off: { x: 6, y: 8, w: 348, h: 352 },
    on: { x: 6, y: 384, w: 348, h: 368 },
    offLabel: [20, 30],
    onLabel: [20, 406],
  },
  agent: { x: 58, y: 44, w: 244, h: 80 },
  server: { x: 58, y: 254, w: 244, h: 80 },
  vault: { x: 18, y: 476, w: 200, h: 96 },
  receiver: { x: 170, y: 650, w: 160, h: 76 },
  paths: {
    deposit: 'M 58 84 C 16 84, 18 300, 70 476',
    request: 'M 150 124 L 150 254',
    challenge: 'M 210 254 L 210 124',
    claim: 'M 230 334 C 230 420, 160 430, 160 476',
    settle: 'M 115 572 C 115 660, 140 688, 170 688',
  },
  label: {
    deposit: [24, 360],
    request: [56, 196],
    challenge: [222, 196],
    claim: [236, 430],
    settle: [40, 640],
  },
  voucherLabelDx: -48,
  voucherLabelDy: 4,
}

// ----------------------------------------------------------------- diagram ----

function Node({ box, title, sub, kind }: { box: Box; title: string; sub: string; kind: string }) {
  const cx = box.x + 28
  const cy = box.y + box.h / 2
  return (
    <g className={`hiw-node hiw-node-${kind}`}>
      <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={10} className="hiw-node-bg" />
      <rect x={box.x} y={box.y} width={box.w} height={box.h} rx={10} className="hiw-node-stroke" />
      <g className="hiw-icon" transform={`translate(${cx} ${cy})`}>
        {kind === 'agent' && (
          <>
            <rect x={-11} y={-9} width={22} height={18} rx={5} />
            <circle cx={-4.5} cy={0} r={2.2} className="hiw-icon-fill" />
            <circle cx={4.5} cy={0} r={2.2} className="hiw-icon-fill" />
            <path d="M0 -9 V -14" />
          </>
        )}
        {kind === 'server' && (
          <>
            <rect x={-11} y={-12} width={22} height={10} rx={3} />
            <rect x={-11} y={2} width={22} height={10} rx={3} />
            <circle cx={-6} cy={-7} r={1.6} className="hiw-icon-fill" />
            <circle cx={-6} cy={7} r={1.6} className="hiw-icon-fill" />
          </>
        )}
        {kind === 'vault' && (
          <>
            <rect x={-12} y={-11} width={24} height={22} rx={4} />
            <circle cx={0} cy={0} r={5.5} />
            <path d="M0 -5.5 V 5.5 M -5.5 0 H 5.5" />
          </>
        )}
        {kind === 'receiver' && (
          <>
            <circle cx={0} cy={0} r={11} />
            <path d="M -5 0.5 L -1.5 4 L 5.5 -3.5" />
          </>
        )}
      </g>
      <text x={box.x + 52} y={cy - 4} className="hiw-node-title">{title}</text>
      <text x={box.x + 52} y={cy + 14} className="hiw-node-sub">{sub}</text>
    </g>
  )
}

function Diagram({ g, active, animate }: { g: Geometry; active: number; animate: boolean }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const onScreen = useOnScreen(svgRef)

  useEffect(() => {
    const svg = svgRef.current as (SVGSVGElement & { pauseAnimations?: () => void; unpauseAnimations?: () => void }) | null
    if (!svg) return
    if (onScreen && animate) svg.unpauseAnimations?.()
    else svg.pauseAnimations?.()
  }, [onScreen, animate])

  const [vw, vh] = g.vb
  const cls = `hiw-svg hiw-svg-${g.name} ${active === 0 ? 'step-all' : `step-${active}`}`
  const dur = 4.8

  return (
    <svg ref={svgRef} viewBox={`0 0 ${vw} ${vh}`} className={cls} role="img" aria-label="Diagram: the agent deposits into the on-chain channel once, pays each HTTP request with a signed off-chain voucher, the server claims the latest voucher in one transaction, and settle pays the receiver.">
      {/* lanes */}
      <rect x={g.lanes.off.x} y={g.lanes.off.y} width={g.lanes.off.w} height={g.lanes.off.h} rx={12} className="hiw-lane hiw-lane-off" />
      <rect x={g.lanes.on.x} y={g.lanes.on.y} width={g.lanes.on.w} height={g.lanes.on.h} rx={12} className="hiw-lane hiw-lane-on" />
      <text x={g.lanes.offLabel[0]} y={g.lanes.offLabel[1]} className="hiw-lane-label">OFF-CHAIN · HTTP</text>
      <text x={g.lanes.onLabel[0]} y={g.lanes.onLabel[1]} className="hiw-lane-label hiw-lane-label-on">ON-CHAIN · AEVUM L2 · CHAIN 44005</text>

      {/* tracks */}
      <g data-step="1" className="hiw-flow hiw-flow-deposit">
        <path d={g.paths.deposit} className="hiw-track" />
        <path d={g.paths.deposit} className="hiw-track-flow" />
        <text x={g.label.deposit[0]} y={g.label.deposit[1]} className="hiw-edge-label">1 · deposit (ERC-3009)</text>
      </g>
      <g data-step="2" className="hiw-flow hiw-flow-request">
        <path d={g.paths.request} className="hiw-track" />
        <path d={g.paths.request} className="hiw-track-flow" />
        <text x={g.label.request[0]} y={g.label.request[1]} className="hiw-edge-label" textAnchor={g.name === 'h' ? 'middle' : 'start'}>
          {g.name === 'h' ? '2 · request + signed voucher' : ''}
        </text>
      </g>
      <g data-step="2" className="hiw-flow hiw-flow-challenge">
        <path d={g.paths.challenge} className="hiw-track hiw-track-dashed" />
        <text x={g.label.challenge[0]} y={g.label.challenge[1]} className="hiw-edge-label hiw-edge-label-warn" textAnchor={g.name === 'h' ? 'middle' : 'start'}>
          {g.name === 'h' ? '402 challenge → 200 OK' : '402 / 200'}
        </text>
      </g>
      <g data-step="3" className="hiw-flow hiw-flow-claim">
        <path d={g.paths.claim} className="hiw-track" />
        <path d={g.paths.claim} className="hiw-track-flow" />
        <text x={g.label.claim[0]} y={g.label.claim[1]} className="hiw-edge-label" textAnchor={g.name === 'h' ? 'end' : 'start'}>3 · one claim</text>
      </g>
      <g data-step="4" className="hiw-flow hiw-flow-settle">
        <path d={g.paths.settle} className="hiw-track" />
        <path d={g.paths.settle} className="hiw-track-flow" />
        <text x={g.label.settle[0]} y={g.label.settle[1]} className="hiw-edge-label" textAnchor={g.name === 'h' ? 'middle' : 'start'}>4 · settle</text>
      </g>

      {/* nodes */}
      <Node box={g.agent} title="AI agent" sub="payer · signs vouchers" kind="agent" />
      <Node box={g.server} title="API server" sub="verifies off-chain" kind="server" />
      <Node box={g.vault} title="Channel escrow" sub="x402BatchSettlement" kind="vault" />
      <Node box={g.receiver} title="Receiver" sub="provider payout" kind="receiver" />

      {/* moving particles (SMIL; not rendered for reduced motion) */}
      {animate && (
        <g className="hiw-particles">
          <g data-step="1">
            <g className="hiw-p hiw-p-deposit" opacity={0}>
              <circle r={8} />
              <animateMotion dur="3.2s" repeatCount="indefinite" path={g.paths.deposit} />
              <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.85;1" dur="3.2s" repeatCount="indefinite" />
            </g>
          </g>
          {Array.from({ length: PARTICLES }, (_, i) => {
            const begin = `${(i * dur) / PARTICLES}s`
            return (
              <g key={i} data-step="2">
                <g className="hiw-p hiw-p-voucher" opacity={0}>
                  <circle r={6} />
                  <g transform={`translate(${g.voucherLabelDx} ${g.voucherLabelDy})`}>
                    <rect x={-30} y={-11} width={60} height={18} rx={9} className="hiw-p-pill" />
                    {/* the label grows every lap, so the stream always reads as an increasing cumulative total */}
                    {Array.from({ length: LAPS }, (_, lap) => (
                      <text key={lap} y={2} textAnchor="middle" className="hiw-p-text" opacity={lap === 0 ? 1 : 0}>
                        {VOUCHERS[lap * PARTICLES + i]}
                        <animate
                          attributeName="opacity"
                          calcMode="discrete"
                          values={Array.from({ length: LAPS }, (_, k) => (k === lap ? 1 : 0)).join(';')}
                          keyTimes={Array.from({ length: LAPS }, (_, k) => (k / LAPS).toString()).join(';')}
                          dur={`${dur * LAPS}s`}
                          begin={begin}
                          repeatCount="indefinite"
                        />
                      </text>
                    ))}
                  </g>
                  <animateMotion dur={`${dur}s`} begin={begin} repeatCount="indefinite" path={g.paths.request} />
                  <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.08;0.88;1" dur={`${dur}s`} begin={begin} repeatCount="indefinite" />
                </g>
              </g>
            )
          })}
          <g data-step="2">
            <g className="hiw-p hiw-p-challenge" opacity={0}>
              <rect x={-18} y={-9} width={36} height={18} rx={9} />
              <text y={4} textAnchor="middle">402</text>
              <animateMotion dur={`${dur}s`} begin="0.6s" repeatCount="indefinite" path={g.paths.challenge} keyPoints="0;1;1" keyTimes="0;0.35;1" calcMode="linear" />
              <animate attributeName="opacity" values="0;1;1;0;0" keyTimes="0;0.04;0.3;0.36;1" dur={`${dur}s`} begin="0.6s" repeatCount="indefinite" />
            </g>
          </g>
          <g data-step="3">
            <g className="hiw-p hiw-p-claim" opacity={0}>
              <circle r={11} />
              <circle r={18} className="hiw-p-ring" />
              <animateMotion dur="3.2s" repeatCount="indefinite" path={g.paths.claim} />
              <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.85;1" dur="3.2s" repeatCount="indefinite" />
            </g>
          </g>
          <g data-step="4">
            <g className="hiw-p hiw-p-settle" opacity={0}>
              <circle r={8} />
              <animateMotion dur="2.4s" repeatCount="indefinite" path={g.paths.settle} />
              <animate attributeName="opacity" values="0;1;1;0" keyTimes="0;0.1;0.85;1" dur="2.4s" repeatCount="indefinite" />
            </g>
          </g>
        </g>
      )}
    </svg>
  )
}

// --------------------------------------------------------------- finality ----

function FinalityTimeline() {
  const f = finalityObserved
  const virtualPct = f.verifiedMin ? (f.virtualMin / f.verifiedMin) * 100 : 50
  const tiers = [
    {
      key: 'trusted',
      name: 'Trusted',
      when: f.trustedSecs !== undefined ? `~${f.trustedSecs} s` : 'seconds',
      what: 'Sequencer included the tx',
      policy: 'Claim is journaled and counts, but is watched: each poll re-checks the block hash. New deposits count only as provisional credit, capped per channel.',
      tone: 'trusted',
      pos: 0,
    },
    {
      key: 'virtual',
      name: 'Virtual',
      when: `≤ ${f.virtualMin} min`,
      what: 'Batch sequenced to L1',
      policy: 'Deposits stop being provisional. Rollback is still watched: a changed hash or missing receipt lowers the record to the on-chain value and re-claims.',
      tone: 'virtual',
      pos: virtualPct,
    },
    {
      key: 'verified',
      name: 'Verified',
      when: `≤ ${f.verifiedMin} min`,
      what: 'ZK proof verified on L1',
      policy: 'Final. The journal stops tracking the transaction.',
      tone: 'verified',
      pos: 100,
    },
  ]
  return (
    <div className="hiw-fin reveal">
      <div className="hiw-fin-head">
        <h3 className="hiw-h3">
          Finality on Aevum <span className="hiw-h3-sub">and what the settlement policy does at each tier</span>
        </h3>
        <p className="hiw-fin-src">
          Observed on testnet for claim{' '}
          <code title={f.txHash}>{shortHash(f.txHash)}</code> (block {f.block.toLocaleString('en-US')}), polled every 30 s, so times are
          upper bounds after the claim was mined.
        </p>
      </div>
      <div className="hiw-fin-track" aria-hidden="true">
        <div className="hiw-fin-rail" />
        <div className="hiw-fin-fill" />
        {tiers.map((t) => (
          <span key={t.key} className={`hiw-fin-dot hiw-fin-dot-${t.tone}`} style={{ left: `${t.pos}%` }} />
        ))}
      </div>
      <ol className="hiw-fin-tiers">
        {tiers.map((t, i) => (
          <li key={t.key} className={`hiw-tier lp-card hiw-tier-${t.tone}`} style={{ transitionDelay: `${i * 120}ms` }}>
            <div className="hiw-tier-top">
              <span className="hiw-tier-name">{t.name}</span>
              <span className="hiw-tier-when">{t.when}</span>
            </div>
            <div className="hiw-tier-what">{t.what}</div>
            <p className="hiw-tier-policy">{t.policy}</p>
          </li>
        ))}
      </ol>
      <div className="hiw-guard lp-card">
        <span className="hiw-guard-badge">Deadline guard</span>
        <p>
          When a payer starts a timed withdrawal, the watcher claims at once and the server stops accepting that channel's vouchers. If
          the withdrawal could finalize within the safety margin while the claim is still below trusted, new deposits pause server-wide
          until it is safe again.
        </p>
      </div>
    </div>
  )
}

// ---------------------------------------------------------------- upstream ----

const ORIGIN = [
  {
    key: 'upstream',
    tag: 'Upstream',
    title: 'x402 batch-settlement',
    lead: 'x402-foundation/x402 · Apache-2.0',
    items: [
      'x402BatchSettlement and ERC3009DepositCollector contracts; monetary logic unchanged',
      'Cumulative EIP-712 vouchers, claim, settle, refund, timed withdrawal',
      'TypeScript SDK: batch-settlement client, server and facilitator schemes',
      'Upstream build audited by Cantina (reports in contracts/audits)',
    ],
  },
  {
    key: 'compat',
    tag: 'Aevum compatibility',
    title: 'Ported to Shanghai',
    lead: '4 contract changes · 1 SDK patch',
    items: [
      'evm_version shanghai: no TSTORE / MCOPY on Aevum',
      'Storage ReentrancyGuard instead of the transient one',
      'OpenZeppelin pinned to v5.3.0; ECDSA.recover instead of recoverCalldata',
      'SDK per-chain deployment registry, so clients sign for the Aevum addresses (changes 2 to 4 are not audited)',
    ],
  },
  {
    key: 'new',
    tag: 'New here',
    title: 'Finality-aware settlement policy',
    lead: 'packages/finality · packages/settlement-policy',
    items: [
      'Tracks every claim and settle through trusted → virtual → verified',
      'Rollback detection: lowers the record to the on-chain value and re-claims',
      'Withdrawal watcher: claims at once when a payer starts a timed withdrawal',
      'Deadline guard and provisional credit cap on unconfirmed deposits',
    ],
  },
]

function Origins() {
  return (
    <div className="hiw-origin">
      <h3 className="hiw-h3 reveal">
        What's upstream, what's new <span className="hiw-h3-sub">credit where it is due</span>
      </h3>
      <div className="hiw-origin-grid">
        {ORIGIN.map((o, i) => (
          <article key={o.key} className={`hiw-origin-card lp-card reveal hiw-origin-${o.key}`} style={{ transitionDelay: `${i * 90}ms` }}>
            <span className="hiw-origin-tag">{o.tag}</span>
            <h4>{o.title}</h4>
            <p className="hiw-origin-lead">{o.lead}</p>
            <ul>
              {o.items.map((it) => (
                <li key={it}>{it}</li>
              ))}
            </ul>
          </article>
        ))}
      </div>
    </div>
  )
}

// ----------------------------------------------------------------- section ----

export function HowItWorks() {
  const ref = useReveal<HTMLElement>()
  const reduced = usePrefersReducedMotion()
  const stageRef = useRef<HTMLDivElement>(null)
  const onScreen = useOnScreen(stageRef)
  const [active, setActive] = useState(1)
  const [held, setHeld] = useState(false)

  useEffect(() => {
    if (reduced || !onScreen || held) return
    const id = window.setInterval(() => setActive((s) => (s % STEPS.length) + 1), 3400)
    return () => window.clearInterval(id)
  }, [reduced, onScreen, held])

  useEffect(() => {
    if (!held) return
    const id = window.setTimeout(() => setHeld(false), 9000)
    return () => window.clearTimeout(id)
  }, [held, active])

  const shown = reduced ? 0 : active
  const pick = (n: number) => {
    setActive(n)
    setHeld(true)
  }

  return (
    <section id="how" ref={ref} className="lp-section hiw" aria-labelledby="how-title">
      <div className="lp-wrap">
        <header className="lp-head reveal">
          <span className="lp-eyebrow">How it works</span>
          <h2 id="how-title" className="lp-title">
            Deposit once. <span className="lp-accent">Pay per request with signatures.</span> Claim in one transaction.
          </h2>
          <p className="lp-lede">
            The x402 <code>batch-settlement</code> scheme on Aevum: requests are paid with off-chain vouchers, and the chain only sees the
            deposit, one claim and the settle.
          </p>
        </header>

        <div ref={stageRef} className="hiw-stage lp-card reveal">
          <Diagram g={H} active={shown} animate={!reduced} />
          <Diagram g={V} active={shown} animate={!reduced} />
          <p className="hiw-caption">Voucher amounts in the animation are illustrative cumulative ceilings in tUSD8.</p>
        </div>

        <ol className="hiw-steps" aria-label="The four steps">
          {STEPS.map((s, i) => {
            const on = shown === 0 || shown === s.n
            return (
              <li key={s.n} className="reveal" style={{ transitionDelay: `${i * 80}ms` }}>
                <button
                  type="button"
                  className={`hiw-step lp-card${on ? ' is-active' : ''}`}
                  aria-current={shown === s.n ? 'step' : undefined}
                  onClick={() => pick(s.n)}
                >
                  <span className="hiw-step-num">{s.n}</span>
                  <span className="hiw-step-where">{s.where}</span>
                  <span className="hiw-step-title">{s.title}</span>
                  <span className="hiw-step-body">{s.body}</span>
                  {!reduced && <span className="hiw-step-bar" aria-hidden="true" />}
                </button>
              </li>
            )
          })}
        </ol>

        <FinalityTimeline />
        <Origins />
      </div>
    </section>
  )
}
