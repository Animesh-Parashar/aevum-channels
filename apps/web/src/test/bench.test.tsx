// SPDX-License-Identifier: Apache-2.0
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { breakEven, channelModel, CostTable, exactModel, pickBenchChannel } from '../components/CostTable'
import { LabContext } from '../components/primitives'
import type { Bench, BenchChannel, BenchExact } from '../lib/types'
import forkRun from '../../../../bench/results/channel-fork-lifecycle.json'
import testnetRun from '../../../../bench/results/channel-testnet-lifecycle.json'
import exact from '../../../../bench/results/exact-fork.json'

afterEach(cleanup)

const bench: Bench = { channel: [forkRun as unknown as BenchChannel, testnetRun as unknown as BenchChannel], exact: exact as unknown as BenchExact }

describe('bench model (same numbers as bench/RESULTS.md)', () => {
  it('prefers the testnet-receipt run', () => {
    expect(pickBenchChannel(bench)?.label).toBe('testnet-receipt')
    expect(pickBenchChannel({ channel: [forkRun as unknown as BenchChannel] })?.label).toBe('fork-measured')
  })

  it('reproduces lifecycle totals and break-even', () => {
    const ex = exactModel(bench.exact)!
    expect(ex.total(10)).toBe(878_056)
    const t = channelModel(testnetRun as unknown as BenchChannel)
    expect(t(1)).toMatchObject({ gas: 317_251, txs: 3, topUps: 0, tag: 'X' })
    expect(breakEven(t, ex)).toBe(4)
    const f = channelModel(forkRun as unknown as BenchChannel)
    expect(f(1000).gas).toBe(455_385)
    expect(f(200).tag).toBe('F')
    expect(breakEven(f, ex)).toBe(6)
  })

  it('renders the N = 1/10/100/1000 table with source labels', () => {
    render(
      <LabContext.Provider value={{ mock: false, config: { mode: 'testnet', explorer: 'https://explorer-test.qday.info' } }}>
        <CostTable txs={[]} paid={0} bench={bench} mode="testnet" />
      </LabContext.Provider>,
    )
    const rows = within(screen.getByTestId('bench-table')).getAllByRole('row')
    expect(rows).toHaveLength(5)
    expect(rows[1].textContent).toContain('317,251')
    expect(rows[4].textContent).toContain('86,111,116')
    expect(screen.getAllByText('[R]').length).toBeGreaterThan(2)
    expect(screen.getAllByText('[X]').length).toBeGreaterThan(4)
  })

  it('excludes pre-staged and reverted txs from the live session total', () => {
    render(
      <LabContext.Provider value={{ mock: false }}>
        <CostTable
          txs={[
            { hash: '0x1', kind: 'deposit', gasUsed: '100', tier: 'trusted' },
            { hash: '0x2', kind: 'deposit', gasUsed: '999', tier: 'trusted', prestaged: true },
            { hash: '0x3', kind: 'claim', gasUsed: '50', tier: 'trusted', status: 'reverted' },
          ]}
          paid={1}
          bench={bench}
        />
      </LabContext.Provider>,
    )
    expect(screen.getByText(/This server session/)).toBeTruthy()
    expect(screen.getByRole('rowheader', { name: /Aevum Channels \(batch-settlement\)/ }).parentElement!.textContent).toContain('100')
    expect(screen.getByRole('rowheader', { name: /Aevum Channels \(batch-settlement\)/ }).parentElement!.textContent).not.toContain('999')
  })
})
