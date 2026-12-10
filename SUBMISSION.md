# Aevum Channels

**Pay per request. Settle in batches.** x402 payment channels for AI agents on QDay Aevum: an agent deposits tUSD8 once, pays every API request with an off-chain signed voucher, and the provider settles hundreds of requests in a single claim, with a settlement policy built for Aevum's finality.

https://youtu.be/53gZO-TQtjw

- **Hosted preview:** https://animesh-parashar.github.io/aevum-channels/
- **Source code:** https://github.com/Animesh-Parashar/aevum-channels
- **Run the full demo:** `docker run --rm -p 8402:8402 -e DEMO_CONTROLS=1 ghcr.io/animesh-parashar/aevum-channels:latest`, then open http://127.0.0.1:8402

## The problem

QDay is built for AI agents that pay per request, and x402 is the standard way to do that over HTTP: the API answers `402 Payment Required`, the agent signs a payment and repeats the call. With x402's default `exact` scheme, **every paid request is its own on-chain token transfer**. On Aevum that is about 103k gas for the first payment to a provider and about 86k for each one after. An agent that calls an API a thousand times sends a thousand transactions.

x402 already has an answer upstream: the `batch-settlement` scheme, payment channels with cumulative vouchers, written by the x402 Foundation and Coinbase and audited by Cantina. But it **could not run on Aevum**:

- Aevum is a Shanghai EVM. The contract uses transient storage, and its OpenZeppelin dependency uses `mcopy`; neither exists on Aevum.
- Aevum has no Permit2.
- The SDK hard-codes the canonical contract addresses into the channel id, the voucher signature domain and the deposit authorization, so a deployment at any other address is rejected.

Aevum also brings a problem of its own. A transaction is *trusted* within about a second, but only *virtual* after about 30 minutes (batch posted to L1) and *verified* after 75 to 96 minutes (ZK proof checked on L1). A provider that treats a trusted claim as final, and serves more requests on that basis, can lose money if the trusted state is rolled back.

## How it works

1. **Deposit once.** The agent locks tUSD8 in the channel contract with one gasless ERC-3009 deposit.
2. **Pay with vouchers.** Each request is answered with HTTP 402. The agent retries with an EIP-712 voucher that says "you may claim up to X in total". The server checks the signature locally and serves the request. No transaction is sent.
3. **Claim in one transaction.** The provider submits only the latest voucher. One `claimWithSignature` covers every request since the last claim, and the contract refuses anything above the signed ceiling.
4. **Settle.** `settle` pays the claimed amount to the receiver. Unused escrow goes back to the agent through a cooperative refund or a timed withdrawal.
5. **Follow Aevum's finality.** Our settlement policy journals every claim and settle, tracks each one through the trusted, virtual and verified tiers, and repairs the record if a claim disappears.

For one channel whose deposit covers the requests, the chain sees **three transactions for any number of requests**: deposit, claim and settle.

## Key features

**For API providers (the server)**

- Accept x402 payments on Aevum with the standard `batch-settlement` scheme, through the upstream x402 Express middleware.
- Automatic claim and settle on a schedule, or on demand.
- **Finality-aware settlement policy** (our original work):
  - tracks every transaction through trusted, virtual and verified, using Aevum's `zkevm_*` RPCs;
  - detects a rolled-back claim from the canonical block hash, lowers the channel record to the on-chain value and claims again;
  - **withdrawal watcher**: when an agent starts a timed withdrawal, the server claims everything it is owed at once, so the provider is paid before the funds can leave;
  - **deadline guard**: pauses new deposits when a withdrawal could finalize before the server's claim is safe;
  - **provisional credit cap**: limits how much can be served against deposits that are not yet final;
  - a decision log that explains every action.

**For agents (the payer)**

- Pay any number of requests with one deposit, with no per-request gas.
- A delegated signing key can pay, and can also start and finish a withdrawal, so the agent never depends on the provider to get unused funds back.
- Recovery: an agent that loses its local state rebuilds its running total from the server and keeps paying.

**For everyone**

- **Web app:**
  - **Overview:** a replay of the real testnet run.
  - **How it works:** an animated diagram of the four steps.
  - **Evidence:** measured gas and the real testnet receipts.
  - **Live lab:** drives the whole lifecycle against the deployed contracts, step by step.
- **Agent CLI** for scripted runs.
- **One-command Docker demo** on a local fork of Aevum testnet, with no keys needed.

## Measured on Aevum testnet

