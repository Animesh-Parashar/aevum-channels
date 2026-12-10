# Aevum Channels: DoraHacks submission

**Track:** QDay Aevum Builder Challenge #1

## Summary

With standard x402, every paid API request is its own on-chain transaction. On Aevum that costs about 103k gas for the first payment to a payee and about 86k for each one after that [F, with receipt parity R].

x402 already has a batching scheme upstream: `batch-settlement`, cumulative-voucher payment channels by x402-foundation/Coinbase, Apache-2.0. It could not run on Aevum for three reasons:

- Aevum is a Shanghai EVM. The contract uses transient storage, and its OpenZeppelin dependency uses `mcopy`.
- Aevum has no Permit2.
- The SDK hard-codes canonical CREATE2 addresses into the channel id, the voucher domain and the ERC-3009 `to` field.

**What we built:**

- **Aevum build of the upstream contract**, with 4 changes and its monetary logic unchanged:
  - the Shanghai EVM target;
  - a storage-based reentrancy guard;
  - OpenZeppelin v5.3.0;
  - `recover` in place of `recoverCalldata`.

  We deployed it to Aevum testnet with CREATE2 and checked the deployed bytecode against a local build.
- **SDK deployment-registry patch.** The x402 SDK uses the Aevum addresses, and every other chain keeps the canonical ones. It adds 218 lines and removes 54 across 18 `@x402/evm` source files, with 13 unit tests.
- **Finality-aware settlement policy.** This part is original. Aevum's verified finality takes about 75–96 min. The policy:
  - journals every transaction and tracks it through the trusted, virtual and verified tiers;
  - re-claims when a claim is rolled back, which closes a gap in the upstream server;
  - claims immediately when a payer starts a withdrawal;
  - pauses deposits near a withdrawal deadline;
  - caps provisional credit.
- **Web app:** a landing page (overview, how it works, measured evidence) and a live lab that runs the whole lifecycle against the testnet deployment.
- **Evidence:**
  - an invariant suite (5 invariants);
  - 8 fork tests against the real tUSD8;
  - a demo server, an agent CLI and a web payment lab;
  - a benchmark harness with labelled results;
  - a bytecode verification tool.

**Result on Aevum testnet:**

- **Requests:** 300 paid requests, with no on-chain transactions while they ran.
- **Settlement:** three transactions in total, 317,251 gas [X]:

  | Tx | Gas |
  |---|---:|
  | deposit | 161,266 [R] |
  | claim | 79,806 [R] |
  | settle | 76,179 [R] |

  The receiver got 164,407 base units. This holds for one channel, a deposit that covers the requests, and one claim and one settle at the end.
- **Speed:** server-side voucher handling takes 8.98 ms at p50. Settlement is a later on-chain transaction.
- **Over-claim:** a claim above the agent's signed ceiling reverted with `ClaimExceedsCeiling`. This was simulated on testnet, not broadcast.
- **Withdrawal watcher:** it claimed about 15 s after `initiateWithdraw`.
- **Rollback (fork only):** a claim rolled back on a fork cost the receiver 10,950 base units with the upstream server alone, and 0 with our policy. We have never seen Aevum roll back trusted state.

**How this differs from other voucher entries:** some entries in this challenge define their own x402 schemes. For example, Aevum Clearing House nets payments multilaterally with its own `ach-deferred` scheme and contract. Aevum Channels instead brings x402's *published* `batch-settlement` scheme and its upstream contract (audited for the upstream build) to Aevum. It also adds the part that is specific to Aevum: settlement that follows trusted, virtual and verified finality and repairs a rolled-back claim.

**Interop:** this uses the x402 v2 `batch-settlement` wire format. It works with the upstream x402 SDK plus our deployment-registry patch. An unmodified client cannot work, because the contract address is bound into the channel id, the voucher domain and the ERC-3009 `to` field.

**Found while recording the demo, and fixed:**

- After a server restart, a failed RPC read made the policy mark a confirmed claim as rolled back. Rollback is now decided by the canonical block hash at the claim's height, and RPC errors are retried.
- A manual claim could race the scheduled claim from the same key and fail with "nonce too low". Sends from one key now go through a queue.

