// SPDX-License-Identifier: Apache-2.0
import type { Decision } from './types.ts'

/**
 * Bounded, in-order log of policy decisions. First-class output: every state change the
 * policy makes (tier transitions, row lowering, re-claims, pauses) is recorded here with a
 * timestamp and tx hash so a status page can explain *why* money moved.
 */
export class DecisionLog {
  readonly #entries: Decision[] = []
  readonly #listeners = new Set<(d: Decision) => void>()
  readonly #max: number
  readonly #now: () => number

  constructor(opts: { max?: number; now?: () => number } = {}) {
    this.#max = opts.max ?? 500
    this.#now = opts.now ?? Date.now
  }

  /** Appends a decision and notifies subscribers. */
  add(d: Omit<Decision, 'at' | 'level'> & { level?: Decision['level'] }): Decision {
    const entry: Decision = { at: this.#now(), level: 'info', ...d }
    this.#entries.push(entry)
    if (this.#entries.length > this.#max) this.#entries.shift()
    for (const l of this.#listeners) {
      try { l(entry) } catch { /* listener errors never break the policy */ }
    }
    return entry
  }

  /** Most recent `limit` decisions, newest last. */
  recent(limit = 100): Decision[] {
    return this.#entries.slice(-limit)
  }

  /** Subscribes to new decisions; returns an unsubscribe function. */
  subscribe(fn: (d: Decision) => void): () => void {
    this.#listeners.add(fn)
    return () => this.#listeners.delete(fn)
  }
}
