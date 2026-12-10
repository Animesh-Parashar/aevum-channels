// SPDX-License-Identifier: Apache-2.0
import { useMemo, useState, type ReactNode } from 'react'
import { ActionButton, DemoContext, DemoDisabledNote, TestnetControlsNote } from './components/ActionButton'
import { ChannelPanel } from './components/ChannelPanel'
import { CostTable } from './components/CostTable'
import { ChainTiers, DecisionLog, RequestLog, TxTable } from './components/logs'
import { OrdinaryRequest } from './components/OrdinaryRequest'
import { AddressLink, Amount, Badge, LabContext, MockTag, TxLink } from './components/primitives'
import { SettlementMachine } from './components/SettlementMachine'
import { StaticLab } from './components/StaticLab'
import { formatInt, formatMs, formatTime } from './lib/format'
import { getDemoToken, setDemoToken, type PostResult, type Transport } from './lib/transport'
import type { Decision, OnchainTx } from './lib/types'
import { pickChannel, useDerived, useLab } from './lib/useLab'
import { Hero } from './landing/Hero'
import { Nav } from './landing/Nav'
import { HowItWorks } from './landing/HowItWorks'
import { Evidence } from './landing/Evidence'
import { TABS, useTab, type TabId } from './lib/useTab'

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
      <strong>MOCK DATA</strong>: this page is replaying a fixture (<code>?mock=1</code>). No server is involved and none of these numbers were measured. Remove{' '}
      <code>?mock=1</code> to use the live server.
    </div>
  )
}

const byKinds = (txs: OnchainTx[], kinds: string[]) => txs.filter((t) => kinds.includes(t.kind))
const matches = (re: RegExp) => (d: Decision) => re.test(d.type) || re.test(d.message)

