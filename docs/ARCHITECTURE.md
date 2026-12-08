# Architecture

Aevum Channels runs the upstream x402 `batch-settlement` scheme on QDay Aevum. That scheme is a cumulative-voucher payment channel. To run it here we:

- rebuilt the contract for Shanghai;
- added a deployment registry to the x402 SDK;
- added a settlement policy that handles Aevum's three-stage finality.

For what is upstream and what is ours, see [UPSTREAM_DIFF.md](UPSTREAM_DIFF.md). For the threat model, see [SECURITY.md](SECURITY.md).

## Components

```mermaid
flowchart LR
  subgraph Agent["Agent process (payer side)"]
    A1["@x402/fetch + batch-settlement client<br/>(x402-ts, registry-patched)"]
    AK["payer key: funds deposits (ERC-3009)<br/>payerAuthorizer key: signs vouchers"]
  end

  subgraph Server["apps/server (receiver side, one process)"]
    RS["x402 resource server<br/>@x402/express + batch-settlement server scheme"]
    ADM["admission hook<br/>deposit pause · provisional credit cap"]
    CM["upstream ChannelManager<br/>+ FileChannelStorage"]
    FAC["in-process facilitator<br/>(legacy txs, pays gas)"]
    subgraph Policy["packages/settlement-policy"]
      J["tx journal (JSONL)"]
      R["reconciler"]
      W["withdraw watcher"]
      DL["decision log"]
    end
    FT["packages/finality<br/>tier tracker"]
    LAB["lab API: /api/config, /api/status,<br/>/api/events (SSE), /api/demo/*"]
  end

  WEB["apps/web<br/>payment lab"]
  subgraph Chain["QDay Aevum (chain 44005, Shanghai)"]
    C["x402BatchSettlement<br/>0x0eC3…4cf1"]
    COL["ERC3009DepositCollector<br/>0xa2Cf…0be4"]
    T["tUSD8<br/>0x4565…3483"]
  end

  A1 -- "HTTP + PAYMENT-SIGNATURE (voucher)" --> RS
  RS --> ADM
  RS --> CM
  CM -- "claim / settle / refund" --> FAC
  RS -- "deposit verify + submit" --> FAC
  FAC -- "deposit()" --> COL
  COL -- "receiveWithAuthorization" --> T
  COL --> C
  FAC -- "claimWithSignature / settle" --> C
  FAC -- "every tx hash" --> J
  J --> R
  R -- "tier polls" --> FT
  FT -- "zkevm_* RPCs, receipts" --> Chain
  R -- "lower row + re-claim on rollback" --> CM
  W -- "eth_getLogs WithdrawInitiated (≤1000 blocks/page)" --> C
  W -- "mark withdraw-pending, claim now" --> CM
  R --> DL
  W --> DL
  LAB --> DL
  WEB -- "/api via Vite proxy" --> LAB
```

## Payment flow

```mermaid
sequenceDiagram
  autonumber
  participant Ag as Agent (x402 client)
  participant S as Resource server
  participant F as Facilitator (in-process)
  participant P as Settlement policy
  participant C as x402BatchSettlement
  participant T as tUSD8

  Ag->>S: GET /api/quote
  S-->>Ag: 402 Payment Required (scheme batch-settlement, max price 1000)
  Note over Ag: payer signs ERC-3009 ReceiveWithAuthorization<br/>to = registered ERC3009DepositCollector<br/>payerAuthorizer signs the first voucher
  Ag->>S: retry with deposit authorization + voucher
  S->>F: verify + settle deposit
  F->>C: deposit via ERC3009DepositCollector (pulls tUSD8)
  F-->>P: journal deposit tx (SENT)
  S-->>Ag: 200 + PAYMENT-RESPONSE (charged amount)
  loop each later request (no on-chain tx)
    Ag->>S: request + voucher (cumulative ceiling = previous total + max price)
    S->>S: verify EIP-712 voucher locally (ms)
    S-->>Ag: 200 + PAYMENT-RESPONSE
  end
  Note over S: ChannelManager timer (claimIntervalSecs, default 60 s)
  S->>F: ClaimBatch signed by receiverAuthorizer
  F->>C: claimWithSignature(latest voucher)
  F-->>P: journal claim (SENT)
  P->>P: reconciler: SENT → TRUSTED → VIRTUAL → VERIFIED
  alt claim receipt vanished or block hash changed
    P->>S: ROLLED_BACK → lower stored totalClaimed to on-chain value
    P->>F: re-claim
  end
  F->>C: settle(receiver, token) (permissionless)
  C->>T: transfer claimed funds to receiver
  opt payer starts a timed withdrawal
    Ag->>C: initiateWithdraw (payerAuthorizer or payer)
    P->>P: watcher sees WithdrawInitiated
    P->>F: claim immediately; later vouchers get 402 withdrawal_pending
  end
```

