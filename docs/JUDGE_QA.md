# Anticipated questions

**Is this just Coinbase's contract?**
Yes. The contract is upstream `x402BatchSettlement` from x402-foundation/x402 (Apache-2.0, `@author Coinbase`). Its monetary logic is unchanged, and we say so in every document. Upstream also designed the cumulative-voucher channels, the x402 protocol, the `batch-settlement` scheme, delegated voucher signing and ERC-3009 deposits.

Our work is three things:
- We made it run on Aevum: a Shanghai build plus the SDK registry.
- We added a settlement policy that handles Aevum's finality (journal, reconciler, withdrawal watcher, deposit pause and provisional-credit admission). Upstream does not have one.
- We supplied the evidence: invariants, fork tests, testnet receipts, benchmarks and bytecode verification.

See [UPSTREAM_DIFF.md](UPSTREAM_DIFF.md).

**What did you change in the contract, and why?**
Four things, all needed to compile and run on a Shanghai EVM:

- `evm_version` set to Shanghai;
- `ReentrancyGuardTransient` replaced with the storage-based `ReentrancyGuard`;
- OpenZeppelin pinned to v5.3.0, because v5.5.0 pulls `mcopy` into the contract through `EIP712 → MessageHashUtils → Strings → Bytes`;
- `ECDSA.recoverCalldata` replaced with `ECDSA.recover`. They accept the same signatures; only the gas differs.

The diff is 7 lines added and 6 removed across 3 files (`contracts/AEVUM_CHANGES.md`).

**Why not just use x402 `exact`?**
`exact` sends one on-chain transaction per request:

| | Gas | Source |
|---|---:|---|
| `exact`, first payment to a payee | 103,210 [F] | `bench/RESULTS.md` |
| `exact`, each later payment | 86,094 [F] | `bench/RESULTS.md` |
| Channel, whole lifecycle | 317,251 [X] | testnet receipts, 3 transactions |

The channel's lifecycle is three transactions under these conditions: one channel and one payer, a deposit that covers all requests, and one claim and one settle at the end. Under the same conditions it breaks even at N ≥ 4 [X]. `exact` is still the better choice for one-off payments, or when locking a deposit is unacceptable.

**Why not ERC-4337 or ERC-8004?**
They solve different problems:

- **ERC-4337** changes *who* signs and pays gas. It still produces at least one on-chain operation per payment. One public receipt from another Aevum project shows a single `handleOps` payment at 260,061 gas [R] (`bench/results/onchain-baselines.json`).
- **ERC-8004** is about agent identity and reputation, not payment batching.

Both could sit alongside channels: a smart-account payer, or identity-gated admission. This is on the roadmap, not built.

**What if the server over-claims?**
The contract refuses. A claim cannot exceed the cumulative ceiling the agent's `payerAuthorizer` signed. On testnet, a claim for 165,453 against a signed ceiling of 164,453 reverted with `ClaimExceedsCeiling`. That was an `eth_call` simulation, not broadcast.

The same check is covered by `test_fork_claimAboveCeilingReverts` and by the invariant suite. A dishonest server can still claim up to the highest ceiling the agent signed. The client bounds that ceiling to the previous total plus one request's maximum price (`docs/SECURITY.md` §4).

**What if the agent key is compromised?**
The attacker can do two things:

- Sign vouchers. Only the receiver side can submit them, and the funds go to the receiver. Exposure is limited to the channel's unclaimed escrow plus any top-ups.
- Start a withdrawal. That pays only the payer.

The response:
1. The server stops accepting the key.
2. The receiver claims what was legitimately charged and refunds the rest immediately.
3. The payer opens a new channel with a new key and never funds the old one again (`docs/SECURITY.md` §4).

**What about finality and rollbacks?**
Aevum is a Polygon CDK validium with three tiers: trusted (about 1 s), virtual (about 30 min) and verified (about 75–96 min).

Upstream's server raises its stored claimed total as soon as a claim transaction is accepted, and never lowers it. So if a claim is rolled back from the trusted tier, the server would not claim again, and the payer could withdraw that escrow.

Our settlement policy fixes this:
- It journals every transaction and follows it through the tiers.
- When a claim is rolled back, it lowers the server's record to the on-chain value and claims again.

The fork demo (`scripts/policy-demo-fork.result.json`) shows the difference. The server had served 10,950 base units when the claim was rolled back. Without the policy the receiver loses all 10,950; with it, 0. The default `withdrawDelay` of 7200 s is longer than the worst verification time observed. We have never seen Aevum roll back trusted state. This is a guard, not a response to an incident.

**Does it work with an unmodified x402 client?**
No, and we don't claim it does. It uses the x402 v2 `batch-settlement` wire format, and works with the upstream SDK plus our deployment-registry patch.

An unmodified client cannot work, because the contract address is part of the channel id, the voucher's EIP-712 domain and the ERC-3009 `to` field. On every chain we don't register, the patched SDK behaves exactly as upstream: it falls back to the canonical addresses. That is covered by 13 unit tests in `deployments.test.ts`.

**What is the audit status?**
- **Upstream contracts:** audited by Cantina three times (Feb, Mar and May 2026). The reports are in `contracts/audits/`, and they cover the upstream build.
- **Our work:** the 4 build changes, the SDK patch, the settlement policy and the finality tracker are **not audited**.

Mitigations we have in place:
- the upstream unit tests (`make test`);
- 8 fork tests against the real tUSD8;
- 5 invariants, each run 256 times at depth 50;
- `make check-shanghai`;
- runtime bytecode matching the local build, apart from immutables (`tools/verify-deployment.py`).

**Under what conditions do the gas numbers hold?**
The headline is 317,251 gas in 3 transactions, from Aevum testnet receipts. It assumes:
- one channel, one payer and one receiver;
- a deposit that covers every request (1 tUSD8 covers at least 1,000 requests at the maximum price of 0.001);
- exactly one claim and one settle at the end.

These things add transactions: top-ups, more frequent claims (to limit the receiver's risk), and refunds or withdrawals.

The figures are gas only. Gas price, and who pays it, are not modelled. Request latency (8.98 ms p50) is server-side voucher handling only. Settlement is a later on-chain transaction, and verified finality takes about 75–96 min. See `bench/RESULTS.md` §5.

**Why Aevum specifically?**
- It is the target chain of the challenge. Its test stablecoin, tUSD8, supports ERC-3009 (`receiveWithAuthorization`), which makes deposits gasless for the payer.
- The official x402 batching scheme could not run on Aevum at all before this work.
- Aevum's multi-stage finality is a real operational risk for off-chain credit, and that is what the policy layer addresses.
- The finality tracker works on other chains too: it falls back to block tags or confirmation depth.

**What about locked capital?**
This is the main trade-off. The deposit stays locked until the receiver claims it, the receiver refunds it, or the payer withdraws it. There is a 2 h delay in our configuration. `exact` locks nothing.

Ways to reduce the cost:
- size the deposit for expected usage (in the demo, 1 tUSD8 at 0.001 per request);
- top up instead of over-depositing;
- use the cooperative refund, which returns unused funds immediately.

The fork lifecycle refunded 872,881 of the 1,000,000 deposit (`scripts/lifecycle-fork.result.json`).

**What is the business model?**
None is built. The plausible paths are:
- a hosted facilitator or settlement service for API providers on Aevum, which would submit claims and settles, run the policy, and pay gas;
- integration into QDay's own facilitator.

The code is Apache-2.0. See [ROADMAP.md](ROADMAP.md).