export function App({ transport }: { transport: Transport }) {
  const { state, post } = useLab(transport)
  const tab = useTab()
  const [selected, setSelected] = useState<string>()
  const { config, status, txs, decisions, requests, run } = state
  const channel = pickChannel(status, requests, selected)
  const lastDecision = decisions.at(-1)
  const { first402, firstPaid } = useDerived(state)
  const lastRunDone = [...decisions].reverse().find((d) => d.type === 'run.done')
  const mode = config?.mode
  const fork = mode === 'fork'

  const runTxs = useMemo(() => {
    if (!run) return undefined
    const set = new Set(run.during)
    return txs.filter((t) => set.has(t.hash.toLowerCase()))
  }, [run, txs])
  const runRequests = run ? requests.slice(run.fromIndex) : []
  const runPaid = runRequests.filter((r) => r.status === 200).length
  const runRejected = runRequests.length - runPaid
  const refusedAfterWithdraw = requests.filter((r) => r.status !== 200 && r.reason && /withdraw/i.test(r.reason)).slice(-5)

  const demo = useMemo(
    () => ({
      post,
      disabled: state.demoDisabled,
      unavailable: state.unavailable,
    }),
    [post, state.demoDisabled, state.unavailable],
  )
  const lab = useMemo(() => ({ config, mock: transport.mock }), [config, transport.mock])

  return (
    <LabContext.Provider value={lab}>
      <DemoContext.Provider value={demo}>
        <a href="#main-content" className="skip">
          Skip to content
        </a>
        <MockBanner mock={transport.mock} />
        <Nav network={config?.network} conn={state.conn} active={tab} />
        {tab === 'overview' && (
          <TabPanel id="overview" label="Overview">
            <Hero network={config?.network} mode={config?.mode} conn={state.conn} settlement={config?.contracts?.settlement} explorer={config?.explorer} />
            <NextTab current="overview" />
          </TabPanel>
        )}
        {tab === 'how' && (
          <TabPanel id="how" label="How it works">
            <HowItWorks />
            <NextTab current="how" />
          </TabPanel>
        )}
        {tab === 'evidence' && (
          <TabPanel id="evidence" label="Evidence">
            <Evidence explorer={config?.explorer} />
            <NextTab current="evidence" />
          </TabPanel>
        )}
        {tab === 'lab' && transport.static && (
          <TabPanel id="lab" label="Lab">
            <StaticLab />
          </TabPanel>
        )}
        {tab === 'lab' && !transport.static && (
          <TabPanel id="lab" label="Lab">
            <section className="lab" aria-labelledby="lab-title">
              <div className="lab-head">
                <p className="section-kicker">Live lab</p>
                <h2 id="lab-title">
                  Run the mechanism, <span className="grad-text">step by step</span>
                </h2>
                <p className="intro">
                  Every control below talks to the demo server, and every number comes from its <code>/api/status</code> and <code>/api/events</code>. Run paid requests, claim,
                  settle, try an over-claim, start a withdrawal, and watch the settlement policy react across Aevum's trusted → virtual → verified tiers.
                </p>
                <div className="meta" aria-label="Connection">
                  <MetaItem k="Network">
                    {config ? (
                      <>
                        {config.network ?? 'n/a'} {mode && <Badge tone={fork ? 'warn' : 'info'}>{fork ? 'local fork of Aevum testnet' : mode}</Badge>}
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

              <div className="layout">
                <div className="side">
                  <ChannelPanel channel={channel} status={status} lastDecision={lastDecision} channels={status?.channels ?? []} onSelect={setSelected} />
                </div>
                <div id="steps" className="steps">
                  <DemoDisabledNote />
                  {config?.demoControls === 'token' && !transport.mock && <DemoTokenInput />}
                  <TestnetControlsNote mode={mode} />

                  <Step
                    n={1}
                    title="An ordinary paid request"
                    lead={
                      <p>
                        x402 reuses HTTP status <strong>402 Payment Required</strong>. The first call gets a 402 that lists what the API accepts; the agent signs a payment and
                        repeats the call. Below is the first such pair this server reported.
                      </p>
                    }
                  >
                    <OrdinaryRequest first402={first402} firstPaid={firstPaid} unpaidProbes={status?.requests?.unpaidProbes} probe={() => transport.probeQuote()} />
                  </Step>

                  <Step
                    n={2}
                    title="Open a funded channel"
                    lead={
                      <p>
                        Instead of paying per request on-chain, the agent locks a deposit in the settlement contract once. That escrow backs every voucher it signs afterwards. The
                        demo agent opens a channel automatically the first time it runs (step 3).
                      </p>
                    }
                  >
                    <dl className="facts facts-grid">
                      <div className="row">
                        <dt>Deposited</dt>
                        <dd>
                          {channel && channel.deposited == null ? <span className="small muted">not observed by this server process</span> : <Amount value={channel?.deposited} />}
                          <span className="hint">sum of Deposited events</span>
                        </dd>
                      </div>
                      <div className="row">
                        <dt>Escrow balance</dt>
                        <dd>
                          <Amount value={channel?.escrow} />
                          <span className="hint">on-chain channel balance</span>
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
                        Each request now carries a voucher: a signature saying “you may claim up to <em>this</em> cumulative amount”. The server checks the signature off-chain and
                        serves the request, with no transaction per request. The price varies per request (up to <Amount value={config?.price?.max} />
                        ), so the <em>signed ceiling</em> can be higher than what was actually charged.
                      </p>
                    }
                  >
                    <ActionButton action="agent/run" body={{ requests: RUN_REQUESTS }}>
                      Run {RUN_REQUESTS} paid requests
                    </ActionButton>
                    <div className="counters" aria-live="polite">
                      {run ? (
                        <>
                          <p className="counter">
                            On-chain transactions during these requests: <strong className="num">{runTxs ? runTxs.length : 'n/a'}</strong>
                            {runTxs && runTxs.length > 0 && (
                              <span className="small muted"> ({runTxs.map((t) => (t.kind === 'deposit' ? 'deposit opening the channel' : t.kind)).join(', ')})</span>
                            )}
                          </p>
                          <p className="small">
                            {run.active ? <Badge tone="info">running</Badge> : <Badge tone="ok">done</Badge>} {runPaid} of {run.requested} paid
                            {runRejected > 0 ? `, ${runRejected} refused` : ''}
                            {run.done && (
                              <>
                                {' '}
                                · server: <code className="mono">run.done</code> “{run.done.message}”
                              </>
                            )}
                          </p>
                        </>
                      ) : lastRunDone ? (
                        <p className="small">
                          Last run on this server ({formatTime(lastRunDone.at)}
                          ): “{lastRunDone.message}”. Start a run here to count the on-chain transactions it causes.
                        </p>
                      ) : (
                        <p className="small muted">No agent run yet.</p>
                      )}
                    </div>
                    <dl className="facts facts-grid">
                      <div className="row">
                        <dt>Paid-request attempts</dt>
                        <dd className="num">
                          {formatInt(status?.requests?.total)}
                          <span className="hint">requests that carried a payment</span>
                        </dd>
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
                        <dt>Unpaid 402 probes</dt>
                        <dd className="num">
                          {formatInt(status?.requests?.unpaidProbes)}
                          <span className="hint">first call of each request, before the voucher</span>
                        </dd>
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
                        The provider turns the latest voucher into money with one <strong>claim</strong> transaction (it covers every request so far), then <strong>settle</strong>{' '}
                        pays the claimed total out to its address. The server does this on a schedule
                        {config?.policy?.claimIntervalSecs
                          ? ` (claim every ${config.policy.claimIntervalSecs} s, settle every ${config.policy.settleIntervalSecs ?? 'n/a'} s)`
                          : ''}
                        ; the buttons do it now.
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
                        Gas of a full channel lifecycle, next to x402's <code>exact</code> scheme, which sends one token transfer per paid request. The first table comes from the
                        benchmark receipts in <code>bench/results</code>; the second from this server session's own transactions. Every number carries its source label.
                      </p>
                    }
                  >
                    <CostTable txs={txs} paid={status?.requests?.paid} bench={state.bench} benchError={state.benchError} mode={mode} />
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
                    <ActionButton action="attack/overclaim" variant="danger" renderResult={(r) => <OverclaimResult r={r} />}>
                      Try an over-claim
                    </ActionButton>
                    <DecisionLog decisions={decisions} filter={matches(/overclaim|over-claim|ClaimExceedsCeiling/i)} limit={5} label="Over-claim outcome" />
                    <TxTable
                      txs={byKinds(txs, ['attack'])}
                      empty={fork ? 'No over-claim transaction sent yet.' : 'On testnet the over-claim is only simulated (eth_call); no transaction is sent.'}
                    />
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
                          {config?.policy?.withdrawDelay ? ` (${Math.round(config.policy.withdrawDelay / 60)} min delay)` : ''}. The server's watcher sees it, claims everything
                          accepted immediately, and refuses new vouchers on that channel. <strong>Refund</strong> closes the channel cooperatively and returns the unused escrow.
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
                    <div className="sub-box">
                      <h3 className="h-small">Paying on the withdrawing channel</h3>
                      <p className="small">
                        After a withdrawal starts, the built-in agent moves to a fresh channel, so the refusal never shows on its own. This button makes the agent deliberately sign
                        one more voucher on the channel with the pending withdrawal and send it. The server should answer <strong>402</strong>{' '}
                        <code>invalid_batch_settlement_evm_withdrawal_pending</code>. No transaction is sent.
                      </p>
                      <ActionButton action="agent/stale-voucher" variant="danger" renderResult={(r) => <StaleVoucherResult r={r} />}>
                        Try to pay on the withdrawing channel
                      </ActionButton>
                    </div>
                    <h3 className="h-small">Policy reaction</h3>
                    <DecisionLog
                      decisions={decisions}
                      filter={matches(/^withdraw\.|claim\.triggered|deadline|agent\.|refund|run\.done/i)}
                      limit={8}
                      label="Withdrawal and recovery decisions"
                    />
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
                        Money moves through five states. Until a claim is <em>verified</em> on L1, a rollback of Aevum's trusted state could undo it; the policy tracks each claim
                        and re-claims if it disappears.
                      </p>
                    }
                  >
                    <SettlementMachine channel={channel} settled={status?.receiver?.settled} depositsPaused={status?.depositsPaused} lastDecision={lastDecision} />
                    <ChainTiers chain={status?.chain} />
                    <div className="sub-box">
                      <h3 className="h-small">Deposit guard</h3>
                      <p className="small">
                        New deposits are refused (HTTP 402 <code>aevum_deposits_paused</code>) when the deadline guard trips or the operator pauses them. Vouchers on channels that
                        are already funded are still served. Currently:{' '}
                        {status?.depositsPaused === undefined ? 'n/a' : status.depositsPaused ? <Badge tone="warn">paused</Badge> : <Badge tone="ok">accepted</Badge>}
                      </p>
                      <ActionButton action="deposits/pause" body={{ paused: !status?.depositsPaused }} variant="secondary">
                        {status?.depositsPaused ? 'Resume new deposits' : 'Pause new deposits'}
                      </ActionButton>
                      <DecisionLog decisions={decisions} filter={matches(/^deposits\.|admission\./i)} limit={5} label="Deposit guard decisions" />
                    </div>
                    {fork && (
                      <div className="fork-box">
                        <h3 className="h-small">
                          Fork-only control <Badge tone="warn">local fork</Badge>
                        </h3>
                        <p className="small">
                          Snapshot the fork, let the server claim, then revert the snapshot: the claim vanishes as if Aevum's trusted state had rolled back. Watch the reconciler
                          lower the channel row and claim again.
                        </p>
                        <div className="actions">
                          <ActionButton action="fork/rollback-claim" variant="danger" renderResult={(r) => <RollbackResult r={r} />}>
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
                </div>
              </div>
            </section>
          </TabPanel>
        )}
        <footer className="foot">
          <div className="foot-row">
            <span className="foot-brand">
              Aevum <span className="grad-text">Channels</span>
            </span>
            <nav className="foot-links" aria-label="Footer">
              <a href="https://github.com/Animesh-Parashar/aevum-channels" target="_blank" rel="noreferrer">
                GitHub
              </a>
              <a href="https://github.com/x402-foundation/x402" target="_blank" rel="noreferrer">
                Upstream x402
              </a>
              <a href={config?.explorer ?? 'https://explorer-test.qday.info'} target="_blank" rel="noreferrer">
                Aevum testnet explorer
              </a>
            </nav>
          </div>
          <p className="small muted">
            Apache-2.0 · Builds on x402's batch-settlement contracts and SDK (Apache-2.0). Lab numbers come from the server's <code>/api/status</code> and <code>/api/events</code>;
            “n/a” means the server has not reported it.
          </p>
        </footer>
      </DemoContext.Provider>
    </LabContext.Provider>
  )
}

function DemoTokenInput() {
  const [token, setToken] = useState(getDemoToken)
  return (
    <div className="note">
      <label className="small">
        This server protects its demo controls with a token. Demo token{' '}
        <input
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => {
            setToken(e.target.value)
            setDemoToken(e.target.value.trim())
          }}
          aria-describedby="demo-token-hint"
        />
      </label>{' '}
      <span id="demo-token-hint" className="small muted">
        kept in this tab only (sessionStorage), sent as <code>x-demo-token</code>
      </span>
    </div>
  )
}

