# @aevum-channels/finality

Report where a transaction or block sits in QDay Aevum's settlement pipeline
(Polygon CDK zkEVM validium, chain 44005), with a fallback for other chains.

| tier       | CDK meaning (Aevum testnet, measured 2026-12-08)                         | typical latency |
|------------|---------------------------------------------------------------------------|-----------------|
| `pending`  | tx known to the node, not in a block                                      | -               |
| `trusted`  | in a block at `latest` (sequencer)                                        | ~1 s            |
| `virtual`  | block's batch `<= zkevm_virtualBatchNumber` (sequenced to DA/L1)          | ~30 min         |
| `verified` | batch `<= zkevm_verifiedBatchNumber` (proven; equals the `finalized` tag) | ~75-96 min, bursty |
| `unknown`  | not found or not determinable (fail-closed, incl. RPC errors)             |                 |
| `dropped`  | was pending, then vanished for `dropAfter` polls (tracker only)           |                 |
| `reorged`  | was included, then the receipt vanished or the block hash changed        |                 |

## Usage

```ts
import { createPublicClient, http } from 'viem'
import { createFinalityTracker } from '@aevum-channels/finality'

const client = createPublicClient({ transport: http('https://rpc-test.qday.info', { batch: true }) })
const fin = createFinalityTracker({ client, pollMs: 5000 })

await fin.getChainTiers()   // { mode, latestBlock, trustedBatch, virtualBatch, verifiedBatch, finalizedBlock, lagSeconds }
await fin.getTxTier(hash)   // { tier, blockNumber, blockHash, batchNumber, sendSequencesTxHash?, verifyBatchTxHash?, observedAt, ... }
await fin.getBlockTier(123n, expectedHash?)

const stop = fin.watch(hash, ({ from, to, status }) => console.log(from, '->', to))
// or: fin.track(hash); const transitions = await fin.poll()
```

- **Modes** (auto-detected, or forced with `mode`): `cdk` (zkevm_* batch RPCs), `tags`
  (`safe` -> `virtual`, `finalized` -> `verified`), `depth` (confirmation depth, `depth: { safe, final }`).
  Only a "method not found"-style error downgrades the mode; transient failures do not.
- **Monotone**: tracked txs never regress silently. A lagging node reporting an older head is ignored;
  a vanished receipt or a different canonical hash at the inclusion height emits an explicit
  `reorged` transition (followed by the new inclusion if the tx was re-mined).
- **Fail-closed**: one-shot calls return `tier: 'unknown'` with `error` on RPC failure. `poll()` keeps
  the last observed state for txs whose lookup failed; the `watch` loop backs off exponentially up to
  `maxBackoffMs` and reports errors via `onError`.
- **Load**: one chain snapshot per poll shared by all tracked txs; calls are issued concurrently so
  viem's `http(..., { batch: true })` coalesces them into JSON-RPC batches. Verified batch metadata is cached.

## Scripts

- `pnpm test` — vitest unit tests (mocked transport).
- `pnpm build` — tsc to `dist/`.
- `pnpm smoke [txHash...]` — live query against `AEVUM_RPC` (default `https://rpc-test.qday.info`).

## License

Apache-2.0. Original work.
