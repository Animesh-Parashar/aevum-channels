// SPDX-License-Identifier: Apache-2.0
/**
 * P0: recommended configuration for running the upstream x402 `batch-settlement`
 * self-managed server on QDay Aevum (chain 44005). See docs/SECURITY.md §5 for the finality model.
 */

/** Recommended values for the upstream server / client and this policy layer. */
export const AEVUM_RECOMMENDED = {
  /**
   * Channel `withdrawDelay` in seconds (client-chosen, server should require it).
   * Measured verified lag on Aevum is 75–96 min; 7200 s = 96 min + 24 min margin. A claim
   * submitted within a minute of `initiateWithdraw` is therefore *verified* (proof accepted)
   * before `finalizeWithdraw` becomes possible, so a trusted-state rollback (§3.2) cannot
   * race the payer's finalize. Cooperative clients are unaffected: refunds are immediate.
   */
  withdrawDelay: 7200,
  /**
   * Upstream has no claim timer unless this is set (channelManager.ts:479). 60 s keeps every
   * accepted voucher claimed within a minute, far inside even the 15-min contract minimum delay.
   */
  claimIntervalSecs: 60,
  /** Settle is permissionless and idempotent; 5 min bounds receiver-side liveness only. */
  settleIntervalSecs: 300,
  /**
   * EIP-3009 deposit authorization lifetime (`validBefore = now + maxTimeoutSeconds`).
   * 1 h > ~30 min virtual lag, so a deposit rolled back from trusted state can still be
   * re-broadcast after recovery. Pending-lock TTL upstream is clamped to 10 min anyway.
   */
  maxTimeoutSeconds: 3600,
  /** Reconciler poll period (journal SENT→TRUSTED→VIRTUAL→VERIFIED transitions). */
  reconcileIntervalMs: 15_000,
  /** SENT with no receipt after this long is treated as DROPPED (re-claim is idempotent). */
  dropAfterMs: 120_000,
  /** Withdraw watcher poll period. */
  watchIntervalMs: 30_000,
  /** Aevum `eth_getLogs` range cap (blocks per request). */
  maxLogRange: 1000,
  /**
   * Deadline guard margin: alert and pause deposits when `now > finalizeAfter − 30 min`
   * and the channel's claim has not reached TRUSTED.
   */
  deadlineMarginSecs: 1800,
} as const