function StaleVoucherResult({ r }: { r: PostResult }) {
  const b = r.body
  if (b.status === undefined) return null
  const refused = b.status === 402 && b.reason === 'invalid_batch_settlement_evm_withdrawal_pending'
  return (
    <dl className="facts facts-grid result-facts">
      <div className="row">
        <dt>Server answer</dt>
        <dd>
          <Badge tone={refused ? 'ok' : 'alert'}>HTTP {b.status}</Badge> {b.reason && <code className="mono">{b.reason}</code>}
        </dd>
      </div>
      <div className="row">
        <dt>Channel</dt>
        <dd>
          {b.channelId ? (
            <code className="mono" title={b.channelId}>
              {b.channelId.slice(0, 10)}…
            </code>
          ) : (
            'n/a'
          )}
        </dd>
      </div>
      <div className="row">
        <dt>Voucher ceiling</dt>
        <dd>
          <Amount value={str(b.result?.signedCeiling)} />
        </dd>
      </div>
    </dl>
  )
}

const str = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : undefined)

function OverclaimResult({ r }: { r: PostResult }) {
  const x = r.body.result
  if (!x) return null
  return (
    <dl className="facts facts-grid result-facts">
      <div className="row">
        <dt>Signed ceiling</dt>
        <dd>
          <Amount value={str(x.signedCeiling)} />
        </dd>
      </div>
      <div className="row">
        <dt>Attempted claim</dt>
        <dd>
          <Amount value={str(x.attemptedTotalClaimed)} />
        </dd>
      </div>
      <div className="row">
        <dt>Simulation</dt>
        <dd>{str(x.simulatedRevert) ? <Badge tone={x.simulatedRevert === 'ClaimExceedsCeiling' ? 'ok' : 'alert'}>reverted: {str(x.simulatedRevert)}</Badge> : 'n/a'}</dd>
      </div>
      <div className="row">
        <dt>Sent tx</dt>
        <dd>
          {r.body.txHash ? (
            <>
              <TxLink hash={r.body.txHash} /> {str(x.receiptStatus) && <Badge tone={x.receiptStatus === 'reverted' ? 'ok' : 'alert'}>{str(x.receiptStatus)}</Badge>}
              {str(x.gasUsed) && <span className="small muted"> gas {formatInt(x.gasUsed)}</span>}
            </>
          ) : (
            <span className="small muted">not sent (simulation only)</span>
          )}
        </dd>
      </div>
    </dl>
  )
}

