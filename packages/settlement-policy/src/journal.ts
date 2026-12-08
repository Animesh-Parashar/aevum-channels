// SPDX-License-Identifier: Apache-2.0
import { closeSync, fsyncSync, mkdirSync, openSync, readFileSync, writeSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'

/** Kind of journaled transaction. */
export type TxKind = 'claim' | 'settle' | 'deposit' | 'refund'

/**
 * Journal state machine (notes §5 P1):
 * SENT → TRUSTED → VIRTUAL → VERIFIED (terminal); SENT → DROPPED;
 * TRUSTED|VIRTUAL → ROLLED_BACK; reverted receipt → FAILED. Terminal states are final.
 */
export type TxState = 'SENT' | 'TRUSTED' | 'VIRTUAL' | 'VERIFIED' | 'DROPPED' | 'ROLLED_BACK' | 'FAILED'

export const TERMINAL: ReadonlySet<TxState> = new Set(['VERIFIED', 'DROPPED', 'ROLLED_BACK', 'FAILED'])
/** Rank of the "included" states; used to keep transitions monotone. */
export const STATE_RANK: Record<TxState, number> = { SENT: 0, TRUSTED: 1, VIRTUAL: 2, VERIFIED: 3, DROPPED: -1, ROLLED_BACK: -1, FAILED: -1 }

export interface JournalEntry {
  hash: string
  kind: TxKind
  state: TxState
  createdAt: number
  updatedAt: number
  /** Inclusion point recorded at TRUSTED; a different canonical hash here means rollback. */
  blockNumber?: string
  blockHash?: string
  /** Per-channel `newTotalClaimed` from the receipt's `Claimed` events (chain truth). */
  claims?: { channelId: string; target: string }[]
  /** Channels the caller believes this tx touches (used before a receipt exists). */
  channelHints?: string[]
  /** Deposit only: opaque signed authorization for re-broadcast. */
  payload?: unknown
}

/**
 * Durable append-only JSONL journal. Every write appends the full entry snapshot and
 * fsyncs; on load, the last snapshot per hash wins. A torn final line (crash mid-write)
 * is skipped and the file is re-terminated before the next append.
 * Omit `path` for an in-memory journal (tests).
 */
export class TxJournal {
  readonly #entries = new Map<string, JournalEntry>()
  readonly #path: string | undefined
  #fd: number | undefined
  /** Number of unparsable lines skipped on load (diagnostics). */
  skippedLines = 0

  constructor(path?: string) {
    this.#path = path
    if (!path) return
    mkdirSync(dirname(path), { recursive: true })
    let needsNewline = false
    if (existsSync(path)) {
      const text = readFileSync(path, 'utf8')
      needsNewline = text.length > 0 && !text.endsWith('\n')
      for (const line of text.split('\n')) {
        if (!line.trim()) continue
        try {
          const e = JSON.parse(line) as JournalEntry
          if (typeof e.hash === 'string' && typeof e.state === 'string') this.#entries.set(e.hash, e)
          else this.skippedLines++
        } catch {
          this.skippedLines++
        }
      }
    }
    this.#fd = openSync(path, 'a')
    if (needsNewline) this.#write('\n')
  }

  #write(s: string): void {
    if (this.#fd === undefined) return
    writeSync(this.#fd, s)
    fsyncSync(this.#fd)
  }

  #persist(e: JournalEntry): JournalEntry {
    this.#entries.set(e.hash, e)
    this.#write(JSON.stringify(e) + '\n')
    return e
  }

  /** Records a new tx in state SENT (or `state`). Idempotent: an existing hash is returned unchanged. */
  record(e: Omit<JournalEntry, 'state' | 'createdAt' | 'updatedAt'> & { state?: TxState; now?: number }): JournalEntry {
    const hash = e.hash.toLowerCase()
    const existing = this.#entries.get(hash)
    if (existing) return existing
    const now = e.now ?? Date.now()
    const { now: _n, ...rest } = e
    return this.#persist({ ...rest, hash, state: e.state ?? 'SENT', createdAt: now, updatedAt: now })
  }

  /** Applies a patch to an entry and appends the new snapshot. */
  update(hash: string, patch: Partial<Omit<JournalEntry, 'hash'>>, now = Date.now()): JournalEntry {
    const cur = this.#entries.get(hash.toLowerCase())
    if (!cur) throw new Error(`journal: unknown tx ${hash}`)
    return this.#persist({ ...cur, ...patch, updatedAt: now })
  }

  get(hash: string): JournalEntry | undefined {
    return this.#entries.get(hash.toLowerCase())
  }

  all(): JournalEntry[] {
    return [...this.#entries.values()]
  }

  /** Entries not yet in a terminal state. */
  active(): JournalEntry[] {
    return this.all().filter(e => !TERMINAL.has(e.state))
  }

  close(): void {
    if (this.#fd !== undefined) closeSync(this.#fd)
    this.#fd = undefined
  }

  get path(): string | undefined {
    return this.#path
  }
}
