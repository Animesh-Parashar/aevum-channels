// SPDX-License-Identifier: Apache-2.0
import { createContext, useContext, useState } from 'react'
import type { PostResult } from '../lib/transport'
import type { DemoAction, DemoResponse } from '../lib/types'
import { TxLink } from './primitives'

export interface DemoCtx {
  post: (action: DemoAction, body?: unknown) => Promise<PostResult>
  disabled: boolean
  unavailable: DemoAction[]
}

export const DemoContext = createContext<DemoCtx>({ post: async () => ({ httpStatus: 0, body: { ok: false } }), disabled: true, unavailable: [] })

/** Plain-language rendering of a demo-control response. */
export function ResultLine({ res }: { res: { httpStatus: number; body: DemoResponse } }) {
  const { body } = res
  if (body.ok) {
    return (
      <p className="result ok">
        <strong>Done.</strong> {body.message}
        {body.txHash && (
          <>
            {' '}
            Transaction: <TxLink hash={body.txHash} />
          </>
        )}
      </p>
    )
  }
  return (
    <p className="result err">
      <strong>{res.httpStatus === 0 ? 'Server unreachable.' : 'The server refused or the call failed.'}</strong> {body.error ?? body.message ?? `HTTP ${res.httpStatus}`}
    </p>
  )
}

export function ActionButton({
  action,
  body,
  children,
  onResult,
  variant = 'primary',
  describedBy,
  renderResult,
}: {
  action: DemoAction
  body?: unknown
  children: React.ReactNode
  onResult?: (r: PostResult) => void
  variant?: 'primary' | 'secondary' | 'danger'
  describedBy?: string
  /** Extra, action-specific rendering of the server's `result` object. */
  renderResult?: (r: PostResult) => React.ReactNode
}) {
  const { post, disabled, unavailable } = useContext(DemoContext)
  const [busy, setBusy] = useState(false)
  const [res, setRes] = useState<PostResult>()
  if (disabled) return null
  if (unavailable.includes(action)) return res ? <p className="note">This control is not available on this server ({res.body.error ?? `HTTP ${res.httpStatus}`}).</p> : null
  const click = async () => {
    setBusy(true)
    try {
      const r = await post(action, body)
      setRes(r)
      onResult?.(r)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="action">
      <button type="button" className={`btn btn-${variant}`} onClick={click} disabled={busy} aria-busy={busy} aria-describedby={describedBy}>
        {busy ? 'Working…' : children}
      </button>
      <div aria-live="polite" className="action-result">
        {res && <ResultLine res={res} />}
        {res && renderResult?.(res)}
      </div>
    </div>
  )
}

/** Shown in place of controls when the server reports demo controls are disabled. */
export function DemoDisabledNote() {
  const { disabled } = useContext(DemoContext)
  if (!disabled) return null
  return <p className="note">Demo controls are disabled on this server (DEMO_CONTROLS is off). The page still shows live state.</p>
}

/** On the public testnet every control sends a real transaction; say so once, above the steps. */
export function TestnetControlsNote({ mode }: { mode?: string }) {
  const { disabled } = useContext(DemoContext)
  if (disabled || mode !== 'testnet') return null
  return (
    <p className="note note-warn">
      These controls act on <strong>QDay Aevum testnet</strong>: claim, settle, withdrawal, refund and the first request of a run send real transactions that spend test gas and
      tUSD8.
    </p>
  )
}
