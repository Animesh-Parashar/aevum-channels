// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useMemo, useReducer, useRef } from 'react'
import type { ConnState, PostResult, Transport } from './transport'
import type { Bench, ChannelStatus, Decision, DemoAction, LabConfig, LabEvent, LabStatus, OnchainTx, RequestEvent } from './types'

const MAX_REQUESTS = 1000
const MAX_DECISIONS = 300
/** Without `run.done`, a run is considered over after this long without request events. */
const IDLE_END_MS = 60_000
/** Controls added after the first server release: a 404 on these hides only that control. */
const NEWER_CONTROLS: DemoAction[] = ['deposits/pause', 'agent/stale-voucher']

/** A run of the demo agent started from this page; used to count on-chain txs during it. */
export interface RunWindow {
  requested: number
  /** Hashes of on-chain txs that existed when the run started. */
  before: string[]
  /** Index into `requests` where the run's events start. */
  fromIndex: number
  /** Hashes of txs that appeared while the run was active. */
  during: string[]
  active: boolean
  /** Browser time (ms) when the run was started from this page. */
  startedAt: number
  /** The server's `run.done` decision for this run (its message carries the paid/rejected counts). */
  done?: Decision
}

export interface LabState {
  config?: LabConfig
  configError?: string
  status?: LabStatus
  statusError?: string
  bench?: Bench
  benchError?: string
  conn: ConnState
  requests: RequestEvent[]
  /** Total request events seen (the array is capped). */
  requestCount: number
  decisions: Decision[]
  txs: OnchainTx[]
  run?: RunWindow
  /** Demo controls reported as disabled (404/403) by the server. */
  demoDisabled: boolean
  unavailable: DemoAction[]
}

type Action =
  | { t: 'config'; config?: LabConfig; error?: string }
  | { t: 'status'; status?: LabStatus; error?: string }
  | { t: 'bench'; bench?: Bench; error?: string }
  | { t: 'conn'; conn: ConnState }
  | { t: 'event'; e: LabEvent }
  | { t: 'runStart'; requested: number }
  | { t: 'runEnd' }
  | { t: 'unavailable'; action: DemoAction; all: boolean }

const decisionKey = (d: Decision) => `${d.at}|${d.type}|${d.message}|${d.txHash ?? ''}`

function mergeDecisions(a: Decision[], b: Decision[]): Decision[] {
  const seen = new Set(a.map(decisionKey))
  const out = [...a]
  for (const d of b) if (!seen.has(decisionKey(d))) (seen.add(decisionKey(d)), out.push(d))
  out.sort((x, y) => x.at - y.at)
  return out.slice(-MAX_DECISIONS)
}

function upsertTx(list: OnchainTx[], tx: OnchainTx): OnchainTx[] {
  const i = list.findIndex((t) => t.hash.toLowerCase() === tx.hash.toLowerCase())
  if (i < 0) return [...list, tx]
  const next = [...list]
  next[i] = { ...next[i], ...tx }
  return next
}

function trackRun(run: RunWindow | undefined, txs: OnchainTx[]): RunWindow | undefined {
  if (!run?.active) return run
  const before = new Set(run.before.map((h) => h.toLowerCase()))
  const during = new Set(run.during)
  for (const t of txs) if (!before.has(t.hash.toLowerCase())) during.add(t.hash.toLowerCase())
  return during.size === run.during.length ? run : { ...run, during: [...during] }
}

/** Allowed clock skew between browser and server when matching `run.done` to a run started here. */
const SKEW_MS = 5000

/** A run ends when the server logs `run.done` (emitted after the agent's last request). */
function closeRun(run: RunWindow | undefined, decisions: Decision[]): RunWindow | undefined {
  if (!run || run.done) return run
  const done = decisions.find((d) => d.type === 'run.done' && d.at >= run.startedAt - SKEW_MS)
  return done ? { ...run, done, active: false } : run
}

function reducer(s: LabState, a: Action): LabState {
  switch (a.t) {
    case 'config':
      return { ...s, config: a.config ?? s.config, configError: a.error, demoDisabled: s.demoDisabled || a.config?.demoControls === false }
    case 'status': {
      if (!a.status) return { ...s, statusError: a.error }
      const txs = a.status.onchainTxs ?? s.txs
      const decisions = mergeDecisions(s.decisions, a.status.decisions ?? [])
      return { ...s, status: a.status, statusError: undefined, txs, decisions, run: closeRun(trackRun(s.run, txs), decisions) }
    }
    case 'bench':
      return { ...s, bench: a.bench ?? s.bench, benchError: a.error }
    case 'conn':
      return { ...s, conn: a.conn }
    case 'event': {
      const e = a.e
      if (e.type === 'status') return reducer(s, { t: 'status', status: e.data })
      if (e.type === 'decision') {
        const decisions = mergeDecisions(s.decisions, [e.data])
        return { ...s, decisions, run: closeRun(s.run, [e.data]) }
      }
      if (e.type === 'tx') {
        const txs = upsertTx(s.txs, e.data)
        return { ...s, txs, run: trackRun(s.run, txs) }
      }
      if (e.type === 'request') {
        const requests = [...s.requests, e.data]
        const dropped = Math.max(0, requests.length - MAX_REQUESTS)
        let run = s.run
        if (run) {
          run = { ...run, fromIndex: Math.max(0, run.fromIndex - dropped) }
          // Fallback for servers without `run.done`: every requested request got an answer.
          const answered = requests.slice(run.fromIndex).length
          if (run.active && run.requested > 0 && answered >= run.requested) run = { ...run, active: false }
        }
        return { ...s, requests: requests.slice(dropped), requestCount: s.requestCount + 1, run }
      }
      return s
    }
    case 'runStart':
      return { ...s, run: { requested: a.requested, before: s.txs.map((t) => t.hash), fromIndex: s.requests.length, during: [], active: true, startedAt: Date.now() } }
    case 'runEnd':
      return s.run ? { ...s, run: { ...s.run, active: false } } : s
    case 'unavailable':
      return { ...s, unavailable: [...new Set([...s.unavailable, a.action])], demoDisabled: s.demoDisabled || a.all }
  }
}