| | |
|---|---|
| Paid requests in one run | **300**, with **0** on-chain transactions while they were served |
| Settlement | **3 transactions, 317,251 gas**: deposit 161,266, claim 79,806, settle 76,179 |
| Same 300 requests with x402 `exact` | about 25.8M gas (300 transfers) |
| Break-even against `exact` | **4 requests** |
| At 1,000 requests | about **271× less gas** (extrapolated from measured per-transaction gas) |
| Server-side voucher handling | 8.98 ms p50, 10.93 ms p95 (request handling, not settlement) |
| Claim finality observed | virtual within 29.5 min, verified within 87.4 min |
| Over-claim attempt | reverted with `ClaimExceedsCeiling` |
| Withdrawal watcher | claimed about 15 s after the agent's `initiateWithdraw` |
| Timed withdrawal after 2 h | the agent received exactly the unclaimed remainder |

On a local fork we also replayed a rolled-back claim. The upstream server alone lost the 10,950 base units it had served; with our policy the loss was zero.

## What is upstream and what is ours

- **Upstream (x402 Foundation / Coinbase, Apache-2.0):** the `x402BatchSettlement` and deposit-collector contracts, the x402 protocol and the TypeScript SDK. Upstream build audited by Cantina.
- **Aevum port (ours):** four build changes to the contract, with its money logic unchanged: Shanghai EVM target, a storage-based reentrancy guard, OpenZeppelin v5.3.0, and `ECDSA.recover`. Plus a deployment-registry patch so the SDK uses the Aevum addresses while every other chain keeps the canonical ones (18 files, 13 unit tests).
- **New (ours):** the finality-aware settlement policy, the finality tracker, the demo server, the agent CLI, the web app, the benchmark harness and the bytecode verification tool.

Because it uses x402's *published* scheme rather than a new one, an x402 server or agent on Aevum gets channels from the same SDK it already uses (with the registry patch); no custom protocol is involved.

## Tech stack

- **Chain:** QDay Aevum testnet (chain 44005, Shanghai EVM), tUSD8 (EIP-3009), Aevum `zkevm_*` finality RPCs
- **Contracts:** Solidity 0.8.28, Foundry 1.10.1 (forge, anvil, cast), OpenZeppelin 5.3.0, CREATE2 deployment
- **Payments:** x402 v2 `batch-settlement` (`@x402/core`, `@x402/evm`, `@x402/express`, `@x402/fetch` 2.33.0), EIP-712 vouchers
- **Server and policy:** TypeScript, Node.js 24, Express, viem
- **Web:** React 19, Vite
- **Testing:** Foundry unit, fork and invariant tests; vitest
- **Delivery:** Docker, GitHub Actions, GitHub Pages, GitHub Container Registry

## Hackathon requirements

| Requirement | Where |
|---|---|
| Smart contract on Aevum testnet | Settlement [0x0eC31eb3…24cf1](https://explorer-test.qday.info/address/0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1), collector [0xa2Cf7B5d…40be4](https://explorer-test.qday.info/address/0xa2Cf7B5dc30D544416052F98515ca9Fd04d40be4) |
| Uses tUSD8 | Every deposit, claim and settle moves tUSD8 |
| End-to-end flow | Deposit [0x0b6191cd…](https://explorer-test.qday.info/tx/0x0b6191cd2bdb761c273f6f1a24503af1172e0745298dbca8efb73f790195fa36) → 300 vouchers → claim [0x40873d07…](https://explorer-test.qday.info/tx/0x40873d070371c78b407e7eec708d45973caae777daaaa5bb46e7b6d7ca57cb9a) → settle [0x4f7ccd96…](https://explorer-test.qday.info/tx/0x4f7ccd963122f15b57def6bbb5b758e85b1808f2330b2982303364afe8d3020e) |
| Interface | Web app and live lab, agent CLI |
| Verified source | Explorer source verification is not available on Aevum yet; the deployed bytecode matches a local build of the published source, except constructor-set immutables (`tools/verify-deployment.py`) |
| Open-source code | https://github.com/Animesh-Parashar/aevum-channels (Apache-2.0) |
| Live deployment | https://animesh-parashar.github.io/aevum-channels/ and the Docker image above |
| Demo | https://youtu.be/53gZO-TQtjw (live run on testnet: claim [0xf69f9feb…](https://explorer-test.qday.info/tx/0xf69f9feb9a78d77c55e7cf504afcbafd51c75c7357c1daf321e0e1b4cef8971c), settle [0xf6bd2043…](https://explorer-test.qday.info/tx/0xf6bd20432784290942fe6bbf6b2189e0ad848640212d7d9eb7b68a1d5054fa7a)) |
| Documentation | README, `docs/ARCHITECTURE.md`, `docs/SECURITY.md`, `docs/UPSTREAM_DIFF.md`, `bench/RESULTS.md` |

## Limits

- Our contract changes, the SDK patch and the policy are not audited; the Cantina audits cover the upstream build only.
- The deposit stays locked while the channel is open.
- Testnet only. Server state is kept in local files.
