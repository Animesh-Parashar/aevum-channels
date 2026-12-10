# Aevum Channels

x402 payment channels for AI agents on QDay Aevum. Built for QDay Aevum Builder Challenge #1.

**Demo video (3 min, live on Aevum testnet):** https://youtu.be/53gZO-TQtjw
**Hosted preview:** https://animesh-parashar.github.io/aevum-channels/ (overview, how it works and measured evidence; the live lab needs the demo server)
**Run the whole demo:** `docker run --rm -p 8402:8402 -e DEMO_CONTROLS=1 ghcr.io/animesh-parashar/aevum-channels:latest`, then open http://127.0.0.1:8402 (a local fork of Aevum testnet, no keys needed; see [docs/DOCKER.md](docs/DOCKER.md))

An agent pays for hundreds of API requests and the chain sees three transactions: one deposit, one claim and one settle. This holds for one channel, one payer and one receiver, when the deposit covers all the requests and the server claims and settles once at the end. Each request is paid with an off-chain signed voucher. The server checks that voucher in milliseconds. Settlement is a later on-chain transaction.

## The problem

- **Standard x402 makes one transaction per request.** In the `exact` scheme, each paid request is its own `transferWithAuthorization` transaction. On an Aevum fork that costs 103,210 gas for the first payment to a payee and 86,094 gas for each later one [F]. Public Aevum receipts for the same call agree: medians of 103,206 and 86,106 [R] (`bench/RESULTS.md` §1).
- **Upstream x402 already has a batching scheme, but it could not run on Aevum.** The scheme is `batch-settlement`: cumulative vouchers on a payment-channel contract. It failed on Aevum for three reasons:
  - Aevum runs the **Shanghai** EVM. The upstream contract uses EIP-1153 transient storage, and its OpenZeppelin v5.5.0 dependency uses `mcopy`. Cancun bytecode deploys on Aevum, then reverts with `invalid opcode`.
  - Aevum has **no Permit2**.
  - The SDK **hard-codes canonical CREATE2 addresses**. A Shanghai rebuild has different init code, so it lands at a different address, and the address is bound into the channel id, the voucher EIP-712 domain and the ERC-3009 `to` field (`contracts/AEVUM_CHANGES.md`, `x402-ts/AEVUM_SDK_PATCH.md`).

## What we did

1. **Made the upstream contract build for Shanghai, with 4 small changes** that leave its monetary logic unchanged:
   - set the EVM version to Shanghai;
   - use a storage-based reentrancy guard;
   - pin OpenZeppelin to v5.3.0, which has no `mcopy` in this contract's import graph;
   - replace `recoverCalldata` with `recover`.
2. **Deployed it to Aevum testnet** with deterministic CREATE2. We checked the on-chain bytecode against a local build (`deployments/aevum-testnet.json`, `tools/verify-deployment.py`).
3. **Patched the x402 SDK with a per-chain deployment registry.** Client, server and facilitator use the Aevum addresses, and every other chain keeps the canonical ones (`x402-ts/AEVUM_SDK_PATCH.md`).
4. **Added a settlement policy for Aevum's finality** (`packages/settlement-policy`, `packages/finality`). A transaction on Aevum is trusted after about 1 s, virtual after about 30 min and verified after about 75–96 min. The policy:
   - journals every claim and settle transaction;
   - re-claims when a claim is rolled back;
   - claims immediately when a payer starts a withdrawal;
   - can pause new deposits and cap provisional credit.
5. **Added tests and evidence:** an invariant suite, fork tests against the real tUSD8, a demo server, an agent CLI, a web lab and benchmarks.

## Measured result

These numbers come from the Aevum testnet run in `bench/results/channel-testnet-lifecycle.json`, built with `apps/server` at commit `12c4b0c`. The run used one channel, a deposit of 1 tUSD8 and **300 paid requests** to `/api/quote`. **No on-chain transactions were sent during the requests.**