export const initialLabState: LabState = { conn: 'connecting', requests: [], requestCount: 0, decisions: [], txs: [], demoDisabled: false, unavailable: [] }

export function useLab(transport: Transport) {
  const [state, dispatch] = useReducer(reducer, initialLabState)
  const lastRequestAt = useRef(0)
  const configRef = useRef<LabConfig | undefined>(undefined)
  configRef.current = state.config

  const refreshStatus = useCallback(() => {
    transport.getStatus().then(
      (status) => dispatch({ t: 'status', status }),
      (err) => dispatch({ t: 'status', error: String(err instanceof Error ? err.message : err) }),
    )
  }, [transport])

  useEffect(() => {
    let cancelled = false
    const loadConfig = (attempt: number) =>
      transport.getConfig().then(
        (config) => !cancelled && dispatch({ t: 'config', config }),
        (err) => {
          if (cancelled) return
          dispatch({ t: 'config', error: String(err instanceof Error ? err.message : err) })
          setTimeout(() => !cancelled && loadConfig(attempt + 1), Math.min(2000 * (attempt + 1), 15_000))
        },
      )
    loadConfig(0)
    refreshStatus()
    transport.getBench().then(
      (bench) => !cancelled && dispatch({ t: 'bench', bench }),
      (err) => !cancelled && dispatch({ t: 'bench', error: String(err instanceof Error ? err.message : err) }),
    )
    const unsub = transport.subscribe(
      (e) => {
        if (e.type === 'request') lastRequestAt.current = Date.now()
        dispatch({ t: 'event', e })
      },
      (conn) => {
        dispatch({ t: 'conn', conn })
        if (conn === 'open') refreshStatus() // resync after (re)connect
      },
    )
    // Fallback poll: keeps the page honest if SSE status frames stop arriving.
    const poll = transport.mock ? undefined : setInterval(refreshStatus, 5000)
    return () => {
      cancelled = true
      unsub()
      if (poll) clearInterval(poll)
    }
  }, [transport, refreshStatus])

  // A run also ends when request events stop for a while (e.g. the agent hit an error).
  useEffect(() => {
    if (!state.run?.active) return
    const id = setInterval(() => {
      if (lastRequestAt.current && Date.now() - lastRequestAt.current > IDLE_END_MS) dispatch({ t: 'runEnd' })
    }, 2000)
    return () => clearInterval(id)
  }, [state.run?.active])

  const post = useCallback(
    async (action: DemoAction, body?: unknown): Promise<PostResult> => {
      if (action === 'agent/run') {
        lastRequestAt.current = Date.now()
        dispatch({ t: 'runStart', requested: Number((body as { requests?: number })?.requests ?? 0) })
      }
      const res = await transport.post(action, body)
      // With DEMO_TOKEN a 403 means a missing/wrong token: keep the controls and show the error.
      const tokenRefused = res.httpStatus === 403 && configRef.current?.demoControls === 'token'
      if ((res.httpStatus === 404 || res.httpStatus === 403) && !tokenRefused) {
        // A 404 on a core control means DEMO_CONTROLS is off; fork-only and newer controls just hide themselves.
        dispatch({ t: 'unavailable', action, all: !action.startsWith('fork/') && !NEWER_CONTROLS.includes(action) })
        if (action === 'agent/run') dispatch({ t: 'runEnd' })
      } else if (action === 'agent/run' && !res.body.ok) {
        dispatch({ t: 'runEnd' })
      }
      if (!transport.mock) refreshStatus()
      return res
    },
    [transport, refreshStatus],
  )

  return { state, post, refreshStatus }
}

/** The channel the lab focuses on: the one the latest request used, else the most recent row. */
export function pickChannel(status: LabStatus | undefined, requests: RequestEvent[], selected?: string): ChannelStatus | undefined {
  const chans = status?.channels ?? []
  if (!chans.length) return undefined
  const byId = (id?: string) => (id ? chans.find((c) => c.channelId.toLowerCase() === id.toLowerCase()) : undefined)
  const lastWithChannel = [...requests].reverse().find((r) => r.channelId)
  return byId(selected) ?? byId(lastWithChannel?.channelId) ?? chans[chans.length - 1]
}

export function useDerived(state: LabState) {
  return useMemo(() => {
    const first402 = state.requests.find((r) => r.status === 402)
    const firstPaid = state.requests.find((r) => r.status === 200)
    return { first402, firstPaid }
  }, [state.requests])
}
