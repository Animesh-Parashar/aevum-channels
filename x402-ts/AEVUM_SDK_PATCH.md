# Aevum patch to the vendored x402 SDK

Base: the unmodified snapshot in this directory (x402-foundation/x402 @ `b823aa5a`, see `UPSTREAM.md`).
Full diff: `aevum-sdk.patch` (`diff -ruN` against the pristine tree; apply from the repo root with `patch -p1`,
or from `x402-ts/` with `patch -p2`).

## Why

QDay Aevum (eip155:44005) is a Shanghai-level EVM. The upstream `x402BatchSettlement` bytecode uses
`TSTORE`, so it cannot run there. Aevum runs a Shanghai rebuild, which has different init code and therefore a
different CREATE2 address (`contracts/AEVUM_CHANGES.md`). The SDK hard-codes the canonical
settlement and ERC-3009 collector addresses in the EIP-712 domain, channel id, ERC-3009 `to`, contract reads,
log filters and tx targets. Without this patch, nothing in the scheme works on a non-canonical deployment.

## What

### 1. Per-chain deployment registry, falling back to canonical (behaviour unchanged when nothing is registered)

New `packages/mechanisms/evm/src/batch-settlement/deployments.ts`:

```ts
registerBatchSettlementDeployment(networkOrChainId, { settlement, erc3009DepositCollector }): void
unregisterBatchSettlementDeployment(networkOrChainId): void
getBatchSettlementAddresses(networkOrChainId): { settlement, erc3009DepositCollector } // registered ?? canonical
```

- Addresses are stored checksummed and keyed by numeric chain id. You can pass a CAIP-2 string or a number.
- The registry is stored on `globalThis` under `Symbol.for("@x402/evm/batch-settlement/deployments")`.
  This is necessary because every subpath export is a separate CJS bundle (tsup does not split CJS), and the ESM
  and CJS copies would otherwise each have their own Map. A registration made through any entry point is visible
  to all of them; a unit test checks this.
- It is exported from `@x402/evm/batch-settlement`, `/client`, `/server` and `/facilitator`.
- Register once at startup in every process (client, server and facilitator) before building or verifying
  payments.
- No wire-format change: nothing new goes into `PaymentRequirements.extra`. The addresses are configured out of
  band, so a 402 cannot redirect a client's ERC-3009 authorization to an arbitrary contract.
- The Permit2 path is untouched. It still uses the canonical constants, and Aevum has no Permit2. Multicall3
  also keeps its canonical address, which is deployed on Aevum.

| File | Change |
|---|---|
| `batch-settlement/utils.ts` | `getBatchSettlementEip712Domain(chainId).verifyingContract` now comes from the registry. Every EIP-712 hash and signature goes through this function: channel id, voucher, ClaimBatch, Refund, local voucher verify, `validateChannelConfig`. |
| `client/eip3009.ts` | `ReceiveWithAuthorization.to` is the registered collector for the requirement's chain. |
| `client/channel.ts` | `readChannelBalanceAndTotalClaimed(signer, channelId, networkOrChainId)` reads `channels()` from the registered settlement. This read is used for cold-start recovery. |
| `client/recovery.ts` | Passes `accept.network` at both call sites (corrective-402 recovery). |
| `facilitator/utils.ts` | `readChannelState(signer, channelId, network)` (Multicall3 targets) and `findChannelEvents(logs, event, channelId, network)` (log emitter filter) take the network. |
| `facilitator/deposit-eip3009.ts` | `getEip3009DepositCollectorAddress(network)`. The expected `to` in ERC-3009 signature verification is the registered collector. |
| `facilitator/deposit.ts` | The `deposit` eth_call simulation, the pre-state Multicall reads, the `deposit` tx, the ERC-6492 counterfactual simulation (new `network` parameter), the receipt `Deposited` filter and the collector argument all use the registered addresses for `requirements.network`. |
| `facilitator/claim.ts` | The `claimWithSignature` simulation and tx, and the failed-claim state read. |
| `facilitator/settle.ts` | `settle` reads, simulation and tx. |
| `facilitator/refund.ts` | The refund/multicall target, the pre and post reads, and the receipt event filters. `network` is passed down to `eventRefundBalance` and `deriveRefundState`. |
| `facilitator/voucher.ts` | `readChannelStateCovering` takes the network. |
| `attestation.ts` | `decodeClaimAttestation` filters `Claimed` logs by the registered settlement for its `network`. `claimedRowKeysFromLogs(logs, network?)` gets an optional network; when it is omitted, the canonical address is used, as upstream does. |
| `index.ts`, `client/index.ts`, `server/index.ts`, `facilitator/index.ts` | Re-export the registry API and the `BatchSettlementDeployment` type. |

