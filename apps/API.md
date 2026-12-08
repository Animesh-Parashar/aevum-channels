# Demo server API (apps/server) — contract between server, agent CLI and web lab

All amounts are decimal strings in tUSD8 base units (6 decimals). Times are unix seconds unless noted.

## Paid resource (x402)

`GET /api/quote?symbol=QDAY` — paid with x402 `batch-settlement` (max price 1000 = 0.001 tUSD8; the
actual charge varies per request between 100 and 1000 and is reported in the `PAYMENT-RESPONSE`).
Unpaid requests get a standard x402 `402 Payment Required`.

## Lab endpoints (read-only unless noted)

`GET /api/config` →
```json
{ "network": "eip155:44005", "chainId": 44005, "mode": "testnet" | "fork",
  "rpcUrl": "...", "explorer": "https://explorer-test.qday.info",
  "contracts": { "settlement": "0x…", "collector": "0x…", "token": "0x…" },
  "receiver": "0x…", "receiverAuthorizer": "0x…", "facilitator": "0x…",
  "price": { "max": "1000", "decimals": 6, "symbol": "tUSD8" },
  "policy": { "withdrawDelay": 7200, "claimIntervalSecs": 60, "settleIntervalSecs": 300 } }
```

`GET /api/status` → the settlement policy's `getStatus()` output (see
`packages/settlement-policy/src/policy.ts`) plus:
```json
{ "chain": { "latestBlock": 0, "virtualBatch": 0, "verifiedBatch": 0, "finalizedBlock": 0,
             "lagSeconds": { "virtual": 0, "verified": 0 } },
  "requests": { "total": 0, "paid": 0, "rejected": 0, "p50ms": 0, "p95ms": 0 },
  "onchainTxs": [ { "hash": "0x…", "kind": "deposit|claim|settle|refund|initiateWithdraw|finalizeWithdraw|exact-baseline",
                    "gasUsed": "0", "tier": "trusted|virtual|verified|…", "block": 0, "explorerUrl": "…" } ] }
```
Every number shown in the UI must come from this response; the UI never invents values.

`GET /api/events` — Server-Sent Events. Event types:
- `request` `{ at, channelId, status: 200|402, charged, cumulative, signedCeiling, latencyMs, reason? }`
- `decision` — one settlement-policy decision-log entry (`{ at, type, level, message, channelId?, txHash? }`)
- `tx` — one element of `onchainTxs` when it appears or changes tier
- `status` — full `/api/status` payload, at most every 2 s

## Demo controls (POST; enabled only when `DEMO_CONTROLS=1`)

The demo agent runs **inside the server process** for the lab (its keys are separate from the
server's; the server never signs vouchers).

- `POST /api/demo/agent/run` `{ "requests": 300 }` → starts the built-in agent making N paid requests to
  `/api/quote` through the x402 fetch client (opens a fresh channel with a new salt if none is open).
- `POST /api/demo/agent/reset-state` → wipes the agent's local voucher state (demonstrates recovery).
- `POST /api/demo/claim` → server claims now (normally scheduled).
- `POST /api/demo/settle` → settle now.
- `POST /api/demo/withdraw/initiate` → the agent key calls `initiateWithdraw` on the current channel.
- `POST /api/demo/refund` → cooperative refund of the current channel.
- `POST /api/demo/attack/overclaim` → submits a claim above the agent's signed ceiling; expected to revert
  (`ClaimExceedsCeiling`); the resulting failed tx or simulation error is reported as a `decision`.
- Fork mode only: `POST /api/demo/fork/rollback-claim` → `evm_snapshot` → server claims → `evm_revert`,
  then lets the policy reconciler detect and re-claim; `POST /api/demo/fork/warp` `{ "seconds": 7300 }`.

Responses: `{ "ok": true, "txHash"?: "0x…", "message": "…" }` or `{ "ok": false, "error": "…" }`.

## Additions implemented by apps/server (2026-12-08)

- `GET /api/config` also returns `demoControls: boolean`, `agent: { payer, payerAuthorizer }` (addresses or
  null) and `policy.provisionalCap` (string or null). On the fork, `network`/`chainId` are the real signing
  values (`eip155:440050` / `440050`, so nothing signed there replays on testnet) and `explorer` is `""`.
- `GET /api/status`: the policy `getStatus()` output with `chain`, `requests`, `onchainTxs` merged in, plus
  `provisionalCap`. `depositsPaused` = policy deadline guard OR operator pause.
  - `chain` also has `mode` (`cdk` | `tags` | `depth`; anvil forks report `tags`).
  - `requests.total` counts requests that carried a payment (`paid + rejected`); the unpaid 402 probe the
    x402 fetch client sends before each payment is counted separately in `requests.unpaidProbes`.
    `p50ms`/`p95ms` are server-side latencies of paid (200) requests.
  - `channels[].deposited`: sum of `Deposited` events for the channel seen by this server process (string),
    or `null` when none were observed (e.g. after a restart).
  - `onchainTxs[]`: `at` is unix **seconds**; optional `prestaged: true` for deploy/funding txs made at boot;
    `kind` also takes `deploy`, `fund`, `attack`; optional `label`, `status` (`success`|`reverted`); `tier`
    becomes `rolled_back` when the policy detects a rolled-back claim.
- `request` SSE events are emitted only for requests that carried a payment. `reason` is the x402 error
  string, e.g. `invalid_batch_settlement_evm_withdrawal_pending` (voucher after `initiateWithdraw`),
  `aevum_deposits_paused`, `aevum_provisional_credit_exhausted`.
- Decision types emitted by the server in addition to the policy's own: `run.done` (end of
  `POST /api/demo/agent/run`, message has paid/rejected counts), `attack.overclaim` (message contains the
  revert name, `ClaimExceedsCeiling`), `deposits.paused` / `deposits.resumed` / `deposits.refused` (a deposit
  refused with 402), `admission.refused` (P3 cap), `demo.error`, `autosettle.error`. Policy types used by the
  flows: `claim.rolled_back`, `row.lowered`, `claim.triggered`, `withdraw.detected`, `withdraw.closed`,
  `deadline.alert`.
