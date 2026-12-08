// SPDX-License-Identifier: Apache-2.0
/**
 * Paying agent: @x402/fetch + batch-settlement client. `payer` funds the channel, a separate
 * `payerAuthorizer` key signs vouchers. Used in-process by the lab and by the standalone CLI.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { decodePaymentRequiredHeader } from '@x402/core/http'
import type { PaymentRequirements } from '@x402/core/types'
import { toClientEvmSigner } from '@x402/evm'
import { batchSettlementABI, computeChannelId } from '@x402/evm/batch-settlement'
import { BatchSettlementEvmScheme as ClientScheme } from '@x402/evm/batch-settlement/client'
import { FileClientChannelStorage } from '@x402/evm/batch-settlement/client/file-storage'
import { decodePaymentResponseHeader, wrapFetchWithPayment, x402Client } from '@x402/fetch'
import { toHex, type Address, type Hex } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import type { Clients } from './chain.ts'

export interface AgentOptions {
  clients: Clients
  network: `eip155:${number}`
  settlement: Address
  token: Address
  payerKey: Hex
  authorizerKey: Hex
  /** Full URL of the paid resource. */
  url: string
  stateDir: string
  priceMax: bigint
  minDeposit: bigint
}

export interface PaidResult {
  index: number
  status: number
  channelId?: string
  charged?: string
  cumulative?: string
  signedCeiling?: string
  latencyMs: number
  reason?: string
}

type PaymentResponseExtra = {
  chargedAmount?: string
  channelState?: { channelId?: string; chargedCumulativeAmount?: string }
  voucherState?: { signedMaxClaimable?: string }
}

export type Agent = ReturnType<typeof createAgent>

export function createAgent(o: AgentOptions) {
  const payer = privateKeyToAccount(o.payerKey)
  const authorizer = privateKeyToAccount(o.authorizerKey)
  mkdirSync(o.stateDir, { recursive: true })
  const saltFile = join(o.stateDir, 'salt.json')
  let salt: Hex = existsSync(saltFile) ? JSON.parse(readFileSync(saltFile, 'utf8')).salt : toHex(randomBytes(32))
  let requirements: PaymentRequirements | undefined
  let channelId: Hex | undefined
  let counter = 0

  const saveSalt = () => writeFileSync(saltFile, JSON.stringify({ salt }))
  saveSalt()
  const storageDir = () => join(o.stateDir, `client-${salt.slice(2, 10)}`)

  const observingFetch: typeof fetch = async (input, init) => {
    const res = await fetch(input, init)
    const h = res.status === 402 ? res.headers.get('PAYMENT-REQUIRED') : null
    if (h) {
      const accept = decodePaymentRequiredHeader(h).accepts.find(a => a.scheme === 'batch-settlement')
      if (accept) requirements = accept as PaymentRequirements
    }
    return res
  }

  const build = () => {
    const scheme = new ClientScheme(toClientEvmSigner(payer, o.clients.publicClient as never), {
      voucherSigner: toClientEvmSigner(authorizer),
      storage: new FileClientChannelStorage({ directory: storageDir() }),
      salt,
      depositPolicy: { depositMultiplier: Number(o.minDeposit / o.priceMax) },
    })
    const client = new x402Client()
    client.register('eip155:*', scheme)
    client.setSpendControls({ allowedAssets: [{ network: o.network, asset: o.token, maxAmountPerPayment: o.priceMax.toString() }] })
    return { scheme, pay: wrapFetchWithPayment(observingFetch, client) }
  }
  let c = build()

  const channelConfig = () => {
    if (!requirements) throw new Error('no payment requirements seen yet: make a paid request first')
    return c.scheme.buildChannelConfig(requirements)
  }
  const currentChannelId = () => (requirements ? computeChannelId(channelConfig(), o.network) : channelId)

  async function readChannel(id: Hex) {
    const [balance, totalClaimed] = (await o.clients.publicClient.readContract({ address: o.settlement, abi: batchSettlementABI, functionName: 'channels', args: [id] })) as readonly [bigint, bigint]
    const [, initiatedAt] = (await o.clients.publicClient.readContract({ address: o.settlement, abi: batchSettlementABI, functionName: 'pendingWithdrawals', args: [id] })) as readonly [bigint, number]
    return { balance, totalClaimed, withdrawPending: Number(initiatedAt) > 0 }
  }

  function newChannel() {
    salt = toHex(randomBytes(32))
    saveSalt()
    requirements = undefined
    channelId = undefined
    c = build()
  }

  return {
    payer: payer.address,
    payerAuthorizer: authorizer.address,
    get salt() { return salt },
    get channelId() { return currentChannelId() },

    /** One paid request. Never throws: failures come back as status + reason. */
    async payOnce(): Promise<PaidResult> {
      const index = counter++
      const t0 = performance.now()
      try {
        const res = await c.pay(o.url)
        await res.text()
        const latencyMs = Math.round((performance.now() - t0) * 100) / 100
        if (res.status !== 200) {
          const h = res.headers.get('PAYMENT-REQUIRED')
          const reason = h ? decodePaymentRequiredHeader(h).error : `HTTP ${res.status}`
          return { index, status: res.status, latencyMs, reason, channelId: currentChannelId() }
        }
        const h = res.headers.get('PAYMENT-RESPONSE')
        const extra = (h ? (decodePaymentResponseHeader(h).extra as PaymentResponseExtra) : undefined) ?? {}
        if (extra.channelState?.channelId) channelId = extra.channelState.channelId as Hex
        return {
          index, status: 200, latencyMs, channelId,
          charged: extra.chargedAmount, cumulative: extra.channelState?.chargedCumulativeAmount, signedCeiling: extra.voucherState?.signedMaxClaimable,
        }
      } catch (err) {
        return { index, status: 0, latencyMs: Math.round((performance.now() - t0) * 100) / 100, reason: err instanceof Error ? err.message : String(err) }
      }
    },

    /** Opens a fresh channel (new salt) if the current one is refunded, drained or withdrawing. */
    async ensureOpenChannel(): Promise<boolean> {
      const id = currentChannelId()
      if (!id) return false
      const ch = await readChannel(id)
      if (ch.balance === 0n) return false // never funded: the next request deposits
      if (ch.withdrawPending || ch.balance - ch.totalClaimed < o.priceMax) {
        newChannel()
        return true
      }
      return false
    },

    newChannel,

    /** Wipes local voucher state (same salt): the next request recovers from the server's corrective 402. */
    resetState() {
      rmSync(storageDir(), { recursive: true, force: true })
      c = build()
    },

    /** payerAuthorizer calls `initiateWithdraw` for the unclaimed escrow of the current channel. */
    async initiateWithdraw(): Promise<Hex> {
      const config = channelConfig()
      const ch = await readChannel(computeChannelId(config, o.network))
      const wallet = o.clients.walletFor(o.authorizerKey)
      return wallet.writeContract({
        address: o.settlement, abi: batchSettlementABI, functionName: 'initiateWithdraw',
        args: [config as never, ch.balance - ch.totalClaimed], type: 'legacy', chain: o.clients.chain,
      })
    },

    async finalizeWithdraw(): Promise<Hex> {
      const wallet = o.clients.walletFor(o.authorizerKey)
      return wallet.writeContract({ address: o.settlement, abi: batchSettlementABI, functionName: 'finalizeWithdraw', args: [channelConfig() as never], type: 'legacy', chain: o.clients.chain })
    },

    /** Cooperative refund through the server (server claims outstanding vouchers + signs Refund). */
    refund() {
      return c.scheme.refund(o.url, { fetch: observingFetch })
    },

    readChannel,
  }
}