## Responsibilities

| Component | Responsibility | Source |
|---|---|---|
| `x402BatchSettlement` | Holds escrow per channel. Enforces `totalClaimed ≤ balance`, monotone claims and the signed voucher ceiling. Pays out only to the receiver (`settle`) or the payer (refund, `finalizeWithdraw`). | upstream, Shanghai build |
| `ERC3009DepositCollector` | Pulls tUSD8 with `receiveWithAuthorization`, so a deposit costs the payer no gas. The nonce is `keccak256(channelId, salt)`. | upstream |
| x402 client (`@x402/fetch`) | Handles the 402, deposits, signs cumulative vouchers and recovers after a corrective 402. | upstream + registry patch |
| Resource server and ChannelManager | Verifies vouchers locally while its on-chain snapshot is fresh, stores channel rows and schedules claim, settle and refund. | upstream |
| Facilitator | Verifies and submits deposit, claim, settle and refund transactions. It holds no voucher state. | upstream scheme, ours wired in-process |
| Deployment registry | Maps a chain id to the settlement and collector addresses for the EIP-712 domain, channel id, ERC-3009 `to`, reads, log filters and transaction targets. | our patch |
| `packages/finality` | Classifies a tx or block as `pending`, `trusted`, `virtual`, `verified`, `reorged`, `dropped` or `unknown` using `zkevm_*` RPCs. Falls back to block tags or confirmation depth. Fails closed. | ours |
| Tx journal | Records every deposit, claim and settle transaction. States: SENT → TRUSTED → VIRTUAL → VERIFIED. Side exits: DROPPED, ROLLED_BACK, FAILED. | ours |
| Reconciler | Polls the journal's transactions through the finality tracker. On ROLLED_BACK or DROPPED, lowers the server's stored `totalClaimed` to the on-chain value and claims again. | ours |
| Withdraw watcher | Pages `WithdrawInitiated` logs in windows of at most 1,000 blocks and persists its cursor. Marks the row withdraw-pending, claims at once, and pauses deposits if a claim has not reached TRUSTED by `finalizeAfter − 30 min`. | ours |
| Admission hook | Refuses new deposits while they are paused (`aevum_deposits_paused`). Can cap credit served against deposits that have not reached VIRTUAL yet (`aevum_provisional_credit_exhausted`). | ours |
| Decision log and lab API | Records every policy decision with a timestamp and tx hash. Exposed via `/api/status` and the SSE `/api/events` stream ([API.md](../apps/API.md)). | ours |

## Trust assumptions

- **Payer → receiver.** The receiver can claim up to the highest ceiling the agent signed, and no more than the channel balance. The client keeps that ceiling close to the amount actually charged: previous total plus one request's maximum price.
- **Receiver → payer.** The server serves requests on the strength of off-chain vouchers. The payer can start a timed withdrawal. The receiver must claim before `withdrawDelay` (default 7200 s here) elapses, and the watcher does this automatically.
- **Facilitator.** It can submit transactions but cannot redirect funds: every payout goes to the receiver or the payer.
- **Contract addresses come from local config, never from a 402 response**, so a server cannot redirect a client's ERC-3009 authorization (`x402-ts/AEVUM_SDK_PATCH.md`, `apps/server/src/agent-cli.ts`).
- **Aevum sequencer.** Before verification (about 75–96 min), trusted state could in principle be rolled back. The policy layer guards against this; we have not observed such a rollback ([SECURITY.md](SECURITY.md) §5).
- **Key separation.** The server key (`receiverAuthorizer`) never signs vouchers, and the server refuses to start if the agent key equals the server key (`apps/server/src/config.ts`).

## Configuration (`apps/server/.env.example`)

Node does not read `.env` by itself. Start the server with `node --env-file=.env src/main.ts`.