The helpers whose signatures changed (`readChannelState`, `findChannelEvents`,
`readChannelBalanceAndTotalClaimed`, `getEip3009DepositCollectorAddress`) now take the network as a **required**
parameter. If a call site is missed, the build fails instead of silently falling back to the canonical address.
None of these helpers is exported from a public barrel.

### 2. `settle` gas limit can be overridden (default unchanged)

`facilitator/settle.ts` hard-codes `SETTLE_GAS_LIMIT = 120_000n`. Upstream does this on purpose: estimating gas
for `settle` is unsafe because the function has two very different cost paths. The patch exports the constant,
adds `executeSettle(..., gasLimit = SETTLE_GAS_LIMIT)`, and adds a facilitator scheme option
`new BatchSettlementEvmScheme(signer, authorizer, { settleGasLimit })`.

**Measured** with the Shanghai build on an anvil fork of Aevum (tx `gasUsed` from receipts, including the 21k
intrinsic gas; `scripts/lifecycle-fork.ts`):

| `settle` case | gasUsed |
|---|---|
| first settle to a fresh receiver (zero to non-zero `receivers` slot and token balance; worst case observed) | 76,179 |
| later settles | 54,279 and 59,079 |

**Decision:** keep 120k as the default. The worst case observed leaves about 37% headroom, and `settle` has no
loop. The override exists in case QDay's gas schedule or tUSD8 changes.

### 3. Build-config fix (separate lead commit `c7aa08e`; also included in `aevum-sdk.patch`)

`packages/http/express/package.json` made these changes:

- `@x402/extensions: workspace:~` was changed to `2.33.0` from npm. That package is not vendored. `@x402/express`
  only imports it dynamically when routes declare the bazaar extension, but tsup and its type declarations need it
  to resolve.
- The optional peer `@x402/paywall: workspace:^` was dropped. pnpm 9 cannot resolve a `workspace:` peer that is
  not in the workspace, and auto-install-peers would otherwise pull in the full wallet UI stack. The server falls
  back to upstream's static paywall HTML when it is absent.

## Tests

Run `packages/mechanisms/evm/test/unit/batch-settlement/deployments.test.ts` (13 tests) with
`cd x402-ts/packages/mechanisms/evm && npx vitest run test/unit/batch-settlement/deployments.test.ts`.

- **Unregistered chain:** canonical addresses, canonical `verifyingContract`, the channel id matches a hash
  computed independently with the canonical domain, and the ERC-3009 `to` is the canonical collector.
- **Registered chain:**
  - Registry
    - Lookup by CAIP-2 string and by chain id works, the stored addresses are checksummed, other chains are not
      affected, and unregistering works.
    - All four barrels share one registry.
  - Client and server signatures
    - The domain `verifyingContract` and the channel id use the registered address.
    - Client deposit: the ERC-3009 `to` is the registered collector, and the voucher domain is the registered
      settlement.
    - The server's local voucher verify accepts the voucher under the registered domain and rejects it under the
      canonical one.
    - The client recovery read targets the registered settlement.
  - Facilitator reads and transactions
    - Multicall reads target the registered settlement.
    - The `Deposited` and `Claimed` log filters pick the registered emitter and ignore the canonical one.
    - Full facilitator deposit verify and settle: the simulation, the pre-state reads, the `deposit` tx, and the
      collector argument all use the registered addresses, and no read goes to the canonical address.
    - The claim and settle txs go to the registered settlement. A custom `settleGasLimit` is honoured, and the
      default stays 120k.
- **Regression:** the whole `@x402/evm` unit suite passes: 66 files and 2277 tests, against a baseline of 65
  files and 2264 tests. The 16 pre-existing batch-settlement files (973 tests) passed before the patch.
  Temporarily reverting the deposit simulation target makes the registered-deposit test fail.

## Observed SDK behaviour worth knowing (not changed)

- The self-managed server verifies EOA vouchers locally while its mirrored onchain snapshot is younger than
  `onchainStateTtlMs`. The default is `clamp(withdrawDelay/3, 30s, 5min)`, which is 300 s for
  `withdrawDelay = 900`. On the fork, a voucher sent right after the payerAuthorizer called `initiateWithdraw`
  was **accepted (HTTP 200)**.
  - Funds stayed safe because the ChannelManager claimed before `withdrawDelay` elapsed.
  - Operators must run claims more often than `withdrawDelay - onchainStateTtlMs`.
