// SPDX-License-Identifier: Apache-2.0
import { appendFileSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TxJournal } from '../src/journal.ts'

const tmp = () => join(mkdtempSync(join(tmpdir(), 'sp-j-')), 'j.jsonl')

describe('TxJournal', () => {
  it('reloads the last snapshot per hash and is idempotent on record', () => {
    const p = tmp()
    const j = new TxJournal(p)
    j.record({ hash: '0xAB', kind: 'claim', now: 1 })
    j.update('0xab', { state: 'TRUSTED', blockNumber: '7', claims: [{ channelId: '0x1', target: '5' }] }, 2)
    expect(j.record({ hash: '0xab', kind: 'settle' }).kind).toBe('claim')
    j.record({ hash: '0xcd', kind: 'settle', now: 3 })
    j.close()
    const k = new TxJournal(p)
    expect(k.get('0xAB')).toMatchObject({ state: 'TRUSTED', blockNumber: '7', updatedAt: 2 })
    expect(k.active().map(e => e.hash).sort()).toEqual(['0xab', '0xcd'])
    expect(readFileSync(p, 'utf8').trim().split('\n')).toHaveLength(3)
  })

  it('tolerates a torn last line (crash mid-append) and keeps appending cleanly', () => {
    const p = tmp()
    const j = new TxJournal(p)
    j.record({ hash: '0x01', kind: 'claim' })
    j.update('0x01', { state: 'VIRTUAL' })
    j.close()
    appendFileSync(p, '{"hash":"0x01","kind":"claim","state":"ROLLED_BA') // torn write
    const k = new TxJournal(p)
    expect(k.skippedLines).toBe(1)
    expect(k.get('0x01')!.state).toBe('VIRTUAL')
    k.record({ hash: '0x02', kind: 'settle' })
    k.close()
    const m = new TxJournal(p)
    expect(m.skippedLines).toBe(1)
    expect(m.get('0x02')!.state).toBe('SENT')
    expect(m.get('0x01')!.state).toBe('VIRTUAL')
  })
})
