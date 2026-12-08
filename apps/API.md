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
