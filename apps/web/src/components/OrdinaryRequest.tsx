// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react'
import { formatInt, formatMs } from '../lib/format'
import type { QuoteProbe } from '../lib/transport'
import type { RequestEvent } from '../lib/types'
import { Amount, Badge, MockTag } from './primitives'

interface Accept {
  scheme?: string
  network?: string
  amount?: string
  maxAmountRequired?: string
  asset?: string
  payTo?: string
}

function firstAccept(pr: unknown): Accept | undefined {
  const a = (pr as { accepts?: unknown })?.accepts
  return Array.isArray(a) && a.length ? (a[0] as Accept) : undefined
}

/** Step 1: a single 402 → paid round trip, from real request events (plus an optional live probe). */
export function OrdinaryRequest({
  first402,
  firstPaid,
  unpaidProbes,
  probe,
}: {
  first402?: RequestEvent
  firstPaid?: RequestEvent
  /** Server count of unpaid 402 probes (they are counted, not streamed as events). */
  unpaidProbes?: number
  probe: () => Promise<QuoteProbe>
}) {
  const [res, setRes] = useState<QuoteProbe>()
  const [busy, setBusy] = useState(false)
  const accept = firstAccept(res?.paymentRequired)
  return (
    <div className="stack">
      <ol className="exchange">
        <li>
          <span className="who">Agent → API</span>
          <span>
            <code>GET /api/quote?symbol=QDAY</code> with no payment.
          </span>
        </li>
        <li>
          <span className="who">API → Agent</span>
          <span>
            {first402 ? (
              <>
                <Badge tone="warn">{first402.status} Payment Required</Badge> {first402.reason ?? ''} <span className="muted small">({formatMs(first402.latencyMs)})</span>
              </>
            ) : unpaidProbes ? (
              <>
                <Badge tone="warn">402 Payment Required</Badge>{' '}
                <span className="small">
                  the server has answered <strong className="num">{formatInt(unpaidProbes)}</strong> unpaid probes this way (counted, not streamed; send one below to see the
                  body)
                </span>
              </>
            ) : (
              <span className="muted">n/a (no 402 seen yet)</span>
            )}
          </span>
        </li>
        <li>
          <span className="who">Agent → API</span>
          <span>Same request again, now carrying a signed payment (a voucher).</span>
        </li>
        <li>
          <span className="who">API → Agent</span>
          <span>
            {firstPaid ? (
              <>
                <Badge tone="ok">200 OK</Badge> charged <Amount value={firstPaid.charged} />, cumulative <Amount value={firstPaid.cumulative} />{' '}
                <span className="muted small">({formatMs(firstPaid.latencyMs)})</span>
              </>
            ) : (
              <span className="muted">n/a (no paid request seen yet; run step 3)</span>
            )}
          </span>
        </li>
      </ol>
      <MockTag />
      <div className="action">
        <button
          type="button"
          className="btn btn-secondary"
          disabled={busy}
          onClick={async () => {
            setBusy(true)
            try {
              setRes(await probe())
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy ? 'Asking…' : 'Send one unpaid request yourself'}
        </button>
        <div aria-live="polite" className="action-result">
          {res && (
            <div className="result">
              {res.error ? (
                <p className="err">{res.error}</p>
              ) : (
                <>
                  <p>
                    The API answered <strong>HTTP {res.httpStatus}</strong>
                    {res.httpStatus === 402 ? ': it wants a payment before serving the quote.' : '.'}
                  </p>
                  {accept && (
                    <dl className="facts facts-grid">
                      <div className="row"><dt>Scheme</dt><dd><code>{accept.scheme ?? 'n/a'}</code></dd></div>
                      <div className="row"><dt>Network</dt><dd><code>{accept.network ?? 'n/a'}</code></dd></div>
                      <div className="row"><dt>Max price</dt><dd><Amount value={accept.amount ?? accept.maxAmountRequired} /></dd></div>
                    </dl>
                  )}
                  {res.paymentRequired !== undefined && (
                    <details>
                      <summary>Raw payment requirements</summary>
                      <pre className="pre">{JSON.stringify(res.paymentRequired, null, 2)}</pre>
                    </details>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
