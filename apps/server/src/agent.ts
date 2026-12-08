// SPDX-License-Identifier: Apache-2.0
/**
 * Paying agent: @x402/fetch + batch-settlement client. `payer` funds the channel, a separate
 * `payerAuthorizer` key signs vouchers. Used in-process by the lab and by the standalone CLI.
 */
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { decodePaymentRequiredHeader, encodePaymentSignatureHeader } from '@x402/core/http'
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

/** Outcome of {@link Agent.payStaleVoucher}: one voucher deliberately sent on a withdrawing channel. */
export interface StaleVoucherResult {
  status: number
  reason?: string
  channelId: Hex
  /** Cumulative ceiling of the voucher the agent signed (base units). */
  signedCeiling: string
  latencyMs: number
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
  /** Salt of the channel this agent last called `initiateWithdraw` on (it may since have moved to a fresh channel). */
  let withdrawingSalt: Hex | undefined

  const saveSalt = () => writeFileSync(saltFile, JSON.stringify({ salt }))
  saveSalt()
  const storageDir = (s: Hex = salt) => join(o.stateDir, `client-${s.slice(2, 10)}`)

  const observingFetch: typeof fetch = async (input, init) => {
    const res = await fetch(input, init)
    const h = res.status === 402 ? res.headers.get('PAYMENT-REQUIRED') : null
    if (h) {
      const accept = decodePaymentRequiredHeader(h).accepts.find(a => a.scheme === 'batch-settlement')
      if (accept) requirements = accept as PaymentRequirements
    }
    return res
  }

  const build = (s: Hex = salt) => {
    const scheme = new ClientScheme(toClientEvmSigner(payer, o.clients.publicClient as never), {
      voucherSigner: toClientEvmSigner(authorizer),
      storage: new FileClientChannelStorage({ directory: storageDir(s) }),
      salt: s,
      depositPolicy: { depositMultiplier: Number(o.minDeposit / o.priceMax) },
    })
    const client = new x402Client()
    client.register('eip155:*', scheme)
    client.setSpendControls({ allowedAssets: [{ network: o.network, asset: o.token, maxAmountPerPayment: o.priceMax.toString() }] })
    return { scheme, client, pay: wrapFetchWithPayment(observingFetch, client) }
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

    /**
     * Demo of the server-side refusal: deliberately signs ONE next cumulative voucher on the channel
     * with a pending withdrawal (the current one, else the one this agent last withdrew from) through
     * the upstream x402 client (`x402Client.createPaymentPayload`), and sends it to the paid resource.
     * Never sends a deposit: if the next voucher would need a top-up it throws instead, so no on-chain
     * transaction can result. Local voucher state is not advanced (the voucher is expected to be refused).
     */
    async payStaleVoucher(): Promise<StaleVoucherResult> {
      const probe = await fetch(o.url)
      await probe.text()
      const h = probe.headers.get('PAYMENT-REQUIRED')
      if (probe.status !== 402 || !h) throw new Error(`expected an unpaid 402 from the paid resource, got HTTP ${probe.status}`)
      const paymentRequired = decodePaymentRequiredHeader(h)
      const accept = paymentRequired.accepts.find(a => a.scheme === 'batch-settlement') as PaymentRequirements | undefined
      if (!accept) throw new Error('the server does not offer batch-settlement')
      requirements = accept

      let target: { built: ReturnType<typeof build>; channelId: Hex } | undefined
      for (const s of [...new Set([salt, withdrawingSalt].filter((x): x is Hex => !!x))]) {
        const built = s === salt ? c : build(s)
        const id = computeChannelId(built.scheme.buildChannelConfig(accept), o.network)
        if ((await readChannel(id)).withdrawPending) {
          target = { built, channelId: id }
          break
        }
      }
      if (!target) throw new Error('no channel of this agent has a pending withdrawal: initiate a withdrawal first')

      const payload = await target.built.client.createPaymentPayload(paymentRequired)
      const p = payload.payload as { type?: string; voucher?: { maxClaimableAmount?: string } }
      if (p.type !== 'voucher') throw new Error(`the next payment on ${target.channelId} would be a ${p.type ?? 'non-voucher'} payload (deposit); not sent`)
      const t0 = performance.now()
      const res = await fetch(o.url, { headers: { 'PAYMENT-SIGNATURE': encodePaymentSignatureHeader(payload) } })
      await res.text()
      const latencyMs = Math.round((performance.now() - t0) * 100) / 100
      const ph = res.status === 402 ? res.headers.get('PAYMENT-REQUIRED') : null
      const reason = ph ? decodePaymentRequiredHeader(ph).error : res.status === 200 ? undefined : `HTTP ${res.status}`
      return { status: res.status, reason, channelId: target.channelId, signedCeiling: p.voucher?.maxClaimableAmount ?? '', latencyMs }
    },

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
      withdrawingSalt = salt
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
