# Upstream diff

This repository vendors two parts of [x402-foundation/x402](https://github.com/x402-foundation/x402) at commit `b823aa5a723532c51abbad9396f85229a2f6398f`, both Apache-2.0:

- `contracts/evm`, vendored as `contracts/`;
- the TypeScript packages `core`, `mechanisms/evm`, `http/express` and `http/fetch`, vendored under `x402-ts/`.

The first commit that adds each directory contains the upstream files unmodified. Each Aevum change is a separate later commit.

| Commit | What |
|---|---|
| `ff7f066` | Vendor `contracts/evm` at b823aa5 (unmodified) |
| `0df2bde` | Aevum compatibility: build `x402BatchSettlement` for Shanghai (changes 1–4 below) |
| `b59485f` | Vendor x402 TypeScript packages at b823aa5 (unmodified) |
| `c7aa08e` | x402-ts build config: `@x402/extensions` from npm, optional paywall peer dropped |
| `1ec4bc1` | x402-ts: per-chain batch-settlement deployment registry and overridable `settle` gas limit |

## Inherited unmodified

- **The channel contract.** `x402BatchSettlement` covers the channel config and channel id, EIP-712 vouchers with cumulative ceilings, `claim`/`claimWithSignature`, `settle`, `refund`/`refundWithSignature`, `initiateWithdraw`/`finalizeWithdraw` and `multicall`. **Its monetary logic is unchanged.**
- **`ERC3009DepositCollector` and `DepositCollector`:** unchanged.
- **The x402 SDK:** the protocol, the 402/`PAYMENT-SIGNATURE`/`PAYMENT-RESPONSE` wire format, the `batch-settlement` client, server and facilitator schemes, the ChannelManager and the storage interfaces.
- **Upstream tests, scripts and the Cantina audit reports** (`contracts/audits/`). The audits cover the upstream build only.

## Contracts: 4 changes (`contracts/AEVUM_CHANGES.md`)

Aevum runs the Shanghai EVM, which has no EIP-1153 (`TSTORE`/`TLOAD`) and no EIP-5656 (`MCOPY`).

| # | File | Change | Why |
|---|---|---|---|
| 1 | `foundry.toml` | `evm_version = "cancun"` → `"shanghai"` | Cancun bytecode deploys, then reverts with `invalid opcode` at `TSTORE`/`MCOPY`. |
| 2 | `src/x402BatchSettlement.sol` | `ReentrancyGuardTransient` → `ReentrancyGuard` (storage slot) | Shanghai has no transient storage. Every `nonReentrant` modifier is kept. |
| 3 | `lib/openzeppelin-contracts` | `fcbae539…` (v5.5.0) → `e4f70216…` (v5.3.0) | In v5.5.0, `SignatureChecker` and `Bytes` contain inline-assembly `mcopy`, and `EIP712 → MessageHashUtils → Strings → Bytes` pulls it into the contract. Solc refuses to compile `mcopy` for Shanghai. v5.3.0 is the newest release with no `mcopy` in this import graph. |
| 4 | `src/x402BatchSettlement.sol` | `ECDSA.recoverCalldata` → `ECDSA.recover` (one call site, `_processVoucherClaim`) | `recoverCalldata` first appeared in OZ v5.5.0. Both functions take exactly 65-byte signatures and apply the same `(v,r,s)` recovery with the low-`s` check. Only the gas differs. |

The diff from `git diff ff7f066 HEAD -- contracts/foundry.toml contracts/src contracts/lib`, comment lines omitted:

```diff
-evm_version = "cancun"
+evm_version = "shanghai"

-Subproject commit fcbae5394ae8ad52d8e580a3477db99814b9d565
+Subproject commit e4f70216d759d8e6a64144a9e1f7bbeed78e7079

-import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
+import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
-contract x402BatchSettlement is EIP712, Multicall, ReentrancyGuardTransient {
+contract x402BatchSettlement is EIP712, Multicall, ReentrancyGuard {
-            address recovered = ECDSA.recoverCalldata(digest, vc.signature);
+            address recovered = ECDSA.recover(digest, vc.signature);
```

Line count: 3 files changed, 7 insertions, 6 deletions. Commit `0df2bde` also regenerated `snapshots/X402BatchSettlementGasTest.json` and added `AEVUM_CHANGES.md`.

### Consequences

- **The addresses are not canonical.** Shanghai init code differs from the Cancun build, so CREATE2 places the contracts at new addresses (`deployments/aevum-testnet.json`, salt `keccak256("aevum-channels/x402-batch-settlement/v1")`).
- **Gas is higher.** The storage guard and `recover(bytes memory)` cost more than the transient guard and calldata recovery. Measured costs are in `bench/RESULTS.md`.
- **Changes 2–4 are not audited.**
- **Bytecode check.** `make check-shanghai` fails if any compiled contract from `src/` contains `TLOAD`, `TSTORE`, `MCOPY`, `BLOBHASH` or `BLOBBASEFEE`.

### Excluded upstream tests

`make test` runs `forge test --no-match-path '{test/*fork*,test/Deploy.t.sol}'`. Two groups are excluded:

| Excluded | Why |
|---|---|
| `test/Deploy.t.sol` | These tests check that upstream's deploy script lands at the canonical addresses and init-code hashes of the Cancun build. A Shanghai build cannot match them. `AEVUM_CHANGES.md` records six affected tests; the file defines eight `test_*` functions, and the Makefile excludes the whole file. |
| `test/*.fork.t.sol` (upstream) | These run against other chains' RPCs (for example `$BASE_RPC_URL`) and canonical Permit2. Aevum has no Permit2. Our Aevum fork tests replace them (`make test-fork` → `test/aevum/AevumFork.t.sol`). |

`contracts/AEVUM_CHANGES.md` states that the other 214 upstream tests pass under `make test`. We did not re-run that count while writing this document, because Foundry's `forge` was not installed in the environment. Reproduce it with `make test`.

### Added contract tests (ours)

- **`test/aevum/AevumFork.t.sol`** runs 8 tests against the real tUSD8 on a fork of Aevum: metadata, full lifecycle (500 vouchers → 1 claim → settle → refund), claim above ceiling reverts, wrong-key voucher reverts, replayed old voucher is a no-op, timed withdrawal by the agent key, finalize before the delay reverts, and old voucher claimable after a same-config re-deposit. The last test documents upstream behaviour.
- **`test/aevum/BatchSettlementInvariants.t.sol`** has 5 invariants: claimed never exceeds balance, `totalClaimed` is monotone, receiver aggregates, solvency and conservation. Each runs 256 times × depth 50 (`foundry.toml`).

## SDK: registry patch (`x402-ts/AEVUM_SDK_PATCH.md`)

**Why:** the SDK hard-codes the canonical settlement and collector addresses in many places:

- the EIP-712 `verifyingContract` (channel id, vouchers, ClaimBatch, Refund);
- the ERC-3009 `to`;
- contract reads, log filters and transaction targets.

**What:**

1. **A per-chain deployment registry** (`registerBatchSettlementDeployment`, `unregisterBatchSettlementDeployment`, `getBatchSettlementAddresses`).
   - It falls back to the canonical addresses when a chain has nothing registered, so behaviour is unchanged on every other chain.
   - It lives on `globalThis` under `Symbol.for("@x402/evm/batch-settlement/deployments")`, so the ESM and CJS bundles share one registry.
   - Nothing is added to the wire format. Addresses are configured out of band, so a 402 response cannot redirect a client's ERC-3009 authorization.
   - The Permit2 path is untouched.
2. **An overridable `settle` gas limit:** the facilitator scheme option `{ settleGasLimit }`. The default stays 120,000. The largest value measured on Aevum was 76,179.
3. **A build-config fix (`c7aa08e`):**
   - `@x402/extensions` now comes from npm 2.33.0, because it is not vendored;
   - the optional `@x402/paywall` workspace peer was dropped.

**Files.** The table in `AEVUM_SDK_PATCH.md` lists each file and its change. Line counts, from `git diff --shortstat b59485f HEAD -- x402-ts/packages/mechanisms/evm/src`:

| Scope | Files | Insertions | Deletions |
|---|---:|---:|---:|
| `@x402/evm` source, total | 18 | 218 | 54 |
| of which the new `batch-settlement/deployments.ts` | 1 | 73 | 0 |
| new test `test/unit/batch-settlement/deployments.test.ts` | 1 | 417 | 0 |
| `http/express/package.json` (`c7aa08e`) | 1 | 1 | 7 |

The full unified diff is `x402-ts/aevum-sdk.patch`. Apply it from the repo root with `patch -p1`.

**Tests:**

- `deployments.test.ts` has 13 tests. We re-ran it for this document: 13 passed.
- `AEVUM_SDK_PATCH.md` reports a full `@x402/evm` unit-suite regression run of 66 files and 2,277 tests passing, against a baseline of 65 files and 2,264 tests. We did not re-run that suite here.

## Reproduce the diff

```sh
git clone --recurse-submodules https://github.com/Animesh-Parashar/aevum-channels && cd aevum-channels

# Contracts: vendor snapshot vs now
git diff ff7f066 HEAD -- contracts/foundry.toml contracts/src contracts/lib
git diff ff7f066 0df2bde --stat

# SDK: vendor snapshot vs now
git diff b59485f HEAD --stat -- x402-ts/
git diff b59485f HEAD -- x402-ts/packages

# Against upstream directly
git clone https://github.com/x402-foundation/x402 /tmp/x402 && git -C /tmp/x402 checkout b823aa5a723532c51abbad9396f85229a2f6398f
diff -ru /tmp/x402/contracts/evm/src contracts/src
```
