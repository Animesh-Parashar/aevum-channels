// SPDX-License-Identifier: Apache-2.0
import { cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { Evidence } from '../landing/Evidence'
import { HowItWorks } from '../landing/HowItWorks'
import { channel, comparison, exactGas, fmtInt, measuredRun, receipts, SOURCE_LABEL } from '../landing/evidenceData'
import testnetRun from '../../../../bench/results/channel-testnet-lifecycle.json'
import exactFork from '../../../../bench/results/exact-fork.json'
import finality from '../../../../bench/results/testnet-finality.json'
import deployment from '../../../../deployments/aevum-testnet.json'

afterEach(cleanup)

describe('evidenceData', () => {
  it('reproduces bench/RESULTS.md (testnet run)', () => {
    expect(channel.fixedGas).toBe(
      testnetRun.steps.deposit.gasUsed + testnetRun.steps.claim.gasUsed + testnetRun.steps.settle.gasUsed,
    )
    expect(channel.fixedTx).toBe(3)
    expect(channel.breakEven).toBe(4)
    expect(exactGas(1)).toBe(exactFork.summary.first_payment_fresh_payee.median)
    expect(exactGas(10)).toBe(878_056)
    expect(comparison.map((r) => r.n)).toEqual([1, 10, 100, 1000])
    expect(comparison[0].exactSource).toBe('F')
    expect(comparison.slice(1).every((r) => r.exactSource === 'X')).toBe(true)
    expect(comparison.every((r) => r.channelSource === 'X' && r.channelTxs === 3)).toBe(true)
    expect(measuredRun).toMatchObject({ n: 300, source: 'R', gas: channel.fixedGas })
  })

  it('takes every receipt hash and gas from the data files', () => {
    const fromFiles = new Map<string, number>([
      [deployment.contracts.x402BatchSettlement.deployTx, deployment.contracts.x402BatchSettlement.gasUsed],
      [deployment.contracts.ERC3009DepositCollector.deployTx, deployment.contracts.ERC3009DepositCollector.gasUsed],
      [testnetRun.steps.deposit.txHashes[0], testnetRun.steps.deposit.gasUsed],
      [testnetRun.steps.claim.txHashes[0], testnetRun.steps.claim.gasUsed],
      [testnetRun.steps.settle.txHashes[0], testnetRun.steps.settle.gasUsed],
      [testnetRun.related.initiateWithdraw.txHash, testnetRun.related.initiateWithdraw.gasUsed],
      [testnetRun.related.claimTriggeredByWithdrawWatcher.txHash, testnetRun.related.claimTriggeredByWithdrawWatcher.gasUsed],
      [testnetRun.related.finalizeWithdraw.txHash, testnetRun.related.finalizeWithdraw.gasUsed],
    ])
    expect(receipts).toHaveLength(fromFiles.size)
    for (const r of receipts) {
      expect(r.hash).toMatch(/^0x[0-9a-f]{64}$/)
      expect(fromFiles.get(r.hash)).toBe(r.gasUsed)
    }
  })
})

describe('HowItWorks', () => {
  it('renders the section, the four steps and the observed finality', () => {
    const { container } = render(<HowItWorks />)
    const section = container.querySelector('section#how')
    expect(section).not.toBeNull()
    const steps = within(screen.getByRole('list', { name: 'The four steps' })).getAllByRole('button')
    expect(steps.map((b) => b.querySelector('.hiw-step-title')?.textContent)).toEqual([
      'Deposit once',
      'Pay with vouchers',
      'Claim in one tx',
      'Settle',
    ])
    const claim = finality.transactions.find((t) => t.kind === 'claimWithSignature')!
    const verified = Math.round(((Date.parse(claim.verifiedObservedBy) - Date.parse(claim.minedAt)) / 60_000) * 10) / 10
    expect(section!.textContent).toContain(`≤ ${verified} min`)
    expect(section!.textContent).not.toMatch(/millisecond settlement|any x402 client/i)
  })
})

describe('copy style', () => {
  const EM_DASH = '\u2014'
  const textOf = (el: Element) =>
    [el.textContent ?? '', ...Array.from(el.querySelectorAll('[aria-label], [title]')).flatMap((n) => [n.getAttribute('aria-label') ?? '', n.getAttribute('title') ?? ''])].join(' ')

  it('uses no em dash in either section', () => {
    const how = render(<HowItWorks />).container
    const ev = render(<Evidence />).container
    expect(how.textContent).toBeTruthy()
    expect(ev.textContent).toBeTruthy()
    expect(textOf(how)).not.toContain(EM_DASH)
    expect(textOf(ev)).not.toContain(EM_DASH)
  })
})

describe('Evidence', () => {
  it('has an accessible chart label', () => {
    render(<Evidence />)
    const chart = screen.getByTestId('gas-chart')
    expect(chart.getAttribute('role')).toBe('img')
    const label = chart.getAttribute('aria-label') ?? ''
    expect(label).toContain('log')
    expect(label).toContain(`N = ${channel.breakEven}`)
  })

  it('links every receipt to the explorer', () => {
    render(<Evidence explorer="https://example.test/" />)
    const links = screen.getAllByTestId('receipt')
    expect(links).toHaveLength(receipts.length)
    links.forEach((a, i) => expect(a.getAttribute('href')).toBe(`https://example.test/tx/${receipts[i].hash}`))
  })

  it('defaults to the Aevum testnet explorer', () => {
    render(<Evidence />)
    expect(screen.getAllByTestId('receipt')[0].getAttribute('href')).toBe(`${deployment.explorer}/tx/${receipts[0].hash}`)
  })

  it('shows in the hidden table exactly what evidenceData computes', () => {
    render(<Evidence />)
    const table = screen.getByTestId('evidence-table')
    const rows = Array.from(table.querySelectorAll('tbody tr'))
    expect(rows).toHaveLength(comparison.length + 1)
    comparison.forEach((r, i) => {
      const cells = Array.from(rows[i].querySelectorAll('th, td')).map((c) => c.textContent)
      expect(cells).toEqual([
        fmtInt(r.n),
        fmtInt(r.channelGas),
        SOURCE_LABEL[r.channelSource],
        String(r.channelTxs),
        fmtInt(r.exactGas),
        SOURCE_LABEL[r.exactSource],
        fmtInt(r.exactTxs),
      ])
    })
    const run = Array.from(rows[comparison.length].querySelectorAll('td')).map((c) => c.textContent)
    expect(run[0]).toBe(fmtInt(measuredRun.gas))
    expect(run[1]).toBe(SOURCE_LABEL.R)
  })
})
