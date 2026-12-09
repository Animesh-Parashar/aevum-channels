// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest'
import { serialSend, serializeSends } from '../src/chain.ts'

const tick = (ms: number) => new Promise(r => setTimeout(r, ms))

describe('serialSend', () => {
  it('runs sends from one address one at a time, in call order', async () => {
    const log: string[] = []
    const job = (id: string, ms: number) => async () => {
      log.push(`start ${id}`)
      await tick(ms)
      log.push(`end ${id}`)
      return id
    }
    const r = await Promise.all([serialSend('0xAb', job('a', 30)), serialSend('0xab', job('b', 5)), serialSend('0xAB', job('c', 1))])
    expect(r).toEqual(['a', 'b', 'c'])
    expect(log).toEqual(['start a', 'end a', 'start b', 'end b', 'start c', 'end c'])
  })

  it('keeps the queue going after a failed send, and does not serialize different addresses', async () => {
    const log: string[] = []
    const failed = serialSend('0x1', async () => { await tick(20); throw new Error('nonce too low') })
    const next = serialSend('0x1', async () => (log.push('next'), 'ok'))
    const other = serialSend('0x2', async () => (log.push('other'), 'ok'))
    await expect(failed).rejects.toThrow('nonce too low')
    expect(await next).toBe('ok')
    await other
    expect(log).toEqual(['other', 'next'])
  })

  it('wraps a wallet client so writeContract and sendTransaction share the queue', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const fake = async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await tick(10)
      inFlight--
      return '0xhash' as const
    }
    const w = serializeSends({ account: { address: '0xfac' }, writeContract: fake, sendTransaction: fake })
    await Promise.all([w.writeContract(), w.sendTransaction(), w.writeContract()])
    expect(maxInFlight).toBe(1)
  })
})
