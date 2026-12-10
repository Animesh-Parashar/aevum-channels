// SPDX-License-Identifier: Apache-2.0
import { useEffect, useState } from 'react'
import { TABS, type TabId } from '../lib/useTab'
import './hero.css'
import './tabs.css'

export const REPO_URL = 'https://github.com/Animesh-Parashar/aevum-channels'

/** Human label for the lab's server connection state. */
export function connLabel(conn: string): string {
  if (conn === 'open') return 'live'
  if (conn === 'mock') return 'mock replay'
  if (conn === 'static') return 'static preview'
  if (conn === 'reconnecting') return 'reconnecting'
  return 'connecting'
}

function connTone(conn: string): 'ok' | 'mock' | 'warn' | 'idle' {
  if (conn === 'open') return 'ok'
  if (conn === 'mock') return 'mock'
  if (conn === 'reconnecting') return 'warn'
  return 'idle'
}

export function LivePill({ network, conn, className = '' }: { network?: string; conn: string; className?: string }) {
  return (
    <span className={`lp-pill lp-pill--${connTone(conn)} ${className}`.trim()} title={`Server connection: ${connLabel(conn)}`}>
      <span className="lp-dot" aria-hidden="true" />
      {network && <span className="lp-pill-net">{network}</span>}
      {network && <span className="lp-pill-sep" aria-hidden="true" />}
      <span className="lp-pill-state">{connLabel(conn)}</span>
    </span>
  )
}

/** Two interlocking rings: a payer and a payee joined by one channel. */
export function LogoMark({ size = 28 }: { size?: number }) {
  return (
    <svg className="lp-logo" width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" focusable="false">
      <circle cx="12" cy="16" r="8" fill="none" stroke="currentColor" strokeWidth="2.6" />
      <circle cx="20" cy="16" r="8" fill="none" stroke="currentColor" strokeWidth="2.6" />
      {/* re-draw the top arc of the left ring so the two rings read as interlocked */}
      <path d="M13.39 8.12 A8 8 0 0 1 18.13 10.86" fill="none" style={{ stroke: 'var(--bg)' }} strokeWidth="5" />
      <path d="M13.39 8.12 A8 8 0 0 1 18.13 10.86" fill="none" stroke="currentColor" strokeWidth="2.6" />
      <circle cx="16" cy="16" r="1.8" style={{ fill: 'var(--ink)' }} />
    </svg>
  )
}

function GitHubIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"
      />
    </svg>
  )
}

export interface NavProps {
  network?: string
  conn: string
  /** Currently shown tab; highlights its link. */
  active?: TabId
}

export function Nav({ network, conn, active }: NavProps) {
  const [scrolled, setScrolled] = useState(false)
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 12)
    on()
    window.addEventListener('scroll', on, { passive: true })
    return () => window.removeEventListener('scroll', on)
  }, [])

  return (
    <header className={`lp-nav${scrolled ? ' is-scrolled' : ''}`}>
      <nav className="lp-nav-inner" aria-label="Primary">
        <a className="lp-brand" href="#overview">
          <LogoMark />
          <span className="lp-brand-name">
            Aevum <span className="lp-brand-accent">Channels</span>
          </span>
        </a>
        <ul className="lp-links lp-tabs">
          {TABS.map((t) => (
            <li key={t.id}>
              <a href={`#${t.id}`} aria-current={active === t.id ? 'page' : undefined} className={active === t.id ? 'is-active' : undefined}>
                {t.label}
              </a>
            </li>
          ))}
        </ul>
        <div className="lp-nav-right">
          <LivePill network={network} conn={conn} className="lp-pill--nav" />
          <a className="lp-gh" href={REPO_URL} target="_blank" rel="noreferrer" aria-label="Source on GitHub">
            <GitHubIcon />
            <span className="lp-gh-label">GitHub</span>
          </a>
        </div>
      </nav>
    </header>
  )
}
