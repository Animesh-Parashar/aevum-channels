// SPDX-License-Identifier: Apache-2.0
/** viem clients plus fork-only helpers (anvil, CREATE2 deploy, funding, snapshots). */
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  concat, createPublicClient, createWalletClient, defineChain, encodeAbiParameters, erc20Abi, getContractAddress,
  http, keccak256, toHex, type Address, type Hex, type PublicClient,
} from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { TUSD8_WHALE, type Config } from './config.ts'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../../..')
const CREATE2_DEPLOYER = '0x4e59b44847b379578588920cA78FbF26c0B4956C' as const
/** Same salt as contracts/script/DeployAevum.s.sol. */
export const DEPLOY_SALT = keccak256(toHex('aevum-channels/x402-batch-settlement/v1'))

export type Clients = ReturnType<typeof makeClients>

export function makeClients(cfg: Pick<Config, 'chainId' | 'rpcUrl' | 'mode'>) {
  const chain = defineChain({
    id: cfg.chainId,
    name: cfg.mode === 'fork' ? 'QDay Aevum (local fork)' : 'QDay Aevum testnet',
    nativeCurrency: { name: 'QDAY', symbol: 'QDAY', decimals: 18 },
    rpcUrls: { default: { http: [cfg.rpcUrl] } },
  })
  const publicClient = createPublicClient({ chain, transport: http(cfg.rpcUrl), pollingInterval: 250 }) as PublicClient
  const walletFor = (pk: Hex) => serializeSends(createWalletClient({ account: privateKeyToAccount(pk), chain, transport: http(cfg.rpcUrl) }))
  const rpc = <T>(method: string, params: unknown[] = []) => publicClient.request({ method: method as never, params: params as never }) as Promise<T>
  return { chain, publicClient, walletFor, rpc, rpcUrl: cfg.rpcUrl }
}

const sendQueues = new Map<string, Promise<unknown>>()

/**
 * Runs `fn` after every earlier send from the same address has been handed to the node.
 * Several writers share one key (the upstream auto-claim/settle timers, demo buttons, the
 * withdrawal watcher and the reconciler's re-claims); without this, two sends that start
 * together read the same pending nonce and one of them fails with "nonce too low".
 */
export function serialSend<T>(address: string, fn: () => Promise<T>): Promise<T> {
  const key = address.toLowerCase()
  const run = (sendQueues.get(key) ?? Promise.resolve()).then(fn, fn)
  sendQueues.set(key, run.catch(() => undefined))
  return run
}

/** Wraps a wallet client so its sends go through the per-address queue. */
export function serializeSends<W extends { account?: { address: string }; writeContract: (...a: never[]) => Promise<Hex>; sendTransaction: (...a: never[]) => Promise<Hex> }>(w: W): W {
  const address = w.account?.address
  if (!address) return w
  const write = w.writeContract.bind(w) as (...a: unknown[]) => Promise<Hex>
  const send = w.sendTransaction.bind(w) as (...a: unknown[]) => Promise<Hex>
  return Object.assign(w, {
    writeContract: (...a: unknown[]) => serialSend(address, () => write(...a)),
    sendTransaction: (...a: unknown[]) => serialSend(address, () => send(...a)),
  })
}

/** Returns the running chain id at `rpcUrl`, or undefined when nothing answers. */
async function probe(c: Clients): Promise<number | undefined> {
  try { return await c.publicClient.getChainId() } catch { return undefined }
}

/**
 * Fork mode: attach to an anvil already at `rpcUrl`, or spawn
 * `anvil --fork-url <upstream> --hardfork shanghai --chain-id 440050 --port <port>`.
 */
export async function ensureAnvil(cfg: Config, c: Clients): Promise<{ proc?: ChildProcess; started: boolean }> {
  const id = await probe(c)
  if (id !== undefined) {
    if (id !== cfg.chainId) throw new Error(`RPC ${cfg.rpcUrl} has chain id ${id}, expected ${cfg.chainId}`)
    return { started: false }
  }
  if (!cfg.anvilAutostart) throw new Error(`no node at ${cfg.rpcUrl} (ANVIL_AUTOSTART=0)`)
  const port = new URL(cfg.rpcUrl).port || '8555'
  const foundryBin = join(process.env.HOME ?? '', '.config/.foundry/bin')
  // Fork reads go to the public Aevum RPC, which can be slow: allow long requests and retry them.
  const args = ['--fork-url', cfg.forkUpstream, '--hardfork', 'shanghai', '--chain-id', String(cfg.chainId), '--port', port, '--silent', '--timeout', '45000', '--retries', '10']
  if (process.env.ANVIL_BLOCK_TIME) args.push('--block-time', process.env.ANVIL_BLOCK_TIME)
  const env = { ...process.env, PATH: `${process.env.PATH}:${foundryBin}:${join(process.env.HOME ?? '', '.foundry/bin')}` }
  // Forking reads remote state from the public RPC, which can be slow or drop requests. anvil exits when its
  // first fork read fails, so start it again until the deadline (default 5 min, ANVIL_START_TIMEOUT_S).
  const deadline = Date.now() + Math.max(1, Number(process.env.ANVIL_START_TIMEOUT_S ?? 300)) * 1000
  let why = ''
  for (let attempt = 1; Date.now() < deadline; attempt++) {
    const proc = spawn('anvil', args, { env, stdio: ['ignore', 'ignore', 'pipe'] })
    let exited = false
    let spawnError: string | undefined
    let stderr = ''
    proc.stderr?.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)))
    proc.once('exit', () => (exited = true))
    proc.once('error', err => ((exited = true), (spawnError = err.message)))
    while (!exited && Date.now() < deadline) {
      if ((await probe(c)) === cfg.chainId) return { proc, started: true }
      await new Promise(r => setTimeout(r, 500))
    }
    proc.kill()
    if (spawnError) throw new Error(`anvil did not start: ${spawnError} (is foundry installed?)`)
    why = stderr.trim().split('\n').filter(Boolean).slice(-3).join(' | ')
    if (Date.now() < deadline) {
      console.warn(`anvil fork attempt ${attempt} failed${why ? `: ${why}` : ''}; retrying`)
      await new Promise(r => setTimeout(r, 3000))
    }
  }
  throw new Error(`anvil could not fork ${cfg.forkUpstream}${why ? `: ${why}` : ''} (is the Aevum RPC reachable? retry, or set FORK_UPSTREAM_RPC)`)
}