function RollbackResult({ r }: { r: PostResult }) {
  const x = r.body.result as
    | {
        rolledBackClaims?: string[]
        reclaimTxs?: string[]
        rowsBefore?: { id: string; totalClaimed?: string }[]
        onchainAfterRevert?: { id: string; totalClaimed?: string }[]
        rowsAfter?: { id: string; totalClaimed?: string }[]
      }
    | undefined
  if (!x) return null
  const ids = (x.rowsBefore ?? []).map((row) => row.id)
  const find = (list: { id: string; totalClaimed?: string }[] | undefined, id: string) => list?.find((row) => row.id === id)?.totalClaimed
  return (
    <div className="result-facts">
      <p className="small">
        Rolled back: {(x.rolledBackClaims ?? []).length ? x.rolledBackClaims!.map((h) => <TxLink key={h} hash={h} />) : 'n/a'} · Re-claimed:{' '}
        {(x.reclaimTxs ?? []).length ? x.reclaimTxs!.map((h) => <TxLink key={h} hash={h} />) : 'none'}
      </p>
      {ids.length > 0 && (
        <div className="table-scroll">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Channel</th>
                <th scope="col" className="r">
                  Server row before
                </th>
                <th scope="col" className="r">
                  On-chain after revert
                </th>
                <th scope="col" className="r">
                  Server row after
                </th>
              </tr>
            </thead>
            <tbody>
              {ids.map((id) => (
                <tr key={id}>
                  <td>
                    <code className="mono" title={id}>
                      {id.slice(0, 10)}…
                    </code>
                  </td>
                  <td className="r">
                    <Amount value={find(x.rowsBefore, id)} symbol={false} />
                  </td>
                  <td className="r">
                    <Amount value={find(x.onchainAfterRevert, id)} symbol={false} />
                  </td>
                  <td className="r">
                    <Amount value={find(x.rowsAfter, id)} symbol={false} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

function TabPanel({ id, label, children }: { id: TabId; label: string; children: ReactNode }) {
  return (
    <main id="main-content" data-tab={id} className="tab-panel" aria-label={label} tabIndex={-1}>
      {children}
    </main>
  )
}

function NextTab({ current }: { current: TabId }) {
  const i = TABS.findIndex((t) => t.id === current)
  const next = TABS[i + 1]
  if (!next) return null
  return (
    <div className="tab-next">
      <a href={`#${next.id}`}>
        <span>
          <small>Next</small>
          {next.label}
        </span>
        <span aria-hidden="true">→</span>
      </a>
    </div>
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
  if (conn === 'static') return <Badge>static preview</Badge>
  if (conn === 'reconnecting') return <Badge tone="warn">reconnecting…</Badge>
  return <Badge>connecting…</Badge>
}
