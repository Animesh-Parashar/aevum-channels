// SPDX-License-Identifier: Apache-2.0
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Hero } from '../landing/Hero'
import { MEASURED, SOURCES } from '../landing/measured'
import { connLabel, Nav } from '../landing/Nav'

afterEach(cleanup)

describe('landing hero', () => {
  it('renders headline, CTAs, sourced stats and the replay panel', async () => {
    const { container } = render(<Hero network="aevum-testnet-44005" conn="open" mode="testnet" />)
    await act(async () => {})

    const h1 = screen.getByRole('heading', { level: 1 })
    expect(h1.textContent).toContain('Pay per request.')
    expect(h1.textContent).toContain('Settle in batches.')

    const lab = screen.getByRole('link', { name: /open the lab/i })
    expect(lab.getAttribute('href')).toBe('#lab')
    const src = screen.getByRole('link', { name: /view source/i })
    expect(src.getAttribute('href')).toBe('https://github.com/Animesh-Parashar/aevum-channels')
    expect(src.getAttribute('target')).toBe('_blank')
    expect(src.getAttribute('rel')).toContain('noreferrer')

    for (const s of Object.values(SOURCES)) expect(screen.getByText(s)).toBeTruthy()
    expect(screen.getByText('live')).toBeTruthy()

    // one cell per paid request in the testnet run, no three.js canvas
    expect(container.querySelectorAll('.hs-grid .hs-cell')).toHaveLength(300)
    expect(container.querySelector('canvas')).toBeNull()
    expect(screen.getByText('agent → api · aevum testnet')).toBeTruthy()
    expect(screen.getByText('on-chain txs')).toBeTruthy()
    // the claim and settle bars carry the real tx hashes and gas from the bench file
    expect(container.textContent).toContain('0x4087…cb9a')
    expect(container.textContent).toContain('79,806 gas')
    expect(container.textContent).toContain('0x4f7c…020e')
    expect(container.textContent).not.toMatch(/millisecond settlement/i)
  })

  it('shows the static final state under prefers-reduced-motion', async () => {
    const mm = (q: string) => ({ matches: q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {} })
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: mm })
    try {
      const { container } = render(<Hero conn="open" />)
      await act(async () => {})
      const panel = container.querySelector('.hs')!
      expect(panel.getAttribute('data-phase')).toBe('static')
      expect(panel.querySelectorAll('.hs-cell.on')).toHaveLength(300)
      const counters = Array.from(panel.querySelectorAll('.hs-counters dd')).map((d) => d.textContent)
      // ceiling is requests x max price (1000 base units, 6 decimals); txs are claim + settle
      expect(counters).toEqual(['300 / 300', '≤ 0.300 tUSD8', '2'])
    } finally {
      delete (window as { matchMedia?: unknown }).matchMedia
    }
  })

  it('uses no em dashes in hero or nav text', async () => {
    const hero = render(<Hero network="aevum-testnet-44005" conn="open" mode="testnet" settlement="channels" explorer="https://explorer.example" />)
    const nav = render(<Nav network="aevum-testnet-44005" conn="open" />)
    await act(async () => {})
    for (const el of [hero.container, nav.container]) {
      expect(el.textContent).not.toContain('\u2014')
      expect(el.innerHTML).not.toMatch(/gradient/i)
    }
  })

  it('derives the numbers from bench/results', () => {
    expect(MEASURED.paidRequests).toBe(300)
    expect(MEASURED.txsDuringRequests).toBe(0)
    expect(MEASURED.claimTxs).toBe(1)
    expect(MEASURED.breakEvenN).toBe(4)
    expect(MEASURED.virtualMin).toBe(29.5)
    expect(MEASURED.verifiedMin).toBe(87.4)
    expect(MEASURED.latencyP50Ms).toBe(8.98)
    expect(MEASURED.claimTx).toEqual({ hash: '0x40873d070371c78b407e7eec708d45973caae777daaaa5bb46e7b6d7ca57cb9a', gas: 79806 })
    expect(MEASURED.settleTx?.gas).toBe(76179)
    expect(MEASURED.maxPriceBaseUnits).toBe(1000)
    expect(MEASURED.decimals).toBe(6)
  })

  it('labels connection states and renders the nav', () => {
    expect(connLabel('open')).toBe('live')
    expect(connLabel('mock')).toBe('mock replay')
    expect(connLabel('reconnecting')).toBe('reconnecting')
    expect(connLabel('closed')).toBe('connecting')
    render(<Nav network="aevum-testnet-44005" conn="mock" />)
    expect(screen.getByRole('navigation', { name: 'Primary' })).toBeTruthy()
    expect(screen.getByText('mock replay')).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Lab' }).getAttribute('href')).toBe('#lab')
  })
})