function artifact(name: string): Hex {
  const path = join(REPO, 'contracts/out', `${name}.sol`, `${name}.json`)
  if (!existsSync(path)) throw new Error(`missing contracts/out/${name}.sol: run \`make build\` at the repo root first`)
  return JSON.parse(readFileSync(path, 'utf8')).bytecode.object as Hex
}

/**
 * Fork only: deploys settlement + collector through the CREATE2 deployer with the production salt
 * when the configured addresses have no code. Returns deploy tx hashes (empty when already present).
 */
export async function ensureDeployed(cfg: Config, c: Clients): Promise<{ label: string; hash: Hex }[]> {
  const has = async (a: Address) => ((await c.publicClient.getCode({ address: a })) ?? '0x') !== '0x'
  if ((await has(cfg.settlement)) && (await has(cfg.collector))) return []
  if (cfg.mode !== 'fork' || !cfg.keys.deployer) throw new Error(`no contract code at ${cfg.settlement} / ${cfg.collector}`)
  const out: { label: string; hash: Hex }[] = []
  const settlementInit = artifact('x402BatchSettlement')
  const settlement = getContractAddress({ opcode: 'CREATE2', from: CREATE2_DEPLOYER, salt: DEPLOY_SALT, bytecode: settlementInit })
  const collectorInit = concat([artifact('ERC3009DepositCollector'), encodeAbiParameters([{ type: 'address' }], [settlement])])
  const collector = getContractAddress({ opcode: 'CREATE2', from: CREATE2_DEPLOYER, salt: DEPLOY_SALT, bytecode: collectorInit })
  if (settlement !== cfg.settlement || collector !== cfg.collector) {
    throw new Error(`CREATE2 addresses ${settlement}/${collector} differ from configured ${cfg.settlement}/${cfg.collector}`)
  }
  const w = c.walletFor(cfg.keys.deployer)
  for (const [label, address, init] of [['deploy x402BatchSettlement', settlement, settlementInit], ['deploy ERC3009DepositCollector', collector, collectorInit]] as const) {
    if (await has(address)) continue
    const hash = await w.sendTransaction({ to: CREATE2_DEPLOYER, data: concat([DEPLOY_SALT, init]), type: 'legacy' })
    const r = await c.publicClient.waitForTransactionReceipt({ hash })
    if (r.status !== 'success' || !(await has(address))) throw new Error(`${label} failed`)
    out.push({ label, hash })
  }
  return out
}

export const balanceOf = (c: Clients, token: Address, who: Address) =>
  c.publicClient.readContract({ address: token, abi: erc20Abi, functionName: 'balanceOf', args: [who] })

/** Fork only: gives `who` native gas and tops its tUSD8 up to `amount` from the impersonated token owner. */
export async function fundOnFork(c: Clients, token: Address, who: Address, amount: bigint, gasWei = 10n ** 20n): Promise<Hex | undefined> {
  await c.rpc('anvil_setBalance', [who, toHex(gasWei)])
  const have = await balanceOf(c, token, who)
  if (have >= amount) return undefined
  await c.rpc('anvil_impersonateAccount', [TUSD8_WHALE])
  await c.rpc('anvil_setBalance', [TUSD8_WHALE, toHex(10n ** 20n)])
  try {
    const whale = createWalletClient({ account: TUSD8_WHALE, chain: c.chain, transport: http(c.rpcUrl) })
    const hash = await whale.writeContract({ address: token, abi: erc20Abi, functionName: 'transfer', args: [who, amount - have], type: 'legacy', gasPrice: await c.publicClient.getGasPrice() })
    await c.publicClient.waitForTransactionReceipt({ hash })
    return hash
  } finally {
    await c.rpc('anvil_stopImpersonatingAccount', [TUSD8_WHALE])
  }
}

/** Fork only: advance time and mine one block. */
export async function warp(c: Clients, seconds: number): Promise<void> {
  await c.rpc('evm_increaseTime', [seconds])
  await c.rpc('evm_mine', [])
}
