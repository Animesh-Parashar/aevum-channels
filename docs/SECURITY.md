# Security model and threat model

This document describes who can do what in an Aevum Channels deployment, which properties are
enforced on-chain, which depend on off-chain operation, and what has and has not been reviewed.

Line references are to `contracts/src/x402BatchSettlement.sol` in this repository.

## 1. What is inherited and what is ours

| Component | Origin | Reviewed by |
|---|---|---|
| `x402BatchSettlement`, `ERC3009DepositCollector`, `DepositCollector` | x402-foundation/x402 (Apache-2.0), commit `b823aa5` | Cantina, May 2026, at commit `ca60063c` (upstream build). The upstream remediation commits after that audit are included. |
| Shanghai build changes (4, listed in `contracts/AEVUM_CHANGES.md`) | This repository | **Not audited.** |
| Invariant suite, Aevum fork tests | This repository | — |
| SDK address-registry patch, settlement policy layer, finality tracker | This repository | **Not audited.** |

The upstream audit reports in `contracts/audits/` apply to the upstream build. They do not cover a
modified build, so they do not cover this one.

## 2. Roles

A channel is identified by the EIP-712 hash of an immutable configuration:
`{payer, payerAuthorizer, receiver, receiverAuthorizer, token, withdrawDelay, salt}`. Changing any
field gives a different channel.

| Role | Holder in our deployment | Can | Cannot |
|---|---|---|---|
| **payer** | The person or organisation funding the agent | Authorize deposits (ERC-3009 signature on tUSD8). Start and finish a timed withdrawal. | Sign vouchers when a `payerAuthorizer` is set. |
| **payerAuthorizer** | The agent's key | Sign vouchers (ECDSA). **Start and finish a timed withdrawal.** | Deposit, refund or claim. Receive funds: withdrawals always pay `payer`. |
| **receiver** | The API provider's payout address | Claim, refund directly. Receives `settle` payouts. | — |
| **receiverAuthorizer** | The API server's signing key | Claim and refund directly. Sign claim batches and refunds for a relayer. | Receive funds. |
| **facilitator / relayer** | Any address that pays gas | Submit deposits, signed claim batches, signed refunds, `settle`, `multicall`. | Redirect funds or act without the required signature. |

Tokens leave the contract in exactly three places: `settle` pays the `receiver`, `finalizeWithdraw`
pays the `payer`, and refunds pay the `payer`. No path pays the caller or an authorizer.

## 3. On-chain guarantees

These are checked by the upstream unit tests, our fork tests against the real tUSD8, and our
invariant suite (`contracts/test/aevum/BatchSettlementInvariants.t.sol`, 256 runs × 50 calls).

1. A channel can never have claimed more than it holds: `totalClaimed ≤ balance`.
2. `totalClaimed` only increases, including across withdrawals, refunds and re-deposits.
3. A claim cannot exceed the cumulative ceiling the `payerAuthorizer` signed.
4. Replaying an older voucher is a no-op.
5. Solvency: the contract's token balance equals unclaimed escrow plus claimed-but-unsettled funds.
6. A receiver's claimed and settled totals equal the sum over its channels, and settled funds reach
   the receiver.
7. The ERC-3009 deposit nonce is `keccak256(channelId, salt)`, so a deposit signature cannot be
   redirected to another channel.

## 4. Properties you must handle off-chain

These are documented upstream behaviour, not bugs introduced here. The client, server and policy
layer in this repository handle them as described.

**Vouchers never expire.** A voucher stays valid for its channel for the life of the channel.
After a withdrawal and a re-deposit into the *same* channel configuration, an older voucher with a
higher ceiling can claim against the new funds. Upstream's May 2026 audit raised this and it was
acknowledged without a contract change. `test_fork_oldVoucherClaimableAfterRedeposit_sameConfig`
demonstrates it.
*Handling:* clients open a new channel (new salt) instead of re-depositing into a drained one.

**A timed withdrawal is not revocation.**
- After `initiateWithdraw`, the receiver side can keep claiming any voucher it holds until
  `finalizeWithdraw` is mined. That includes the time after the delay has elapsed.
- A pending withdrawal has no expiry, and later deposits do not cancel it.
- The fast exit is a cooperative refund from the receiver side, which is immediate.

**If the agent key is compromised**, the attacker can:
- sign vouchers up to any ceiling. Only the receiver side can submit them, and the money goes to
  the receiver. The exposure is the channel's unclaimed escrow plus any future top-up to that
  channel.
- start a withdrawal. This only pays the payer, but it can occupy the channel's single
  pending-withdrawal slot.

*Response:*
1. The server stops accepting the key.
2. The receiver claims what was legitimately charged and refunds the rest (immediate).
3. The payer opens a new channel with a new agent key.
4. The old channel is never funded again.

**A malicious receiver** can claim up to the highest ceiling the agent signed, bounded by the
balance. That is a trust violation, not a protocol violation. The agent bounds it by signing
ceilings close to what it was actually charged, as the x402 client does: previous total plus one
request's maximum price.

**Token controls.** tUSD8 is a USDC-style token with a blacklister and a pause switch. If a payer
or receiver is blacklisted, transfers out of the contract to that address revert and the funds stay
in escrow. Upstream's audit raised this for USDC and it was acknowledged.

## 5. Aevum-specific risks (finality)

Aevum is a Polygon CDK validium. A transaction goes through three stages:
- **trusted:** executed by the sequencer, about 1 s;
- **virtual:** batch posted to the data-availability chain, about 30 min;
- **verified:** batch proven, which is what the `finalized` block tag reports, about 75–96 min.

`tools/` and `packages/finality` contain the probes.

Every channel event happens on the same chain, so a rollback of trusted state is consistent
on-chain. What a rollback does *not* undo is off-chain state: responses already served, and the
server's record of what it has claimed.

The upstream server raises its stored claimed total when a claim transaction is accepted and never
lowers it. So if a claim is included at the trusted stage and then rolled back:
- the server would believe the claim succeeded and would not claim again;
- the payer could then finalize a withdrawal that takes that escrow.

`packages/settlement-policy` closes this gap:
- it records every claim and settle transaction;
- it follows each one through the trusted, virtual and verified stages;
- if a claim's receipt disappears or its block hash changes, it lowers the server's record to the
  on-chain value and claims again.

It also watches `WithdrawInitiated` events and claims immediately for affected channels.
`withdrawDelay` defaults to 2 hours, longer than the worst observed time to verification, so a
prompt claim is verified before any withdrawal can be finalized.

We have no evidence that Aevum's sequencer has ever rolled back trusted state; the mechanism exists
in cdk-erigon. The policy layer is a guard against it, not a response to an observed incident.

## 6. Operational assumptions

- One public HTTPS RPC (`https://rpc-test.qday.info`) and no failover. If the claim path stays down
  for longer than `withdrawDelay`, the receiver can lose unclaimed charges.
- `eth_getLogs` is limited to 1,000 blocks (about 17 minutes) per call. The withdrawal watcher pages
  and persists its cursor.
- Keys in the demo are testnet-only. Never reuse them with real funds.
