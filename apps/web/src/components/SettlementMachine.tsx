// SPDX-License-Identifier: Apache-2.0
import { toBig } from '../lib/format'
import type { ChannelStatus, Decision } from '../lib/types'
import { Amount, Badge, MockTag } from './primitives'

interface Stage {
  key: string
  title: string
  sub: string
  when: string
  value?: string
  scope?: string
}

/**
 * The channel state machine: Accepted → Claimed (trusted) → Claimed (virtual) → Claimed (verified) → Settled.
 * Amounts come straight from the policy status; nothing is estimated.
 */
export function SettlementMachine({
  channel,
  settled,
  depositsPaused,
  lastDecision,
}: {
  channel?: ChannelStatus
  /** receiver.settled from the status (receiver-wide total). */
  settled?: string
  depositsPaused?: boolean
  lastDecision?: Decision
}) {
  const stages: Stage[] = [
    { key: 'accepted', title: 'Accepted', sub: 'charged for served requests', when: 'instant, off-chain', value: channel?.accepted },
    { key: 'trusted', title: 'Claimed', sub: 'trusted', when: '≈ 1 s after the claim tx', value: channel?.claimed?.trusted },
    { key: 'virtual', title: 'Claimed', sub: 'virtual', when: '≈ 30 min (batch sequenced to L1)', value: channel?.claimed?.virtual },
    { key: 'verified', title: 'Claimed', sub: 'verified', when: '≈ 75–96 min (proof verified on L1)', value: channel?.claimed?.verified },
    { key: 'settled', title: 'Settled', sub: 'paid out to the receiver', when: 'after a settle tx', value: settled, scope: 'receiver total, all channels' },
  ]
  const accepted = toBig(channel?.accepted)
  return (
    <div className="machine">
      <div className="machine-head">
        <h3>Channel state machine</h3>
        <MockTag />
      </div>
      <ol className="stages" aria-label="Settlement stages">
        {stages.map((s, i) => {
          const v = toBig(s.value)
          const done = accepted !== undefined && accepted > 0n && v !== undefined && v >= accepted
          const pct = accepted && accepted > 0n && v !== undefined ? Number((v * 1000n) / accepted) / 10 : 0
          return (
            <li key={s.key} className={`stage${done ? ' done' : ''}`} data-testid={`stage-${s.key}`}>
              <span className="stage-n" aria-hidden="true">
                {i + 1}
              </span>
              <span className="stage-title">
                {s.title} <span className="stage-sub">({s.sub})</span>
              </span>
              <span className="stage-value">
                <Amount value={s.value} />
              </span>
              {s.key !== 'settled' && (
                <span className="meter" aria-hidden="true">
                  <span style={{ width: `${Math.min(100, pct)}%` }} />
                </span>
              )}
              <span className="stage-when">{s.scope ? `${s.scope} · ` : ''}{s.when}</span>
            </li>
          )
        })}
      </ol>
      <dl className="machine-facts">
        <div className="row">
          <dt>At risk</dt>
          <dd>
            <Amount value={channel?.atRisk} />
            <span className="hint">accepted − claimed (virtual): lost if trusted state rolls back and the voucher can't be re-claimed</span>
          </dd>
        </div>
        <div className="row">
          <dt>Outstanding</dt>
          <dd>
            <Amount value={channel?.outstanding} />
            <span className="hint">accepted − claimed (trusted): served but not claimed yet</span>
          </dd>
        </div>
        <div className="row">
          <dt>New deposits</dt>
          <dd>
            {depositsPaused === undefined ? 'n/a' : depositsPaused ? <Badge tone="warn">paused (deadline guard or operator)</Badge> : <Badge tone="ok">accepted</Badge>}
          </dd>
        </div>
        <div className="row">
          <dt>Current policy decision</dt>
          <dd data-testid="policy-decision">
            {lastDecision ? (
              <>
                <code className="mono">{lastDecision.type}</code>: {lastDecision.message}
              </>
            ) : (
              'n/a'
            )}
          </dd>
        </div>
        {channel?.unbacked && (
          <div className="row">
            <dt>Deposit</dt>
            <dd>
              <Badge tone="alert">unbacked: the deposit was rolled back</Badge>
            </dd>
          </div>
        )}
      </dl>
    </div>
  )
}
