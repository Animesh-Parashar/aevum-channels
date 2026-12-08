// SPDX-License-Identifier: Apache-2.0
// Live smoke test against the QDay Aevum testnet RPC.
//   node scripts/smoke.ts [txHash ...]
// Without arguments it finds a recent tUSD8 Transfer (newest <=1000-block windows), one halfway
// between latest and `finalized`, and one at or below `finalized`, then prints chain tiers and each tx's tier.
import { createPublicClient, http, type Hash } from 'viem'
import { createFinalityTracker } from '../src/index.ts'

const RPC = process.env.AEVUM_RPC ?? 'https://rpc-test.qday.info'
const TUSD8 = '0x456569838f1d43009A91ebA4263147Afd7233483'
const TRANSFER = '0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef'
const WINDOW = 1000n // node limit: eth_getLogs max 1000 blocks

const client = createPublicClient({ transport: http(RPC, { batch: true, retryCount: 2 }) })
const tracker = createFinalityTracker({ client })
const show = (label: string, v: unknown) =>
  console.log(label, JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? x.toString() : x), 2))

async function findTransfer(toBlock: bigint, maxWindows = 20): Promise<Hash | undefined> {
  for (let i = 0; i < maxWindows && toBlock > 0n; i++) {
    const fromBlock = toBlock >= WINDOW - 1n ? toBlock - WINDOW + 1n : 0n
    const logs = (await client.request({
      method: 'eth_getLogs',
      params: [{ address: TUSD8, topics: [TRANSFER], fromBlock: `0x${fromBlock.toString(16)}`, toBlock: `0x${toBlock.toString(16)}` }],
    })) as { transactionHash: Hash }[]
    if (logs.length) return logs[logs.length - 1]!.transactionHash
    toBlock = fromBlock - 1n
  }
  return undefined
}

const chain = await tracker.getChainTiers()
show('chain tiers:', chain)

let hashes = process.argv.slice(2) as Hash[]
if (hashes.length === 0) {
  const recent = await findTransfer(chain.latestBlock)
  const fin = chain.finalizedBlock ?? chain.latestBlock - 10_000n
  const middle = await findTransfer(chain.latestBlock - (chain.latestBlock - fin) / 2n, 2) // likely virtual
  const older = await findTransfer(fin)
  hashes = [recent, middle, older].filter((x): x is Hash => !!x)
  if (!hashes.length) console.log('no tUSD8 transfers found in the scanned windows')
}
for (const h of hashes) show(`tx ${h}:`, await tracker.getTxTier(h))
show('unknown tx:', await tracker.getTxTier(`0x${'12'.repeat(32)}`))
