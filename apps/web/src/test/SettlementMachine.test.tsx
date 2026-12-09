// SPDX-License-Identifier: Apache-2.0
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SettlementMachine } from '../components/SettlementMachine'
import type { ChannelStatus } from '../lib/types'

afterEach(cleanup)

const channel: ChannelStatus = {
  channelId: '0x' + 'ab'.repeat(32),
  accepted: '300412',
  signedCeiling: '301000',
  escrow: '1000000',
  claimed: { trusted: '300412', virtual: '200000', verified: '0' },
  atRisk: '100412',
  outstanding: '0',
  withdrawal: { pending: false },
}

describe('SettlementMachine', () => {
  it('shows each stage with the amount from getStatus', () => {
    render(<SettlementMachine channel={channel} settled="150000" depositsPaused={false} lastDecision={{ at: 1, type: 'claim.recorded', level: 'info', message: 'Claim sent' }} />)
    const stages = screen.getAllByRole('listitem')
    expect(stages.map((s) => s.textContent)).toEqual([
      expect.stringContaining('Accepted'),
      expect.stringContaining('trusted'),
      expect.stringContaining('virtual'),
      expect.stringContaining('verified'),
      expect.stringContaining('Settled'),
    ])
    expect(within(screen.getByTestId('stage-accepted')).getByText('0.300412')).toBeTruthy()
    expect(within(screen.getByTestId('stage-trusted')).getByText('0.300412')).toBeTruthy()
    expect(within(screen.getByTestId('stage-virtual')).getByText('0.200000')).toBeTruthy()
    expect(within(screen.getByTestId('stage-verified')).getByText('0.000000')).toBeTruthy()
    expect(within(screen.getByTestId('stage-settled')).getByText('0.150000')).toBeTruthy()
    // trusted has reached accepted; virtual has not
    expect(screen.getByTestId('stage-trusted').className).toContain('done')
    expect(screen.getByTestId('stage-virtual').className).not.toContain('done')
    expect(screen.getByText('0.100412')).toBeTruthy() // at risk
    expect(screen.getByTestId('policy-decision').textContent).toContain('claim.recorded')
    expect(screen.getByText('accepted')).toBeTruthy() // deposits not paused
  })

  it('shows dashes, not zeros, when there is no channel yet', () => {
    render(<SettlementMachine />)
    for (const k of ['accepted', 'trusted', 'virtual', 'verified', 'settled']) {
      expect(within(screen.getByTestId(`stage-${k}`)).getByText('n/a')).toBeTruthy()
      expect(screen.getByTestId(`stage-${k}`).className).not.toContain('done')
    }
    expect(screen.queryByText(/0\.000000/)).toBeNull()
    expect(screen.getByTestId('policy-decision').textContent).toBe('n/a')
  })

  it('flags paused deposits', () => {
    render(<SettlementMachine channel={channel} depositsPaused />)
    expect(screen.getByText(/paused \(deadline guard or operator\)/)).toBeTruthy()
  })
})
