// SPDX-License-Identifier: Apache-2.0
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { CostTable } from '../components/CostTable'
import { LabContext } from '../components/primitives'
import { mockTransport, type Fixture, type Transport } from '../lib/transport'
import fixture from '../mock/fixture.json'

afterEach(cleanup)

// jsdom has no EventSource; the live transport is never constructed in these tests.
const silentLive = (): Transport => ({
  mock: false,
  getConfig: () => new Promise(() => {}),
  getStatus: () => new Promise(() => {}),
  getBench: () => new Promise(() => {}),
  subscribe: (_e, onConn) => (onConn('connecting'), () => {}),
  post: async () => ({ httpStatus: 404, body: { ok: false, error: 'Not Found' } }),
  probeQuote: async () => ({ httpStatus: 0 }),
})

// The lab controls live on the Lab tab.
beforeEach(() => {
  window.location.hash = '#lab'
})

describe('mock mode labelling', () => {
  it('labels fixture values as MOCK DATA', async () => {
    render(<App transport={mockTransport(fixture as unknown as Fixture)} />)
    await act(async () => {})
    expect(screen.getByRole('note').textContent).toContain('MOCK DATA')
    // a tag next to the channel panel and every block of values
    expect(screen.getAllByText('MOCK DATA').length).toBeGreaterThan(8)
    expect(screen.getAllByText('mock replay').length).toBeGreaterThan(0)
  })

  it('shows no mock label against a live server', async () => {
    render(<App transport={silentLive()} />)
    await act(async () => {})
    expect(screen.queryByText('MOCK DATA')).toBeNull()
    expect(screen.queryByRole('note')).toBeNull()
  })

  it('replays a fixture script when a demo control is pressed', async () => {
    vi.useFakeTimers()
    try {
      render(<App transport={mockTransport(fixture as unknown as Fixture, { speed: 100 })} />)
      await act(async () => {})
      await act(async () => {
        screen.getByRole('button', { name: /Run 300 paid requests/ }).click()
      })
      await act(async () => {
        vi.advanceTimersByTime(60_000)
      })
      expect(screen.getByText(/300 of 300 paid/)).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('hides demo controls when the server answers 404', async () => {
    render(<App transport={silentLive()} />)
    await act(async () => {})
    await act(async () => {
      screen.getByRole('button', { name: /Claim now/ }).click()
    })
    expect(screen.queryByRole('button', { name: /Claim now/ })).toBeNull()
    expect(screen.getAllByText(/Demo controls are disabled/).length).toBe(1)
  })
})

describe('cost table', () => {
  it('says "not measured yet" when the server reports no baseline', () => {
    render(
      <LabContext.Provider value={{ mock: false }}>
        <CostTable txs={[{ hash: '0x1', kind: 'deposit', gasUsed: '100' }]} paid={10} />
      </LabContext.Provider>,
    )
    expect(screen.getByTestId('baseline-missing').textContent).toMatch(/Not measured yet/)
  })
})
