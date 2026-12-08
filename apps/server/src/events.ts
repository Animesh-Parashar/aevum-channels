// SPDX-License-Identifier: Apache-2.0
/** Server-Sent Events fan-out and request statistics. */
import type { Response } from 'express'

export class EventHub {
  readonly #clients = new Set<Response>()

  get size() {
    return this.#clients.size
  }

  attach(res: Response): void {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' })
    res.write(': connected\n\n')
    this.#clients.add(res)
    const ping = setInterval(() => res.write(': ping\n\n'), 15_000)
    res.on('close', () => {
      clearInterval(ping)
      this.#clients.delete(res)
    })
  }

  send(type: 'request' | 'decision' | 'tx' | 'status', data: unknown): void {
    if (!this.#clients.size) return
    const msg = `event: ${type}\ndata: ${JSON.stringify(data, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))}\n\n`
    for (const c of this.#clients) c.write(msg)
  }

  close(): void {
    for (const c of this.#clients) c.end()
    this.#clients.clear()
  }
}

export function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))
  return Math.round(sorted[i] * 100) / 100
}

/**
 * Counts paid-resource requests that carried a payment (`total = paid + rejected + other`); the
 * unpaid 402 probe the x402 client sends first is counted separately. Latency percentiles are
 * server-side, over the last 1000 paid (200) requests.
 */
export class RequestStats {
  total = 0
  paid = 0
  rejected = 0
  unpaidProbes = 0
  readonly #lat: number[] = []

  record(status: number, latencyMs: number, carriedPayment: boolean): void {
    if (!carriedPayment) {
      this.unpaidProbes++
      return
    }
    this.total++
    if (status === 200) {
      this.paid++
      this.#lat.push(latencyMs)
      if (this.#lat.length > 1000) this.#lat.shift()
    } else this.rejected++
  }

  snapshot() {
    const s = [...this.#lat].sort((a, b) => a - b)
    return { total: this.total, paid: this.paid, rejected: this.rejected, p50ms: percentile(s, 50), p95ms: percentile(s, 95), unpaidProbes: this.unpaidProbes }
  }
}
