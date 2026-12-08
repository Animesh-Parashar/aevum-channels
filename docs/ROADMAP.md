# Roadmap (after the hackathon)

None of the items below is implemented. This page lists planned work only. What exists today is described in the [README](../README.md) and [ARCHITECTURE.md](ARCHITECTURE.md).

## 1. Upstream first

- **A PR for the deployment registry.**
  - Propose `registerBatchSettlementDeployment` to x402-foundation/x402. The patch is `x402-ts/aevum-sdk.patch` and keeps canonical behaviour when nothing is registered.
  - Also propose the `settleGasLimit` option.
  - Goal: any non-canonical deployment works with the stock SDK.
- **A non-Cancun build profile.**
  - Offer upstream a Foundry profile for Shanghai chains.
  - The profile would use the storage `ReentrancyGuard` and an OpenZeppelin version without `mcopy`, or a refactor that avoids `recoverCalldata`.
  - It would also include a CI job that runs `check-shanghai`.
- **Track upstream remediations.** Rebase on new upstream commits, re-run the invariant and fork suites, and redeploy with the same salt and a new version tag.

## 2. QDay integration

- **QDay facilitator.**
  - Submit `batch-settlement` to QDay's facilitator so API providers don't need to run their own.
  - The facilitator would run the finality policy (journal, reconciler, withdrawal watcher) as a shared service.
- **Explorer source verification**, once Aevum's explorer supports it. Today the deployment is checked by comparing bytecode (`tools/verify-deployment.py`).
- **Paymaster or sponsored gas** for the claim and settle transactions, and for the agent's `initiateWithdraw`.
- **Post-quantum keys (QDay Phase 2).**
  - Vouchers are ECDSA today.
  - The contract already falls back to `SignatureChecker` (ERC-1271) when no `payerAuthorizer` is set. A smart-account payer with PQ signature validation could sign vouchers through that path.
  - Gas and latency need measuring before we commit to this.

## 3. Identity and policy

- **ERC-8004 agent identity**, once it is available on Aevum. Gate channel admission and provisional credit on identity or reputation.
- **Per-agent spending policy on the client side**, such as daily caps and allowed endpoints, enforced before vouchers are signed.

## 4. Production hardening

- **Storage.**
  - Replace `FileChannelStorage` and the JSONL journal with Redis or Postgres.
  - Add multi-instance locking for the ChannelManager and the watcher cursor.
- **RPC redundancy.** Use several Aevum RPC endpoints with failover. Today there is a single endpoint, and a claim outage longer than `withdrawDelay` can lose unclaimed charges.
- **Monitoring.** Export the decision log and tier lag as metrics, and alert on the deadline guard and on any `ROLLED_BACK` transaction.
- **Key management.** Keep the server and facilitator keys in a KMS or HSM, and rotate them.
- **Audit** of the 4 contract changes, the SDK patch and the settlement policy.
- **Settlement latency benchmark.** Measure claim → verified time on testnet. Today the repository reports no settlement-latency figure (`settlementLatency: null`).
