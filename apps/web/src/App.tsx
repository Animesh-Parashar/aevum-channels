// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState, type ReactNode } from 'react'
import { ActionButton, DemoContext, DemoDisabledNote } from './components/ActionButton'
import { ChannelPanel } from './components/ChannelPanel'
import { CostTable } from './components/CostTable'
import { ChainTiers, DecisionLog, RequestLog, TxTable } from './components/logs'
import { OrdinaryRequest } from './components/OrdinaryRequest'
import { AddressLink, Amount, Badge, LabContext, MockTag } from './components/primitives'
import { SettlementMachine } from './components/SettlementMachine'
import { formatInt, formatMs } from './lib/format'
import type { Transport } from './lib/transport'
import type { Decision, OnchainTx } from './lib/types'
import { pickChannel, useDerived, useLab } from './lib/useLab'

const RUN_REQUESTS = 300

function Step({ n, title, children, lead }: { n: number; title: string; lead: ReactNode; children: ReactNode }) {
  const id = `step-${n}`
  return (
    <section className="step" aria-labelledby={`${id}-title`} id={id}>
      <h2 id={`${id}-title`}>
        <span className="step-n" aria-hidden="true">
          {n}
        </span>
        <span>
          <span className="sr-only">Step {n}: </span>
          {title}
        </span>
      </h2>
      <div className="lead">{lead}</div>
      {children}
    </section>
  )
}

export function MockBanner({ mock }: { mock: boolean }) {
  if (!mock) return null
  return (
    <div className="mock-banner" role="note">
      <strong>MOCK DATA</strong> — this page is replaying a fixture (<code>?mock=1</code>). No server is involved and none of these numbers were measured. Remove{' '}
      <code>?mock=1</code> to use the live server.
    </div>
  )
}

const byKinds = (txs: OnchainTx[], kinds: string[]) => txs.filter((t) => kinds.includes(t.kind))
const matches = (re: RegExp) => (d: Decision) => re.test(d.type) || re.test(d.message)

