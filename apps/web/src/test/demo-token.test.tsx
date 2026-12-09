// SPDX-License-Identifier: Apache-2.0
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { DEMO_TOKEN_KEY, liveTransport, mockTransport, type Fixture, type PostResult, type Transport } from '../lib/transport'
import type { DemoAction, LabConfig } from '../lib/types'
import fixture from '../mock/fixture.json'

afterEach(() => {
  cleanup()
  sessionStorage.clear()
  vi.unstubAllGlobals()
})

const live = (config: LabConfig, post: (a: DemoAction) => Promise<PostResult>): Transport => ({
  mock: false,
  getConfig: async () => config,
  getStatus: () => new Promise(() => {}),
  getBench: () => new Promise(() => {}),
  subscribe: (_e, onConn) => (onConn('connecting'), () => {}),
  post,
  probeQuote: async () => ({ httpStatus: 0 }),
})

// The lab controls live on the Lab tab.
beforeEach(() => {
  window.location.hash = '#lab'
})

describe('demo token', () => {
  it('shows a token input only when demoControls is "token", and a 403 keeps the controls', async () => {
    const post = vi.fn(async () => ({ httpStatus: 403, body: { ok: false, error: 'demo controls need a valid x-demo-token header' } }))
    render(<App transport={live({ mode: 'fork', demoControls: 'token' }, post)} />)
    await act(async () => {})
    const input = screen.getByLabelText(/Demo token/)
    fireEvent.change(input, { target: { value: 'abc' } })
    expect(sessionStorage.getItem(DEMO_TOKEN_KEY)).toBe('abc')
    await act(async () => {
      screen.getByRole('button', { name: /Claim now/ }).click()
    })
    expect(screen.getByText(/x-demo-token header/)).toBeTruthy()
    expect(screen.getByRole('button', { name: /Claim now/ })).toBeTruthy()
    expect(screen.queryByText(/Demo controls are disabled/)).toBeNull()
  })

  it('has no token input when demoControls is true', async () => {
    render(<App transport={live({ mode: 'fork', demoControls: true }, async () => ({ httpStatus: 200, body: { ok: true } }))} />)
    await act(async () => {})
    expect(screen.queryByLabelText(/Demo token/)).toBeNull()
  })

  it('live transport sends the stored token as x-demo-token', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await liveTransport().post('claim')
    expect((fetchMock.mock.calls[0][1]?.headers as Record<string, string>)['x-demo-token']).toBeUndefined()
    sessionStorage.setItem(DEMO_TOKEN_KEY, 'tok-1')
    await liveTransport().post('claim')
    expect((fetchMock.mock.calls[1][1]?.headers as Record<string, string>)['x-demo-token']).toBe('tok-1')
  })
})

describe('stale voucher on a withdrawing channel', () => {
  it('renders the 402 reason the server answered', async () => {
    render(<App transport={mockTransport(fixture as unknown as Fixture, { speed: 100 })} />)
    await act(async () => {})
    await act(async () => {
      screen.getByRole('button', { name: /Try to pay on the withdrawing channel/ }).click()
    })
    expect(screen.getByText('HTTP 402')).toBeTruthy()
    expect(screen.getAllByText('invalid_batch_settlement_evm_withdrawal_pending').length).toBeGreaterThan(0)
  })
})
