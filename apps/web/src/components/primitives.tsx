// SPDX-License-Identifier: Apache-2.0
import { createContext, useContext, type ReactNode } from 'react'
import { DASH, formatUnits, shortHex } from '../lib/format'
import type { LabConfig, OnchainTx } from '../lib/types'

export interface LabCtx {
  config?: LabConfig
  mock: boolean
}

export const LabContext = createContext<LabCtx>({ mock: false })
export const useLabCtx = () => useContext(LabContext)

/** Visible "MOCK DATA" label; rendered next to every block of fixture values in mock mode. */
export function MockTag() {
  const { mock } = useLabCtx()
  if (!mock) return null
  return (
    <span className="mock-tag" title="Values come from the mock fixture, not from a server.">
      MOCK DATA
    </span>
  )
}

export function Badge({ children, tone = 'neutral', title }: { children: ReactNode; tone?: 'neutral' | 'ok' | 'warn' | 'alert' | 'info'; title?: string }) {
  return (
    <span className={`badge badge-${tone}`} title={title}>
      {children}
    </span>
  )
}

/** Amount in tUSD8 with the raw base units in a tooltip. */
export function Amount({ value, symbol }: { value: unknown; symbol?: boolean }) {
  const { config } = useLabCtx()
  const dec = config?.price?.decimals ?? 6
  const f = formatUnits(value, dec)
  if (f === DASH) return <span className="num muted">{DASH}</span>
  return (
    <span className="num" title={`${String(value)} base units`}>
      {f}
      {symbol !== false && <span className="unit"> {config?.price?.symbol ?? 'tUSD8'}</span>}
    </span>
  )
}

/** Public QDay Aevum testnet explorer; used for bench receipts, which are testnet txs even when the lab runs on a fork. */
export const TESTNET_EXPLORER = 'https://explorer-test.qday.info'

/** Honest label for where a transaction lives. */
export function txOrigin(cfg: LabConfig | undefined, mock: boolean, tx?: Pick<OnchainTx, 'prestaged'>, forceTestnet = false) {
  if (mock) return { label: 'mock', linkable: false, title: 'Invented hash from the mock fixture.' }
  if (forceTestnet) return { label: 'testnet', linkable: true, title: 'QDay Aevum testnet transaction (benchmark receipt).' }
  const fork = cfg?.mode === 'fork'
  if (tx?.prestaged)
    return fork
      ? { label: 'fork · pre-staged', linkable: false, title: 'Made at server boot on the local anvil fork (deploy/funding); not on the public explorer.' }
      : { label: 'testnet · pre-staged', linkable: !!cfg?.explorer, title: 'Made at server boot (deploy/funding), before this session.' }
  if (fork) return { label: 'local fork', linkable: false, title: 'Exists only on the local anvil fork of Aevum testnet; not on the public explorer.' }
  return { label: 'testnet', linkable: !!cfg?.explorer, title: 'QDay Aevum testnet transaction.' }
}

export function TxLink({ hash, tx, full, forceTestnet }: { hash?: string; tx?: OnchainTx; full?: boolean; forceTestnet?: boolean }) {
  const { config, mock } = useLabCtx()
  const h = hash ?? tx?.hash
  if (!h) return <span className="muted">{DASH}</span>
  const o = txOrigin(config, mock, tx, forceTestnet)
  const text = full ? h : shortHex(h, 10, 8)
  const explorer = (forceTestnet ? config?.explorer || TESTNET_EXPLORER : config?.explorer)?.replace(/\/$/, '')
  const href = !forceTestnet && tx?.explorerUrl ? tx.explorerUrl : explorer ? `${explorer}/tx/${h}` : undefined
  return (
    <span className="txlink">
      {o.linkable && href ? (
        <a href={href} target="_blank" rel="noreferrer" className="mono" title={h}>
          {text}
          <span className="sr-only"> (opens block explorer)</span>
        </a>
      ) : (
        <code className="mono" title={h}>
          {text}
        </code>
      )}{' '}
      <Badge tone={o.label === 'testnet' ? 'info' : o.label === 'local fork' ? 'warn' : 'neutral'} title={o.title}>
        {o.label}
      </Badge>
    </span>
  )
}

export function AddressLink({ address }: { address?: string }) {
  const { config, mock } = useLabCtx()
  if (!address) return <span className="muted">{DASH}</span>
  const linkable = !mock && !!config?.explorer
  return linkable ? (
    <a href={`${config!.explorer!.replace(/\/$/, '')}/address/${address}`} target="_blank" rel="noreferrer" className="mono" title={address}>
      {shortHex(address, 8, 6)}
      <span className="sr-only"> (opens block explorer)</span>
    </a>
  ) : (
    <code className="mono" title={address}>
      {shortHex(address, 8, 6)}
    </code>
  )
}

/** Definition-list row. */
export function Row({ k, children, hint }: { k: ReactNode; children: ReactNode; hint?: string }) {
  return (
    <div className="row">
      <dt title={hint}>{k}</dt>
      <dd>{children}</dd>
    </div>
  )
}

export function tierTone(tier?: string): 'neutral' | 'ok' | 'warn' | 'alert' | 'info' {
  const t = (tier ?? '').toLowerCase()
  if (t === 'verified') return 'ok'
  if (t === 'virtual') return 'info'
  if (t === 'trusted') return 'neutral'
  if (t === 'rolled_back' || t === 'reorged' || t === 'failed' || t === 'dropped') return 'alert'
  return 'neutral'
}