| Variable | Default | Meaning |
|---|---|---|
| `MODE` | `fork` | `fork`: local anvil fork of Aevum, chain 440050, with dev keys, automatic deploy and funding. `testnet`: chain 44005, with real keys required. |
| `RPC_URL` | fork `http://127.0.0.1:8555`; testnet `https://rpc-test.qday.info` | JSON-RPC endpoint |
| `ANVIL_AUTOSTART` | `1` | Fork: start anvil if nothing answers at `RPC_URL` |
| `ANVIL_BLOCK_TIME` | automine | Fork block time |
| `FORK_UPSTREAM_RPC` | `https://rpc-test.qday.info` | Chain to fork from |
| `SETTLEMENT_ADDRESS` | `0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1` | CREATE2 address of `x402BatchSettlement` |
| `COLLECTOR_ADDRESS` | `0xa2Cf7B5dc30D544416052F98515ca9Fd04d40be4` | CREATE2 address of `ERC3009DepositCollector` |
| `TOKEN_ADDRESS` | `0x456569838f1d43009A91ebA4263147Afd7233483` | tUSD8 |
| `SERVER_PRIVATE_KEY` | (testnet: required) | `receiverAuthorizer`: signs ClaimBatch and Refund only |
| `FACILITATOR_PRIVATE_KEY` | (testnet: required) | Pays gas in QDAY |
| `RECEIVER_ADDRESS` | (testnet: required) | Payout address |
| `AGENT_PAYER_PRIVATE_KEY` | — | Built-in demo agent: funds the channel (needs tUSD8) |
| `AGENT_AUTHORIZER_PRIVATE_KEY` | — | Built-in demo agent: signs vouchers and calls `initiateWithdraw` (needs QDAY) |
| `PORT` / `HOST` | `8402` / `127.0.0.1` | Listen address |
| `DEMO_CONTROLS` | `0` | Enables the `POST /api/demo/*` endpoints |
| `WITHDRAW_DELAY` | `7200` | Channel `withdrawDelay` in seconds |
| `CLAIM_INTERVAL_SECS` | `60` | Claim timer |
| `SETTLE_INTERVAL_SECS` | `300` | Settle timer |
| `RECONCILE_INTERVAL_MS` | `15000` (fork `3000`) | Reconciler poll |
| `WATCH_INTERVAL_MS` | `30000` (fork `3000`) | Withdraw watcher poll |
| `PROVISIONAL_CAP` | off | Per-channel provisional credit cap in base units, e.g. `5000` |
| `PROVISIONAL_GLOBAL_CAP` | off | Cap summed across channels, e.g. `1000000` |
| `STATE_DIR` | `./.aevum-state/<mode>` | File storage for channels, the journal and the watcher cursor |
| `SERVER_URL`, `N` | `http://127.0.0.1:8402`, `20` | `aevum-agent` CLI |

The policy defaults come from `AEVUM_RECOMMENDED` in `packages/settlement-policy/src/config.ts`.

## Aevum integration notes

- **Shanghai EVM.** Aevum has no `TSTORE`/`TLOAD`/`MCOPY`/`BLOBHASH`/`BLOBBASEFEE`. Cancun bytecode deploys but reverts when it reaches those opcodes. Build with `evm_version = "shanghai"` and check the result with `make check-shanghai` ([UPSTREAM_DIFF.md](UPSTREAM_DIFF.md)).
- **No Permit2, non-canonical addresses.** Use the ERC-3009 deposit path. Register the Aevum addresses in every process with `registerBatchSettlementDeployment` before building or verifying payments. Multicall3 is at its canonical address on Aevum.
- **`eth_getLogs` is capped at 1,000 blocks per call.** That is about 17 minutes of blocks. Page your log scans and persist the cursor (`maxLogRange: 1000`).
- **One public HTTPS JSON-RPC endpoint** (`https://rpc-test.qday.info`), with no failover. The finality tracker batches its calls through viem's `http(..., { batch: true })`.
- **Legacy transactions.** All transactions in this repository are sent as legacy (type 0) transactions. That covers the facilitator, the deploy scripts and the agent's withdraw calls. This follows the official [Aevum starter kit](https://github.com/qday-io/aevum-starter-kit), whose scripts and relayer send legacy transactions, as QDay's own faucet does. Aevum does report an EIP-1559 base fee, so type-2 transactions are not ruled out; legacy is the documented convention.
- **Finality tiers.** Aevum is a Polygon CDK validium, so a transaction passes through three tiers. These latencies were measured on 2026-12-08 (`packages/finality/README.md`):

  | Tier | How the tracker detects it | Latency |
  |---|---|---|
  | trusted | in a block at `latest` | about 1 s |
  | virtual | batch ≤ `zkevm_virtualBatchNumber` | about 30 min |
  | verified | batch ≤ `zkevm_verifiedBatchNumber` (equals the `finalized` tag) | about 75–96 min |

  The default `withdrawDelay` of 7200 s is longer than the worst verification time observed, so a prompt claim is verified before a withdrawal can be finalized.
- **tUSD8 token.** 6 decimals. EIP-712 domain: name `tUSD8`, version `2` (`test_fork_tusd8Metadata`). It is a USDC-style token with a blacklister and a pause switch. The domain separator is recomputed for the current chain id. That is why signatures made on the 440050 fork cannot be replayed on 44005: the fork's domain is `0xf7eb3d83…`, testnet's is `0x7838e6c4…` (`scripts/lifecycle-fork.result.json`).
- **`settle` gas limit.** Upstream hard-codes `settle` at 120,000 gas. The largest value we observed is 76,179 [F/R]. The patch keeps 120,000 as the default and lets you override it.