export function App({ transport }: { transport: Transport }) {
  const { state, post } = useLab(transport)
  const [selected, setSelected] = useState<string>()
  const { config, status, txs, decisions, requests, run } = state
  const channel = pickChannel(status, requests, selected)
  const lastDecision = decisions.at(-1)
  const { first402, firstPaid } = useDerived(state)
  const mode = config?.mode
  const fork = mode === 'fork'

  const runTxs = useMemo(() => {
    if (!run) return undefined
    const set = new Set(run.during)
    return txs.filter((t) => set.has(t.hash.toLowerCase()))
  }, [run, txs])
  const runRequests = run ? requests.slice(run.fromIndex) : []
  const runPaid = runRequests.filter((r) => r.status === 200).length
  const refusedAfterWithdraw = requests.filter((r) => r.status !== 200 && r.reason && /withdraw/i.test(r.reason)).slice(-5)

  const demo = useMemo(() => ({ post, disabled: state.demoDisabled, unavailable: state.unavailable }), [post, state.demoDisabled, state.unavailable])
  const lab = useMemo(() => ({ config, mock: transport.mock }), [config, transport.mock])

  return (
    <LabContext.Provider value={lab}>
      <DemoContext.Provider value={demo}>
        <a href="#steps" className="skip">
          Skip to the steps
        </a>
        <MockBanner mock={transport.mock} />
        <header className="hero">
          <div className="hero-inner">
            <p className="eyebrow">Payment lab</p>
            <h1>Aevum Channels</h1>
            <p className="intro">
              AI agents pay an API per request with <strong>x402</strong>. Normally every paid request is its own on-chain stablecoin transaction. Here the agent{' '}
              <strong>deposits tUSD8 once</strong> into an on-chain channel, then pays each request with an <strong>off-chain voucher</strong> — a signature over the running
              total. The API provider later <strong>claims and settles many requests in one transaction</strong>. This is x402's <code>batch-settlement</code> scheme, running on
              QDay Aevum.
            </p>
            <p className="intro">
              Aevum confirms transactions in three stages — <em>trusted</em> (≈ 1 s), <em>virtual</em> (≈ 30 min) and <em>verified</em> (≈ 75–96 min). The server's settlement
              policy tracks its claims through those stages, re-claims if a claim is rolled back, and claims immediately when the agent starts a withdrawal.
            </p>
            <div className="meta" aria-label="Connection">
              <MetaItem k="Network">
                {config ? (
                  <>
                    {config.network ?? '—'} {mode && <Badge tone={fork ? 'warn' : 'info'}>{fork ? 'local fork of Aevum testnet' : mode}</Badge>}
                  </>
                ) : (
                  <span className="muted">{state.configError ? `config unavailable (${state.configError})` : 'loading…'}</span>
                )}
              </MetaItem>
              <MetaItem k="Live updates">
                <ConnBadge conn={state.conn} />
              </MetaItem>
              <MetaItem k="Settlement contract">
                <AddressLink address={config?.contracts?.settlement} />
              </MetaItem>
              <MetaItem k="Receiver">
                <AddressLink address={config?.receiver} />
              </MetaItem>
            </div>
            {state.statusError && <p className="result err">Could not load status: {state.statusError}. Retrying.</p>}
          </div>
        </header>

        <div className="layout">
          <div className="side">
            <ChannelPanel channel={channel} status={status} lastDecision={lastDecision} channels={status?.channels ?? []} onSelect={setSelected} />
          </div>
          <main id="steps" className="steps">
            <DemoDisabledNote />

            <Step
              n={1}
              title="An ordinary paid request"
              lead={
                <p>
                  x402 reuses HTTP status <strong>402 Payment Required</strong>. The first call gets a 402 that lists what the API accepts; the agent signs a payment and repeats the
                  call. Below is the first such pair this server reported.
                </p>
              }
            >
              <OrdinaryRequest first402={first402} firstPaid={firstPaid} probe={() => transport.probeQuote()} />
            </Step>

            <Step
              n={2}
              title="Open a funded channel"
              lead={
                <p>
                  Instead of paying per request on-chain, the agent locks a deposit in the settlement contract once. That escrow backs every voucher it signs afterwards. The demo
                  agent opens a channel automatically the first time it runs (step 3).
                </p>
              }
            >
              <dl className="facts facts-grid">
                <div className="row">
                  <dt>Escrow balance</dt>
                  <dd>
                    <Amount value={channel?.escrow} />
                  </dd>
                </div>
                <div className="row">
                  <dt>Payer (agent)</dt>
                  <dd>
                    <AddressLink address={channel?.payer} />
                  </dd>
                </div>
                <div className="row">
                  <dt>Token</dt>
                  <dd>
                    <AddressLink address={config?.contracts?.token} />
                  </dd>
                </div>
              </dl>
              <MockTag />
              <TxTable txs={byKinds(txs, ['deposit'])} empty="No deposit yet." />
            </Step>

            <Step
              n={3}
              title="Pay hundreds of requests with vouchers"
              lead={
                <p>
                  Each request now carries a voucher: a signature saying “you may claim up to <em>this</em> cumulative amount”. The server checks the signature off-chain and serves
                  the request — no transaction per request. The price varies per request (up to <Amount value={config?.price?.max} />
                  ), so the <em>signed ceiling</em> can be higher than what was actually charged.
                </p>
              }
            >
              <ActionButton action="agent/run" body={{ requests: RUN_REQUESTS }}>
                Run {RUN_REQUESTS} paid requests
              </ActionButton>
              <div className="counters" aria-live="polite">
                <p className="counter">
                  On-chain transactions during these requests: <strong className="num">{runTxs ? runTxs.length : '—'}</strong>
                  {runTxs && runTxs.length > 0 && <span className="small muted"> ({runTxs.map((t) => t.kind).join(', ')})</span>}
                  {run && (
                    <span className="small muted">
                      {' '}
                      · {runPaid} of {run.requested} paid {run.active ? '(running…)' : ''}
                    </span>
                  )}
                </p>
              </div>
              <dl className="facts facts-grid">
                <div className="row">
                  <dt>Requests (server count)</dt>
                  <dd className="num">{formatInt(status?.requests?.total)}</dd>
                </div>
                <div className="row">
                  <dt>Paid</dt>
                  <dd className="num">{formatInt(status?.requests?.paid)}</dd>
                </div>
                <div className="row">
                  <dt>Rejected</dt>
                  <dd className="num">{formatInt(status?.requests?.rejected)}</dd>
                </div>
                <div className="row">
                  <dt>Latency p50 / p95</dt>
                  <dd className="num">
                    {formatMs(status?.requests?.p50ms)} / {formatMs(status?.requests?.p95ms)}
                  </dd>
                </div>
              </dl>
              <MockTag />
              <RequestLog requests={requests} total={state.requestCount} />
            </Step>

            <Step
              n={4}
              title="Claim and settle"
              lead={
                <p>
                  The provider turns the latest voucher into money with one <strong>claim</strong> transaction (it covers every request so far), then <strong>settle</strong> pays
                  the claimed total out to its address. The server does this on a schedule
                  {config?.policy?.claimIntervalSecs ? ` (claim every ${config.policy.claimIntervalSecs} s, settle every ${config.policy.settleIntervalSecs ?? '—'} s)` : ''}; the
                  buttons do it now.
                </p>
              }
            >
              <div className="actions">
                <ActionButton action="claim">Claim now</ActionButton>
                <ActionButton action="settle" variant="secondary">
                  Settle now
                </ActionButton>
              </div>
              <MockTag />
              <TxTable txs={byKinds(txs, ['claim', 'settle'])} empty="No claim or settle transactions yet." />
            </Step>

            <Step
              n={5}
              title="Measured cost vs a per-request baseline"
              lead={
                <p>
                  Gas actually used by this session's channel transactions, next to x402's <code>exact</code> scheme, which sends one token transfer per paid request. Only numbers
                  the server reports are shown.
                </p>
              }
            >
              <CostTable txs={txs} paid={status?.requests?.paid} />
            </Step>

            <Step
              n={6}
              title="Safety: an over-claim is rejected"
              lead={
                <p>
                  The provider can never take more than the agent signed for. This button makes the server try to claim more than the latest voucher's ceiling; the contract
                  should revert with <code>ClaimExceedsCeiling</code>.
                </p>
              }
            >
              <ActionButton action="attack/overclaim" variant="danger">
                Try an over-claim
              </ActionButton>
              <DecisionLog decisions={decisions} filter={matches(/overclaim|over-claim|ClaimExceedsCeiling|revert/i)} limit={5} label="Over-claim outcome" />
            </Step>

            <Step
              n={7}
              title="Recovery and withdrawal"
              lead={
                <>
                  <p>
                    <strong>Recovery:</strong> wipe the agent's local voucher state; it recovers the running total from the server and keeps paying.
                  </p>
                  <p>
                    <strong>Withdrawal:</strong> the agent can start a timed withdrawal
                    {config?.policy?.withdrawDelay ? ` (${Math.round(config.policy.withdrawDelay / 60)} min delay)` : ''}. The server's watcher sees it, claims everything accepted
                    immediately, and refuses new vouchers on that channel. <strong>Refund</strong> closes the channel cooperatively and returns the unused escrow.
                  </p>
                </>
              }
            >
              <div className="actions">
                <ActionButton action="agent/reset-state" variant="secondary">
                  Reset agent state (recovery)
                </ActionButton>
                <ActionButton action="withdraw/initiate" variant="secondary">
                  Initiate withdrawal
                </ActionButton>
                <ActionButton action="refund" variant="secondary">
                  Refund
                </ActionButton>
              </div>
              <h3 className="h-small">Policy reaction</h3>
              <DecisionLog decisions={decisions} filter={matches(/^withdraw\.|claim\.triggered|deposits?\.|deadline|agent\.|refund/i)} limit={8} label="Withdrawal and recovery decisions" />
              {refusedAfterWithdraw.length > 0 && (
                <p className="small">
                  Vouchers refused after withdrawal: <strong className="num">{refusedAfterWithdraw.length}</strong> (latest: “{refusedAfterWithdraw.at(-1)?.reason}”)
                </p>
              )}
              <TxTable txs={byKinds(txs, ['initiateWithdraw', 'finalizeWithdraw', 'refund'])} empty="No withdrawal or refund transactions yet." />
            </Step>

            <Step
              n={8}
              title="Aevum settlement policy"
              lead={
                <p>
                  Money moves through five states. Until a claim is <em>verified</em> on L1, a rollback of Aevum's trusted state could undo it; the policy tracks each claim and
                  re-claims if it disappears.
                </p>
              }
            >
              <SettlementMachine channel={channel} settled={status?.receiver?.settled} depositsPaused={status?.depositsPaused} lastDecision={lastDecision} />
              <ChainTiers chain={status?.chain} />
              {fork && (
                <div className="fork-box">
                  <h3 className="h-small">
                    Fork-only control <Badge tone="warn">local fork</Badge>
                  </h3>
                  <p className="small">
                    Snapshot the fork, let the server claim, then revert the snapshot: the claim vanishes as if Aevum's trusted state had rolled back. Watch the reconciler lower
                    the channel row and claim again.
                  </p>
                  <div className="actions">
                    <ActionButton action="fork/rollback-claim" variant="danger">
                      Simulate a rolled-back claim
                    </ActionButton>
                    <ActionButton action="fork/warp" body={{ seconds: 7300 }} variant="secondary">
                      Advance fork time 7300 s
                    </ActionButton>
                  </div>
                  <DecisionLog decisions={decisions} filter={matches(/rolled|row\.lowered|reorg|claim\./i)} limit={6} label="Rollback reconciliation" />
                </div>
              )}
              <h3 className="h-small">
                Decision log <MockTag />
              </h3>
              <DecisionLog decisions={decisions} />
            </Step>
          </main>
        </div>
        <footer className="foot">
          <p className="small muted">
            Aevum Channels · Apache-2.0 · Every number on this page comes from the server's <code>/api/status</code> and <code>/api/events</code>; “—” means the server has not
            reported it.
          </p>
        </footer>
      </DemoContext.Provider>
    </LabContext.Provider>
  )
}

function MetaItem({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="meta-item">
      <span className="meta-k">{k}</span>
      <span className="meta-v">{children}</span>
    </div>
  )
}

function ConnBadge({ conn }: { conn: string }) {
  if (conn === 'open') return <Badge tone="ok">connected</Badge>
  if (conn === 'mock') return <Badge tone="warn">mock replay</Badge>
  if (conn === 'reconnecting') return <Badge tone="warn">reconnecting…</Badge>
  return <Badge>connecting…</Badge>
}