| Step | gasUsed | tx |
|---|---:|---|
| deposit (gasless for the payer, ERC-3009) | 161,266 [R] | [0x0b6191cd…](https://explorer-test.qday.info/tx/0x0b6191cd2bdb761c273f6f1a24503af1172e0745298dbca8efb73f790195fa36) |
| `claimWithSignature` (covers all 300) | 79,806 [R] | [0x40873d07…](https://explorer-test.qday.info/tx/0x40873d070371c78b407e7eec708d45973caae777daaaa5bb46e7b6d7ca57cb9a) |
| `settle` (pays the receiver 164,407 base units) | 76,179 [R] | [0x4f7ccd96…](https://explorer-test.qday.info/tx/0x4f7ccd963122f15b57def6bbb5b758e85b1808f2330b2982303364afe8d3020e) |
| **Total** | **317,251 [X]** | 3 txs |

- **Compared with `exact`:** 300 `exact` payments to one payee would be 300 transactions. The modelled break-even is **N ≥ 4** requests [X] (`bench/RESULTS.md` §3). At N = 100, the channel uses 0.04× the gas of `exact` [X].
- **Request handling:** the server takes 8.98 ms at p50 and 10.93 ms at p95 to verify a voucher and respond. This was measured server-side, with the agent on the same host, so it excludes network latency (n = 300).
- **What the timing does not include:** on-chain settlement. Settlement happens later. Aevum verifies a batch about 75–96 min after it is sequenced (`packages/finality/README.md`).
- **Over-claim refused.** On testnet, an `eth_call` of a claim for 165,453 base units reverted with `ClaimExceedsCeiling`, because the agent's signed ceiling was 164,453. This was simulated only, not broadcast.
- **Withdrawal watcher on testnet:**
  - [`initiateWithdraw`](https://explorer-test.qday.info/tx/0xd4cf999e1ef31b1718ff922492bdf31cd24f3fd2559aa0ed62577cd104ae766c) used 55,134 gas [R].
  - The watcher sent a [claim](https://explorer-test.qday.info/tx/0x16650aae116f053155b6412160a885056a5428584e0e8293197889101f926383) about 15 s later, which used 62,706 gas [R].

- **Timed withdrawal finished on testnet.** After the 2-hour `withdrawDelay`, the agent key's [`finalizeWithdraw`](https://explorer-test.qday.info/tx/0xc70117b06a8863d8e63c09ee74f39129e24c59d4e2bad85f12e7fbe33f053a6c) (63,836 gas [R]) paid the payer exactly 812,677 base units. That is the 835,593 requested minus the 22,916 the watcher had already claimed for the receiver.
- **Finality observed on testnet** (`bench/results/testnet-finality.json`). The claim was mined at 18:37:21 UTC. It was *virtual* (batch sequenced) by 19:06:52, within 29.5 min, and *verified* by 20:04:45, within 87.4 min. Both times are polling upper bounds.

**Labels:** [R] is an Aevum testnet receipt, [F] is a receipt from an anvil fork of Aevum, and [X] is arithmetic over [R] and [F] values. The full tables, the assumptions and other projects' public receipts are in [`bench/RESULTS.md`](bench/RESULTS.md).

## Live deployment (QDay Aevum testnet, chain 44005)

| Contract | Address | Deploy tx |
|---|---|---|
| `x402BatchSettlement` (Shanghai build) | [`0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1`](https://explorer-test.qday.info/address/0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1) | [0x43c16707…](https://explorer-test.qday.info/tx/0x43c167071cc6006b3e40c00a3bf6788f32cbb676cf0abaa43783abccba7d3192) |
| `ERC3009DepositCollector` | [`0xa2Cf7B5dc30D544416052F98515ca9Fd04d40be4`](https://explorer-test.qday.info/address/0xa2Cf7B5dc30D544416052F98515ca9Fd04d40be4) | [0x70becc59…](https://explorer-test.qday.info/tx/0x70becc59122dd7e5a361a743a47c7d0d1d4c8090b4c349304fb99ea09c8181ba) |
| token: tUSD8 (6 decimals) | `0x456569838f1d43009A91ebA4263147Afd7233483` | — |

- **Deployment:** from commit `c9070de` with the CREATE2 salt `keccak256("aevum-channels/x402-batch-settlement/v1")`.
- **Source verification:** Aevum's explorer does not offer source verification yet. Instead, we compared the runtime bytecode with a local `forge build` (`tools/verify-deployment.py`). Apart from constructor-set immutables, the bytecode is identical (`deployments/aevum-testnet.json`).

## Quick start

You need Node ≥ 22.18, pnpm 9 and Foundry (`anvil`; `forge` only for the contract targets).

```sh
git clone --recurse-submodules https://github.com/Animesh-Parashar/aevum-channels && cd aevum-channels
pnpm install
pnpm build                      # builds the vendored x402 packages and packages/*
```

**Fork demo (no keys, no real funds).** In fork mode the server starts `anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 440050` and uses anvil's dev keys. It funds the demo payer on the fork only. Chain id 440050 means nothing signed on the fork can be replayed on testnet.

```sh
# terminal 1: demo server on :8402 with demo controls
pnpm --filter @aevum-channels/server start:fork
# terminal 2: web lab (its proxy defaults to :8787, so point it at the server)
AEVUM_API_PORT=8402 pnpm --filter @aevum-channels/web dev     # open http://localhost:5173
# or a standalone agent process paying 20 requests
SERVER_URL=http://127.0.0.1:8402 N=20 pnpm --filter @aevum-channels/server agent
```

The web lab also has a replay mode that needs no server: open `http://localhost:5173/?mock=1`.

**Scripted fork runs** produce the `*.result.json` files in `scripts/`:

```sh
cd scripts && pnpm install --ignore-workspace
pnpm lifecycle:fork      # deposit, 200+ paid requests, claim, settle, refund, timed withdrawal
pnpm policy:fork         # rolled-back claim and withdrawal watcher, with and without the policy
```

**Testnet mode.** Copy `apps/server/.env.example` to `apps/server/.env` and set `MODE=testnet`, `SERVER_PRIVATE_KEY`, `FACILITATOR_PRIVATE_KEY` and `RECEIVER_ADDRESS`. For the built-in agent, also set the two `AGENT_*` keys. The server refuses anvil and hardhat dev keys on testnet. Then:

```sh
cd apps/server && node --env-file=.env src/main.ts
```

**Contracts:**

```sh
make test            # upstream unit tests + our invariant suite (Shanghai build; see docs/UPSTREAM_DIFF.md for exclusions)
make test-fork       # test/aevum/AevumFork.t.sol against a fork of Aevum testnet (real tUSD8)
make check-shanghai  # fails if any compiled contract contains TLOAD/TSTORE/MCOPY/BLOBHASH/BLOBBASEFEE
```

Results on a fresh clone of this repository: `make test` passes 213 tests (212 upstream + the invariant suite of
5 invariants, 256 runs) and skips the 8 Aevum fork tests, which `make test-fork` runs (8/8);
`make check-shanghai` reports 14 bytecode blobs Shanghai-safe.

**TypeScript tests:**

```sh
pnpm --filter <pkg> test
```

| Package | Test files | Tests |
|---|---:|---:|
| `@aevum-channels/finality` | 1 | 18 |
| `@aevum-channels/settlement-policy` | 5 | 25 |
| `@aevum-channels/server` (incl. fork integration tests; need `anvil`) | 4 | 26 |
| `@aevum-channels/web` | 5 | 21 |
| SDK registry patch (`x402-ts/packages/mechanisms/evm/test/unit/batch-settlement/deployments.test.ts`) | 1 | 13 |

## Repository map

| Path | What it is | Origin |
|---|---|---|
| `contracts/` | `x402BatchSettlement` and deposit collectors, upstream tests and audits | upstream, with 4 Aevum changes |
| `contracts/test/aevum/` | Aevum fork tests (8) and invariant suite (5 invariants) | ours |
| `x402-ts/` | Vendored x402 TypeScript SDK (`core`, `evm`, `express`, `fetch`) with the registry patch | upstream, with our patch |
| `packages/finality/` | Settlement-tier tracker: trusted, virtual and verified, via zkEVM RPCs | ours |
| `packages/settlement-policy/` | Transaction journal, reconciler, withdrawal watcher, deposit pause, provisional-credit admission | ours |
| `apps/server/` | Demo server: x402 resource server, in-process facilitator, policy, lab API, agent CLI ([API](apps/API.md)) | ours |
| `apps/web/` | Web payment lab | ours |
| `bench/` | Benchmark harness and results | ours |
| `scripts/` | Fork lifecycle and policy demos | ours |
| `tools/` | `check-shanghai.mjs` (adapted from aevum-starter-kit, MIT), `verify-deployment.py` | adapted / ours |
| `deployments/` | Testnet deployment record | ours |
| `docs/` | Architecture, security, upstream diff, demo script, judge Q&A, roadmap | ours |

## What is upstream and what is ours

The cumulative-voucher channel, the x402 protocol, the `batch-settlement` scheme, delegated voucher signing (`payerAuthorizer`) and ERC-3009 deposits are all upstream work, not ours. They come from [x402-foundation/x402](https://github.com/x402-foundation/x402) (Apache-2.0; the contracts are marked `@author Coinbase`).

| | Upstream (inherited) | Aevum compatibility (ours) | Original (ours) |
|---|---|---|---|
| Contracts | Channel logic, vouchers, claim/settle/refund/withdraw, ERC-3009 collector | Shanghai build, storage guard, OZ v5.3.0 pin, `recover` | Invariant suite, Aevum fork tests, CREATE2 deploy, bytecode verification |
| SDK | Client, server, facilitator, wire format | Per-chain deployment registry, `settleGasLimit` option | — |
| Off-chain | Self-managed server, ChannelManager | — | Finality tracker, settlement policy, demo server, agent, lab, benchmarks |

Details: [docs/UPSTREAM_DIFF.md](docs/UPSTREAM_DIFF.md).

**Interoperability:** this uses the x402 v2 `batch-settlement` wire format. It works with the upstream x402 SDK plus our deployment-registry patch. An unmodified client cannot work with it, because the contract address is bound into the channel id, the voucher domain and the ERC-3009 `to` field.

## Limitations

- **Not audited.**
  - The upstream Cantina audits in `contracts/audits/` cover the upstream build, not this one.
  - Our 4 contract changes, the SDK patch and the policy layer are unaudited (`docs/SECURITY.md`).
- **Testnet only.** The demo keys are testnet keys. The server stores state in local files, not a production database.
- **Capital is locked.** A channel locks its deposit until it is claimed, refunded or withdrawn. `exact` locks nothing.
- **Some settings must be configured.**
  - The settlement addresses are not the canonical upstream ones, so every client, server and facilitator must register them.
  - Upstream deployment tests that assert canonical Cancun init-code hashes are excluded.
- **Vouchers never expire.** A timed withdrawal is not revocation. Both are inherited, documented upstream behaviour, and we handle them off-chain (`docs/SECURITY.md` §4).
- **One RPC endpoint.** There is a single public HTTPS RPC with no failover. `eth_getLogs` is capped at 1,000 blocks per call.
- **Rollback defence is untested on Aevum.** We have no evidence that Aevum has ever rolled back trusted state. The rollback demo runs on a fork with `evm_snapshot`/`evm_revert` and is labelled as such.

## License

Copyright 2026 Animesh Parashar. Licensed under the [Apache License 2.0](LICENSE).

Vendored x402 code is Apache-2.0, copyright 2026 x402 Foundation. For all third-party attributions, see [NOTICE](NOTICE).