- `POST /api/demo/attack/overclaim` `{ "send"?: boolean }` (fork default: also send the tx) →
  `{ ok, message, error: "ClaimExceedsCeiling", txHash?, result: { signedCeiling, attemptedTotalClaimed,
  simulatedRevert, receiptStatus?, gasUsed? } }`; `ok` is true when the contract refused as expected.
- `POST /api/demo/deposits/pause` `{ "paused": boolean }` → operator pause: new deposits get
  `402 aevum_deposits_paused` (vouchers on funded channels are still served).
- `POST /api/demo/fork/rollback-claim` returns `result: { rolledBackClaims, reclaimTxs, rowsBefore,
  onchainAfterRevert, rowsAfter, decisions }`.
- `GET /api/bench` → `{ channel: [bench/results/channel-*.json except SAMPLE/schema], exact:
  bench/results/exact-fork.json, others: { onchainBaselines: bench/results/onchain-baselines.json } }`, as-is.

## Additions (2026-12-09)

- `POST /api/demo/agent/stale-voucher` (fork + testnet, demo controls) → the built-in agent deliberately
  signs ONE next cumulative voucher on its channel that has a pending withdrawal (the current channel, else
  the one it last called `initiateWithdraw` on) through the upstream x402 client
  (`x402Client.createPaymentPayload`) and sends it to `GET /api/quote`. No on-chain transaction: if the next
  payment would need a deposit/top-up, nothing is sent and the call fails with 400. Response:
  `{ ok, status, reason, channelId, message, result: { signedCeiling, latencyMs } }`; `ok: true` means the
  server refused as expected (`status: 402`, `reason: "invalid_batch_settlement_evm_withdrawal_pending"`),
  otherwise `ok: false` with `error`. 400 `{ ok: false, error }` when no channel of the agent has a pending
  withdrawal (call `POST /api/demo/withdraw/initiate` first) or an agent run is in progress. Emits the usual
  `request` SSE event (status 402, reason above) and a decision `withdraw.voucher_refused` (`level: "info"`
  when refused, `"alert"` when the server did not refuse).
- `DEMO_TOKEN` (env): when set together with `DEMO_CONTROLS=1`, every `POST /api/demo/*` requires header
  `x-demo-token: <token>` (constant-time compare); otherwise `403 { ok: false, error }`. `GET /api/config`
  then reports `demoControls: "token"` (never the token). `demoControls` is thus `false | true | "token"`.
  With `DEMO_CONTROLS=0` no demo route exists, token or not.
- Static web lab: when `apps/web/dist/index.html` exists (or `WEB_DIST=<dir>`; `WEB_DIST=0` disables), the
  server serves the built lab at `/` on the same origin as `/api` (SPA fallback for non-`/api` GETs).
