// SPDX-License-Identifier: Apache-2.0
/**
 * Two interchangeable data sources for the lab:
 *  - `liveTransport`: the demo server (`/api/*`, proxied by Vite in dev), SSE with auto-reconnect.
 *  - `mockTransport`: replays `src/mock/fixture.json` (open the app with `?mock=1`).
 */
import type { Bench, DemoAction, DemoResponse, LabConfig, LabEvent, LabStatus } from './types'

export type ConnState = 'connecting' | 'open' | 'reconnecting' | 'mock' | 'static'

export interface PostResult {
  /** HTTP status (0 = network error). */
  httpStatus: number
  body: DemoResponse
}

export interface QuoteProbe {
  httpStatus: number
  /** Decoded `PAYMENT-REQUIRED` header or JSON body of the 402, when present. */
  paymentRequired?: unknown
  error?: string
}

export interface Transport {
  readonly mock: boolean
  /** Hosted static preview (no demo server): the Lab tab shows how to run it live instead. */
  readonly static?: boolean
  getConfig(): Promise<LabConfig>
  getStatus(): Promise<LabStatus>
  /** `GET /api/bench`: the measured results behind bench/RESULTS.md. */
  getBench(): Promise<Bench>
  subscribe(onEvent: (e: LabEvent) => void, onConn: (c: ConnState) => void): () => void
  post(action: DemoAction, body?: unknown): Promise<PostResult>
  probeQuote(): Promise<QuoteProbe>
}

const EVENT_TYPES = ['request', 'decision', 'tx', 'status'] as const

/** sessionStorage key of the demo token (servers with `DEMO_TOKEN`; sent as `x-demo-token`). */
export const DEMO_TOKEN_KEY = 'aevum-demo-token'

export function getDemoToken(): string {
  try {
    return sessionStorage.getItem(DEMO_TOKEN_KEY) ?? ''
  } catch {
    return ''
  }
}

export function setDemoToken(token: string): void {
  try {
    if (token) sessionStorage.setItem(DEMO_TOKEN_KEY, token)
    else sessionStorage.removeItem(DEMO_TOKEN_KEY)
  } catch {
    /* storage unavailable: the token just is not remembered */
  }
}

async function getJson<T>(url: string): Promise<T> {
  const r = await fetch(url, { headers: { accept: 'application/json' } })
  if (!r.ok) throw new Error(`${url} answered HTTP ${r.status}`)
  return (await r.json()) as T
}

function decodeBase64Json(s: string): unknown {
  try {
    const bin = atob(s.trim())
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    return JSON.parse(new TextDecoder().decode(bytes))
  } catch {
    return undefined
  }
}

