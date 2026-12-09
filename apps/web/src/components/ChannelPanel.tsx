// SPDX-License-Identifier: Apache-2.0
import { formatDateTime, subUnits } from '../lib/format'
import type { ChannelStatus, Decision, LabStatus } from '../lib/types'
import { Amount, Badge, MockTag, Row, TxLink, tierTone } from './primitives'

/** Compact, always-visible summary of the focused channel (sticky on desktop). */
export function ChannelPanel({
  channel,
  status,
  lastDecision,
  channels,
  onSelect,
}: {
  channel?: ChannelStatus
  status?: LabStatus
  lastDecision?: Decision
  channels: ChannelStatus[]
  onSelect: (id: string) => void
}) {
  const lastTx = [...(channel?.txs ?? [])].sort((a, b) => (a.updatedAt ?? 0) - (b.updatedAt ?? 0)).at(-1)
  const remaining = subUnits(channel?.escrow, channel?.claimed?.trusted)
  const w = channel?.withdrawal
  return (
    <aside className="panel" aria-labelledby="channel-panel-title">
      <div className="panel-head">
        <h2 id="channel-panel-title">Channel</h2>
        <MockTag />
      </div>
      {channels.length > 1 && (
        <label className="select">
          <span>Showing</span>
          <select value={channel?.channelId} onChange={(e) => onSelect(e.target.value)}>
            {channels.map((c, i) => (
              <option key={c.channelId} value={c.channelId}>
                #{i + 1} {c.channelId.slice(0, 10)}…
              </option>
            ))}
          </select>
        </label>
      )}
      {!channel && <p className="muted small">No channel open yet. Step 3 opens one.</p>}
      <dl className="facts">
        <Row k="Channel id">{channel ? <code className="mono" title={channel.channelId}>{channel.channelId.slice(0, 10)}…{channel.channelId.slice(-6)}</code> : 'n/a'}</Row>
        <Row k="Deposited" hint="Sum of Deposited events for this channel seen by this server process">
          {channel && channel.deposited == null ? <span className="small muted">not observed by this process</span> : <Amount value={channel?.deposited} />}
        </Row>
        <Row k="Escrow balance" hint="Channel balance on-chain, as mirrored by the server (claims do not reduce it; settle and refund do)">
          <Amount value={channel?.escrow} />
        </Row>
        <Row k="Remaining escrow" hint="balance − claimed">
          <Amount value={remaining} />
        </Row>
        <Row k="Signed ceiling" hint="Maximum the latest voucher lets the server claim">
          <Amount value={channel?.signedCeiling} />
        </Row>
        <Row k="Actually charged" hint="Cumulative value already served (accepted)">
          <Amount value={channel?.accepted} />
        </Row>
        <Row k="Claimed (trusted)">
          <Amount value={channel?.claimed?.trusted} />
        </Row>
        <Row k="Settled" hint="Receiver-wide total paid out by settle()">
          <Amount value={status?.receiver?.settled} />
        </Row>
        <Row k="Outstanding" hint="accepted − claimed (trusted)">
          <Amount value={channel?.outstanding} />
        </Row>
        <Row k="Withdrawal">
          {!channel || !w ? (
            'n/a'
          ) : w.pending ? (
            <>
              <Badge tone="warn">pending</Badge>
              {w.finalizeAfter ? <span className="small"> final after {formatDateTime(w.finalizeAfter)}</span> : null}
            </>
          ) : (
            <Badge tone="ok">none</Badge>
          )}
        </Row>
        <Row k="Finality (latest tx)">
          {lastTx ? (
            <>
              {lastTx.kind} <Badge tone={tierTone(lastTx.state)}>{String(lastTx.state).toLowerCase()}</Badge>
              <br />
              <TxLink hash={lastTx.hash} />
            </>
          ) : (
            'n/a'
          )}
        </Row>
        <Row k="Policy decision">{lastDecision ? <span className="small"><code className="mono">{lastDecision.type}</code></span> : 'n/a'}</Row>
      </dl>
    </aside>
  )
}