Both fixes come with regression tests. The fork rollback demo gives the same result as before.

**Limits:**

- **Audits:** our changes, the SDK patch and the policy are not audited. The Cantina audits cover only the upstream build.
- **Locked deposit:** the deposit stays locked for the life of the channel.
- **Testnet only:** state is kept in local files.

## Evidence

- Repository: README, [docs/UPSTREAM_DIFF.md](docs/UPSTREAM_DIFF.md), [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), [docs/SECURITY.md](docs/SECURITY.md)
- Settlement contract: [0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1](https://explorer-test.qday.info/address/0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1) ([deploy tx](https://explorer-test.qday.info/tx/0x43c167071cc6006b3e40c00a3bf6788f32cbb676cf0abaa43783abccba7d3192))
- Collector: [0xa2Cf7B5dc30D544416052F98515ca9Fd04d40be4](https://explorer-test.qday.info/address/0xa2Cf7B5dc30D544416052F98515ca9Fd04d40be4) ([deploy tx](https://explorer-test.qday.info/tx/0x70becc59122dd7e5a361a743a47c7d0d1d4c8090b4c349304fb99ea09c8181ba))
- Deposit: [0x0b6191cd…](https://explorer-test.qday.info/tx/0x0b6191cd2bdb761c273f6f1a24503af1172e0745298dbca8efb73f790195fa36)
- Claim for all 300 requests: [0x40873d07…](https://explorer-test.qday.info/tx/0x40873d070371c78b407e7eec708d45973caae777daaaa5bb46e7b6d7ca57cb9a)
- Settle: [0x4f7ccd96…](https://explorer-test.qday.info/tx/0x4f7ccd963122f15b57def6bbb5b758e85b1808f2330b2982303364afe8d3020e)
- `initiateWithdraw`: [0xd4cf999e…](https://explorer-test.qday.info/tx/0xd4cf999e1ef31b1718ff922492bdf31cd24f3fd2559aa0ed62577cd104ae766c), and the claim the watcher triggered: [0x16650aae…](https://explorer-test.qday.info/tx/0x16650aae116f053155b6412160a885056a5428584e0e8293197889101f926383)
- Timed withdrawal finalized after the 2 h delay: [0xc70117b0…](https://explorer-test.qday.info/tx/0xc70117b06a8863d8e63c09ee74f39129e24c59d4e2bad85f12e7fbe33f053a6c). The payer received only the unclaimed remainder: 812,677 = 835,593 requested − 22,916 claimed by the watcher.
- Observed finality of the claim (`bench/results/testnet-finality.json`): virtual within 29.5 min, verified within 87.4 min.
- Demo video: https://youtu.be/53gZO-TQtjw (3 min, narrated, subtitles; a live testnet run: claim [0xf69f9feb…](https://explorer-test.qday.info/tx/0xf69f9feb9a78d77c55e7cf504afcbafd51c75c7357c1daf321e0e1b4cef8971c), settle [0xf6bd2043…](https://explorer-test.qday.info/tx/0xf6bd20432784290942fe6bbf6b2189e0ad848640212d7d9eb7b68a1d5054fa7a))
- Hosted preview: https://animesh-parashar.github.io/aevum-channels/
- Docker image: `docker run --rm -p 8402:8402 -e DEMO_CONTROLS=1 ghcr.io/animesh-parashar/aevum-channels:latest`, then http://127.0.0.1:8402
- Public repository: https://github.com/Animesh-Parashar/aevum-channels (reproducible demo: `docs/DOCKER.md`)
- Benchmarks: [bench/RESULTS.md](bench/RESULTS.md) and `bench/results/*.json`
- Fork demos: `scripts/lifecycle-fork.result.json`, `scripts/policy-demo-fork.result.json`
- Deployment record: `deployments/aevum-testnet.json`

Labels: [R] Aevum testnet receipt · [F] anvil fork of Aevum · [X] arithmetic over [R] and [F] values.
