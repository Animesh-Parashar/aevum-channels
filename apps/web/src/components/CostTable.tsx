// SPDX-License-Identifier: Apache-2.0
import { DASH, formatInt, median, toBig } from '../lib/format'
import type { OnchainTx } from '../lib/types'
import { Badge, MockTag } from './primitives'

export const CHANNEL_KINDS = ['deposit', 'claim', 'settle', 'refund', 'initiateWithdraw', 'finalizeWithdraw']
const NOT_ON_CHAIN = new Set(['rolled_back', 'reorged', 'dropped'])

export interface CostRows {
  paid?: number
  channel: { txs: number; gas?: bigint; perRequest?: bigint }
  baseline: { measured: number; medianGas?: bigint; total?: bigint }
}

/** Pure computation over server data; exported for tests. */
export function computeCost(txs: OnchainTx[], paid: number | undefined): CostRows {
  const ch = txs.filter((t) => CHANNEL_KINDS.includes(t.kind) && !NOT_ON_CHAIN.has((t.tier ?? '').toLowerCase()))
  const gasList = ch.map((t) => toBig(t.gasUsed))
  const gas = gasList.length && gasList.every((g) => g !== undefined) ? gasList.reduce<bigint>((a, g) => a + (g as bigint), 0n) : undefined
  const base = txs.map((t) => (t.kind === 'exact-baseline' ? toBig(t.gasUsed) : undefined)).filter((g): g is bigint => g !== undefined)
  const medianGas = median(base)
  const n = typeof paid === 'number' && paid > 0 ? BigInt(paid) : undefined
  return {
    paid,
    channel: { txs: ch.length, gas, perRequest: gas !== undefined && n ? gas / n : undefined },
    baseline: { measured: base.length, medianGas, total: medianGas !== undefined && n ? medianGas * n : undefined },
  }
}

const g = (v?: bigint) => (v === undefined ? DASH : formatInt(v))

export function CostTable({ txs, paid }: { txs: OnchainTx[]; paid?: number }) {
  const c = computeCost(txs, paid)
  const ratio = c.channel.gas !== undefined && c.baseline.total ? Number((c.channel.gas * 10000n) / c.baseline.total) / 100 : undefined
  return (
    <div>
      <div className="machine-head">
        <h3>Gas, this session</h3>
        <MockTag />
      </div>
      <div className="table-scroll">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Approach</th>
              <th scope="col" className="r">Paid requests</th>
              <th scope="col" className="r">On-chain txs</th>
              <th scope="col" className="r">Total gas</th>
              <th scope="col" className="r">Gas per request</th>
              <th scope="col">Source</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Aevum Channels (batch-settlement)</th>
              <td className="r num">{formatInt(c.paid)}</td>
              <td className="r num">{c.channel.txs}</td>
              <td className="r num">{g(c.channel.gas)}</td>
              <td className="r num">{g(c.channel.perRequest)}</td>
              <td className="small">
                <Badge tone="ok">measured</Badge> sum of receipt gasUsed of this session's channel txs (deposit, claim, settle, withdraw, refund)
              </td>
            </tr>
            <tr>
              <th scope="row">x402 exact (one transfer per request)</th>
              {c.baseline.measured === 0 ? (
                <td colSpan={5} className="muted" data-testid="baseline-missing">
                  Not measured yet — the server has not reported any <code>exact-baseline</code> transactions.
                </td>
              ) : (
                <>
                  <td className="r num">{formatInt(c.paid)}</td>
                  <td className="r num">{formatInt(c.paid)}</td>
                  <td className="r num">{g(c.baseline.total)}</td>
                  <td className="r num">{g(c.baseline.medianGas)}</td>
                  <td className="small">
                    <Badge tone="info">extrapolated</Badge> median of {c.baseline.measured} measured <code>exact-baseline</code> receipt{c.baseline.measured === 1 ? '' : 's'} × paid requests
                  </td>
                </>
              )}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="small">
        Channel gas ÷ per-request gas: <strong className="num">{ratio === undefined ? DASH : `${ratio}%`}</strong>
        {ratio !== undefined && ' (lower is cheaper).'} The channel's cost is mostly fixed (deposit, claim, settle), so its share falls as more requests share one channel; the per-request
        scheme pays one transfer every time.
      </p>
    </div>
  )
}
