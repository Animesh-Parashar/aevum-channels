// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react'
import { formatInt, formatMs, formatSeconds, formatTime } from '../lib/format'
import type { ChainInfo, Decision, OnchainTx, RequestEvent } from '../lib/types'
import { Amount, Badge, MockTag, Row, TxLink, tierTone } from './primitives'

const SHOW_ROWS = 300

/** Live request log (SSE `request` events), newest first. */
export function RequestLog({ requests, total }: { requests: RequestEvent[]; total: number }) {
  const paid = requests.filter((r) => r.status === 200).length
  const refused = requests.length - paid
  // Screen-reader summary, throttled so a 300-request burst isn't read out line by line.
  const [summary, setSummary] = useState('')
  useEffect(() => {
    const id = setTimeout(() => setSummary(`${total} request events received: ${paid} paid, ${refused} answered 402.`), 1500)
    return () => clearTimeout(id)
  }, [total, paid, refused])
  const rows = requests.slice(-SHOW_ROWS).reverse()
  const offset = total - rows.length // number of the oldest shown row − 1
  return (
    <div className="log-wrap">
      <p className="sr-only" aria-live="polite">
        {summary}
      </p>
      <div className="table-scroll" tabIndex={0} role="region" aria-label="Request log, newest first">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Time</th>
              <th scope="col">Status</th>
              <th scope="col" className="r">Charged</th>
              <th scope="col" className="r">Cumulative</th>
              <th scope="col" className="r">Signed ceiling</th>
              <th scope="col" className="r">Latency</th>
              <th scope="col">Note</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td colSpan={8} className="muted empty">
                  No requests yet.
                </td>
              </tr>
            )}
            {rows.map((r, i) => (
              <tr key={offset + rows.length - i} className={r.status === 200 ? '' : 'row-warn'}>
                <td className="num muted">{offset + rows.length - i}</td>
                <td className="num">{formatTime(r.at)}</td>
                <td>{r.status === 200 ? <Badge tone="ok">200 paid</Badge> : <Badge tone="warn">{r.status} {r.status === 402 ? 'payment required' : ''}</Badge>}</td>
                <td className="r"><Amount value={r.charged} symbol={false} /></td>
                <td className="r"><Amount value={r.cumulative} symbol={false} /></td>
                <td className="r"><Amount value={r.signedCeiling} symbol={false} /></td>
                <td className="r num">{formatMs(r.latencyMs)}</td>
                <td className="small">{r.reason ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">Amounts in tUSD8. Showing the latest {Math.min(SHOW_ROWS, requests.length)} of {total} request events received by this page.</p>
    </div>
  )
}

/** Settlement-policy decision log (SSE `decision` events + status snapshot). */
export function DecisionLog({ decisions, filter, limit = 50, label = 'Decision log' }: { decisions: Decision[]; filter?: (d: Decision) => boolean; limit?: number; label?: string }) {
  const list = (filter ? decisions.filter(filter) : decisions).slice(-limit).reverse()
  return (
    <div className="decisions" role="log" aria-live="polite" aria-label={label}>
      {list.length === 0 ? (
        <p className="muted small">No decisions yet.</p>
      ) : (
        <ol>
          {list.map((d) => (
            <li key={`${d.at}|${d.type}|${d.message}`} className={`decision lvl-${d.level}`}>
              <span className="num muted">{formatTime(d.at)}</span>
              <Badge tone={d.level === 'alert' ? 'alert' : d.level === 'warn' ? 'warn' : 'neutral'}>{d.level}</Badge>
              <code className="mono">{d.type}</code>
              <span className="msg">{d.message}</span>
              {d.txHash && (
                <span className="small">
                  <TxLink hash={d.txHash} />
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

export function TxTable({ txs, empty = 'No transactions yet.' }: { txs: OnchainTx[]; empty?: string }) {
  return (
    <div className="table-scroll">
      <table className="table">
        <thead>
          <tr>
            <th scope="col">Kind</th>
            <th scope="col">Transaction</th>
            <th scope="col" className="r">Gas used</th>
            <th scope="col">Finality tier</th>
            <th scope="col" className="r">Block</th>
          </tr>
        </thead>
        <tbody>
          {txs.length === 0 ? (
            <tr>
              <td colSpan={5} className="muted empty">
                {empty}
              </td>
            </tr>
          ) : (
            txs.map((t) => (
              <tr key={t.hash}>
                <td>
                  {t.kind}
                  {t.label && t.label !== t.kind && <span className="small muted tx-label">{t.label}</span>}
                </td>
                <td><TxLink tx={t} /></td>
                <td className="r num">{t.tier === 'pending' ? <span className="muted">pending</span> : formatInt(t.gasUsed)}</td>
                <td>
                  {t.tier ? <Badge tone={tierTone(t.tier)}>{t.tier}</Badge> : 'n/a'}
                  {t.status === 'reverted' && (
                    <>
                      {' '}
                      <Badge tone="alert">reverted</Badge>
                    </>
                  )}
                </td>
                <td className="r num">{t.block ? formatInt(t.block) : 'n/a'}</td>
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  )
}

export function ChainTiers({ chain }: { chain?: ChainInfo }) {
  return (
    <div className="tiers">
      <div className="machine-head">
        <h3>Chain tiers</h3>
        <MockTag />
      </div>
      <dl className="facts facts-grid">
        <Row k="Latest block (trusted)">{formatInt(chain?.latestBlock)}</Row>
        <Row k="Virtual batch">{formatInt(chain?.virtualBatch)}</Row>
        <Row k="Verified batch">{formatInt(chain?.verifiedBatch)}</Row>
        <Row k="Finalized block">{formatInt(chain?.finalizedBlock)}</Row>
        <Row k="Virtual lag">{formatSeconds(chain?.lagSeconds?.virtual)}</Row>
        <Row k="Verified lag">{formatSeconds(chain?.lagSeconds?.verified)}</Row>
        <Row k="Tier source" hint="cdk: zkEVM batch RPCs · tags: safe/finalized block tags (anvil forks) · depth: confirmations">
          {chain?.mode ?? 'n/a'}
        </Row>
      </dl>
    </div>
  )
}
