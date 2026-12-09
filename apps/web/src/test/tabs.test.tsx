// SPDX-License-Identifier: Apache-2.0
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { App } from '../App'
import type { Transport } from '../lib/transport'
import { tabFromHash } from '../lib/useTab'

afterEach(() => {
  cleanup()
  window.location.hash = ''
})

// jsdom has no scrolling.
window.scrollTo = (() => {}) as typeof window.scrollTo

const silent = (): Transport => ({
  mock: false,
  getConfig: () => new Promise(() => {}),
  getStatus: () => new Promise(() => {}),
  getBench: () => new Promise(() => {}),
  subscribe: (_e, onConn) => (onConn('connecting'), () => {}),
  post: async () => ({ httpStatus: 404, body: { ok: false, error: 'Not Found' } }),
  probeQuote: async () => ({ httpStatus: 0 }),
})

const panel = () => document.querySelector('[data-tab]')?.getAttribute('data-tab')

describe('tabs', () => {
  it('maps hashes to tabs and ignores in-page anchors', () => {
    expect(tabFromHash('')).toBe('overview')
    expect(tabFromHash('#top')).toBe('overview')
    expect(tabFromHash('#how')).toBe('how')
    expect(tabFromHash('#/evidence')).toBe('evidence')
    expect(tabFromHash('#lab')).toBe('lab')
    expect(tabFromHash('#step-3')).toBeUndefined()
  })

  it('shows one tab at a time and follows the hash', async () => {
    render(<App transport={silent()} />)
    expect(panel()).toBe('overview')
    expect(screen.queryByRole('button', { name: /Claim now/ })).toBeNull()
    expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page')

    for (const id of ['how', 'evidence', 'lab'] as const) {
      await act(async () => {
        window.location.hash = `#${id}`
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      })
      expect(panel()).toBe(id)
      expect(document.querySelectorAll('[data-tab]').length).toBe(1)
    }
    expect(screen.getByRole('button', { name: /Claim now/ })).toBeTruthy()

    // an anchor inside the lab keeps the lab open
    await act(async () => {
      window.location.hash = '#step-3'
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(panel()).toBe('lab')
  })
})
