# Demo script

Every number below comes from a file in this repository:

- `bench/results/channel-testnet-lifecycle.json` (Aevum testnet receipts, [R]);
- `bench/RESULTS.md` ([R], [F] and [X] labels as in that file);
- `scripts/policy-demo-fork.result.json` (anvil fork).

Explorer links use `https://explorer-test.qday.info/tx/<hash>`.

**Setup before recording:**

```sh
pnpm --filter @aevum-channels/server start:fork
AEVUM_API_PORT=8402 pnpm --filter @aevum-channels/web dev
```

For the testnet segments, use the explorer tabs listed below. If anything goes wrong live, switch to the lab's replay mode at `http://localhost:5173/?mock=1`.

## 3-minute video

| Time | On screen | Say |
|---|---|---|
| 0:00–0:20 | Title, then the x402 `exact` flow diagram | "With standard x402, every paid API request is its own on-chain transfer. On Aevum, that is about 103k gas for the first payment to a payee and about 86k for each one after that." Source: Aevum receipts, medians 103,206 and 86,106 [R]. |
| 0:20–0:40 | `contracts/AEVUM_CHANGES.md` | "x402 already has a batching scheme upstream, written by Coinbase: cumulative-voucher channels. It couldn't run on Aevum. Aevum is a Shanghai EVM with no transient storage and no `mcopy`, and it has no Permit2. The SDK hard-codes canonical addresses. We made four small build changes and wrote a deployment-registry patch for the SDK. The money logic is unchanged." |
| 0:40–1:05 | Web lab: **Run agent**, 300 requests. Request log scrolls; on-chain tx list shows only the deposit. | "The agent signs one gasless ERC-3009 deposit. After that, every request carries a signed voucher, and the server verifies it locally. We made 300 paid requests and sent zero on-chain transactions while they ran." Testnet: 8.98 ms p50 and 10.93 ms p95 of server-side handling [R]. |
| 1:05–1:25 | Explorer: deposit, claim and settle tx pages | "Settlement is one claim covering all 300 requests, then one settle. Deposit 161,266, claim 79,806, settle 76,179: three transactions, 317,251 gas [R/X]. The receiver got 164,407 base units. This holds for one channel with the deposit covering the requests. Settlement is a later transaction; it doesn't happen in milliseconds." |
| 1:25–1:45 | Lab: **Attack → over-claim**. Decision log shows `ClaimExceedsCeiling`. | "What if the server cheats? It can't claim more than the agent signed. On testnet, a claim for 165,453 against a signed ceiling of 164,453 reverts with `ClaimExceedsCeiling`." That testnet check was an `eth_call` simulation and was not broadcast. On the fork, the lab also sends the transaction. |
| 1:45–2:05 | Explorer: `initiateWithdraw` 0xd4cf99…, then claim 0x16650a… | "The agent's key can start a timed withdrawal. Our watcher saw it on testnet and claimed what was owed about 15 seconds later. It also refuses any further vouchers on that channel." Gas: 55,134 and 62,706 [R]. |
| 2:05–2:35 | Lab: **Fork → rollback claim**. Tx tier shows `rolled_back`, then the re-claim. Show `scripts/policy-demo-fork.result.json` `summary`. | "Aevum takes about 75 to 96 minutes to reach verified finality. Before that, a claim could in principle roll back. We've never seen it happen on Aevum, so this part runs **on a fork**, with snapshot and revert. With the upstream server alone, the server still believes the claim went through. The payer withdraws the whole escrow, and the receiver loses the 10,950 it served. With our policy, the reconciler notices, lowers its record to what's on-chain, and claims again. The loss is zero." |
| 2:35–3:00 | `bench/RESULTS.md` §3 table and the repo map | "Break-even against `exact` is four requests [X]. At a thousand requests, the channel is still three transactions, against a thousand for `exact`. The trade-off is that the deposit stays locked in the channel. Everything here is upstream-compatible, the deployment is on testnet with verified bytecode, and the policy layer is open source. It's not audited yet." |

**Explorer tabs:**

- deposit: `0x0b6191cd2bdb761c273f6f1a24503af1172e0745298dbca8efb73f790195fa36`
- claim: `0x40873d070371c78b407e7eec708d45973caae777daaaa5bb46e7b6d7ca57cb9a`
- settle: `0x4f7ccd963122f15b57def6bbb5b758e85b1808f2330b2982303364afe8d3020e`
- `initiateWithdraw`: `0xd4cf999e1ef31b1718ff922492bdf31cd24f3fd2559aa0ed62577cd104ae766c`
- watcher claim: `0x16650aae116f053155b6412160a885056a5428584e0e8293197889101f926383`
- settlement contract: `0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1`

## 5-minute live presentation

1. **Problem (0:45).**
   - With `exact`, each request is one transaction: 103,210 gas for the first payment and 86,094 for each later one [F], with Aevum receipt parity [R].
   - Agents make many small calls.
   - On Aevum, the official batching scheme did not run.
2. **What is upstream and what is ours (0:45).**
   - The channel contract, the x402 protocol, delegated voucher signing and ERC-3009 deposits are all upstream (x402-foundation/x402, Apache-2.0).
   - Our work: 4 Shanghai build changes, the SDK registry patch, and an original finality-aware settlement policy.
   - Point to [UPSTREAM_DIFF.md](UPSTREAM_DIFF.md).
3. **Live demo on the fork (1:30).**
   - Run 300 requests in the lab and point out zero on-chain transactions during the requests.
   - Claim and settle.
   - Show the over-claim reverting.
   - Start a withdrawal and show the watcher's claim, then the 402 `invalid_batch_settlement_evm_withdrawal_pending`.
4. **Testnet evidence (0:45).** The deployment table and the three lifecycle receipts from the README, plus the watcher receipts.
5. **Finality and safety (0:45).**
   - Show the three tiers.
   - Explain the rolled-back-claim gap in the upstream server and the fork result: 10,950 lost without the policy, 0 lost with it.
   - Cover the invariant suite and the audit status: upstream is audited, our changes are not.
6. **Numbers and limits (0:30).**
   - Break-even is N ≥ 4 [X]. Request handling takes milliseconds; settlement is a later transaction.
   - The deposit locks capital.
   - The non-canonical addresses must be registered.
   - Next steps are in [ROADMAP.md](ROADMAP.md).