export function liveTransport(base = '/api'): Transport {
  return {
    mock: false,
    getConfig: () => getJson<LabConfig>(`${base}/config`),
    getStatus: () => getJson<LabStatus>(`${base}/status`),
    getBench: () => getJson<Bench>(`${base}/bench`),

    subscribe(onEvent, onConn) {
      let es: EventSource | undefined
      let timer: ReturnType<typeof setTimeout> | undefined
      let delay = 1000
      let closed = false

      const connect = () => {
        if (closed) return
        es = new EventSource(`${base}/events`)
        es.onopen = () => {
          delay = 1000
          onConn('open')
        }
        es.onerror = () => {
          // Close and reconnect ourselves (with backoff) so a dead proxy / restarted server recovers.
          es?.close()
          if (closed) return
          onConn('reconnecting')
          timer = setTimeout(connect, delay)
          delay = Math.min(delay * 2, 15_000)
        }
        for (const type of EVENT_TYPES) {
          es.addEventListener(type, (m) => {
            try {
              onEvent({ type, data: JSON.parse((m as MessageEvent<string>).data) } as LabEvent)
            } catch {
              /* ignore malformed frame */
            }
          })
        }
        // Tolerate servers that send untyped frames shaped `{ type, data }`.
        es.onmessage = (m) => {
          try {
            const parsed = JSON.parse(m.data) as { type?: string; data?: unknown }
            if (parsed && EVENT_TYPES.includes(parsed.type as (typeof EVENT_TYPES)[number])) onEvent(parsed as LabEvent)
          } catch {
            /* ignore */
          }
        }
      }
      onConn('connecting')
      connect()
      return () => {
        closed = true
        if (timer) clearTimeout(timer)
        es?.close()
      }
    },

    async post(action, body) {
      try {
        const token = getDemoToken()
        const r = await fetch(`${base}/demo/${action}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json', ...(token ? { 'x-demo-token': token } : {}) },
          body: JSON.stringify(body ?? {}),
        })
        let parsed: DemoResponse
        try {
          parsed = (await r.json()) as DemoResponse
        } catch {
          parsed = { ok: r.ok, error: r.ok ? undefined : `HTTP ${r.status}` }
        }
        return { httpStatus: r.status, body: parsed }
      } catch (err) {
        return { httpStatus: 0, body: { ok: false, error: `Could not reach the server: ${String(err)}` } }
      }
    },

    async probeQuote() {
      try {
        const r = await fetch(`${base}/quote?symbol=QDAY`, { headers: { accept: 'application/json' } })
        const header = r.headers.get('payment-required')
        let paymentRequired: unknown = header ? decodeBase64Json(header) : undefined
        if (paymentRequired === undefined) {
          try {
            paymentRequired = await r.json()
          } catch {
            /* no JSON body */
          }
        }
        return { httpStatus: r.status, paymentRequired }
      } catch (err) {
        return { httpStatus: 0, error: `Could not reach the server: ${String(err)}` }
      }
    },
  }
}

// ---------------------------------------------------------------- mock ----

interface ScriptEvent {
  after: number
  type: LabEvent['type']
  data: Record<string, unknown>
}

export interface Fixture {
  config: LabConfig
  status: LabStatus
  quote402: { status: number; paymentRequired: unknown }
  bench?: Bench
  scripts: Record<string, { response: DemoResponse; events: ScriptEvent[] }>
}

/** Replays a fixture. Timestamps are rewritten to "now" so the log reads naturally. */
export function mockTransport(fixture: Fixture, opts: { speed?: number } = {}): Transport {
  const speed = opts.speed ?? 1
  const listeners = new Set<(e: LabEvent) => void>()
  // A decision keeps the timestamp it got the first time it was emitted (it reappears in snapshots).
  const decisionTimes = new Map<string, number>()
  let current: LabStatus = stamp(structuredClone(fixture.status))

  function stamp<T>(v: T): T {
    const now = Date.now()
    const walk = (o: unknown) => {
      if (Array.isArray(o)) o.forEach(walk)
      else if (o && typeof o === 'object') {
        const rec = o as Record<string, unknown>
        if (rec.at === 0 && typeof rec.message === 'string' && typeof rec.type === 'string') {
          const key = `${rec.type}|${rec.message}|${String(rec.txHash ?? '')}`
          if (!decisionTimes.has(key)) decisionTimes.set(key, now)
          rec.at = decisionTimes.get(key)
        }
        for (const k of Object.keys(rec)) {
          if ((k === 'at' || k === 'updatedAt') && rec[k] === 0) rec[k] = now
          else if (k === 'finalizeAfter' && rec[k] === 0) rec[k] = Math.floor(now / 1000) + (fixture.config.policy?.withdrawDelay ?? 0)
          else walk(rec[k])
        }
      }
    }
    walk(v)
    return v
  }

  const emit = (e: LabEvent) => {
    if (e.type === 'status') current = e.data
    for (const l of listeners) l(e)
  }
  // Script events are stamped when emitted, not when scheduled.
  const emitLater = (e: ScriptEvent, delay: number) =>
    setTimeout(() => emit(stamp({ type: e.type, data: structuredClone(e.data) } as LabEvent)), delay)

  return {
    mock: true,
    getConfig: async () => structuredClone(fixture.config),
    getStatus: async () => structuredClone(current),
    getBench: async () => {
      if (!fixture.bench) throw new Error('the mock fixture has no bench data')
      return structuredClone(fixture.bench)
    },
    subscribe(onEvent, onConn) {
      listeners.add(onEvent)
      onConn('mock')
      return () => listeners.delete(onEvent)
    },
    async post(action) {
      const script = fixture.scripts[action]
      if (!script) return { httpStatus: 404, body: { ok: false, error: 'Not available in the mock fixture.' } }
      let t = 0
      for (const e of script.events) {
        t += e.after / speed
        emitLater(e, t)
      }
      return { httpStatus: script.response.ok ? 200 : 500, body: structuredClone(script.response) }
    },
    async probeQuote() {
      return { httpStatus: fixture.quote402.status, paymentRequired: structuredClone(fixture.quote402.paymentRequired) }
    },
  }
}
