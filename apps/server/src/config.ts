// SPDX-License-Identifier: Apache-2.0
/**
 * Environment configuration. Private keys are read here and never logged: use {@link publicConfig}
 * for anything that leaves the process.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AEVUM_RECOMMENDED } from '@aevum-channels/settlement-policy'
import { getAddress, isAddress, type Address, type Hex } from 'viem'
import { mnemonicToAccount, privateKeyToAccount } from 'viem/accounts'

export type Mode = 'fork' | 'testnet'

export const TESTNET_CHAIN_ID = 44005
/** Fork chain id differs from the real one so nothing signed on the fork can replay on testnet. */
export const FORK_CHAIN_ID = 440050
export const TESTNET_RPC = 'https://rpc-test.qday.info'
export const EXPLORER = 'https://explorer-test.qday.info'
export const TUSD8 = '0x456569838f1d43009A91ebA4263147Afd7233483' as const
/** tUSD8 owner on QDay testnet; impersonated on the FORK ONLY to fund the demo payer. */
export const TUSD8_WHALE = '0x94ef5dB164e7BBf4149e298c5588C035Ea8E9C05' as const
/** CREATE2 addresses of the Shanghai build (contracts/script/DeployAevum.s.sol salt). */
export const DEFAULT_SETTLEMENT = '0x0eC31eb38E286EaD18B09efDea2F0a3ed7E24cf1' as const
export const DEFAULT_COLLECTOR = '0xa2Cf7B5dc30D544416052F98515ca9Fd04d40be4' as const

const DEV_MNEMONIC = 'test test test test test test test test test test test junk'
/** anvil's public dev keys (fork only): 0 deployer, 1 facilitator, 2 payer, 3 agent, 4 server. */
export const ANVIL_KEYS = {
  deployer: '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  facilitator: '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  payer: '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a',
  agent: '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  server: '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
} as const satisfies Record<string, Hex>
/** anvil account #5 address: default (empty) receiver on the fork. */
const ANVIL_RECEIVER = '0x9965507D1a55bcC2695C58ba16FB37d819B0A4dc'

let devAddresses: Set<string> | undefined
/** True for any of the first 20 accounts of the well-known anvil/hardhat test mnemonic. */
export function isDevKey(pk: Hex): boolean {
  devAddresses ??= new Set(Array.from({ length: 20 }, (_, i) => mnemonicToAccount(DEV_MNEMONIC, { addressIndex: i }).address.toLowerCase()))
  return devAddresses.has(privateKeyToAccount(pk).address.toLowerCase())
}

export interface Keys {
  /** receiverAuthorizer: signs ClaimBatch / Refund. */
  server: Hex
  /** Facilitator gas payer. */
  facilitator: Hex
  /** Fork only: deploys contracts when missing. */
  deployer?: Hex
  /** Built-in demo agent: funds the channel. */
  agentPayer?: Hex
  /** Built-in demo agent: payerAuthorizer, signs vouchers. */
  agentAuthorizer?: Hex
}

export interface Config {
  mode: Mode
  chainId: number
  network: `eip155:${number}`
  rpcUrl: string
  /** Fork mode: spawn anvil when nothing answers at rpcUrl. */
  anvilAutostart: boolean
  forkUpstream: string
  settlement: Address
  collector: Address
  token: Address
  receiver: Address
  keys: Keys
  port: number
  host: string
  demoControls: boolean
  /** When set (and demo controls are on), every POST /api/demo/* needs header `x-demo-token: <token>`. Never exposed. */
  demoToken?: string
  /** Directory of the built web lab served at `/` (same origin as /api); undefined = not served. */
  webDist?: string
  /** P3 per-channel provisional credit cap (base units); undefined = off. */
  provisionalCap?: bigint
  provisionalGlobalCap?: bigint
  stateDir: string
  explorer: string
  priceMax: bigint
  minDeposit: bigint
  withdrawDelay: number
  claimIntervalSecs: number
  settleIntervalSecs: number
  reconcileIntervalMs: number
  watchIntervalMs: number
}

const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), '..')
/** `pnpm --filter @aevum-channels/web build` output. */
const DEFAULT_WEB_DIST = join(APP_DIR, '../web/dist')

function key(env: NodeJS.ProcessEnv, name: string): Hex | undefined {
  const v = env[name]?.trim()
  if (!v) return undefined
  const k = (v.startsWith('0x') ? v : `0x${v}`) as Hex
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) throw new Error(`${name} is not a 32-byte hex private key`)
  return k
}

function address(env: NodeJS.ProcessEnv, name: string, fallback?: Address): Address {
  const v = env[name]?.trim() || fallback
  if (!v || !isAddress(v)) throw new Error(`${name} must be an address`)
  return getAddress(v)
}

const big = (v: string | undefined) => (v ? BigInt(v) : undefined)

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = (env.MODE ?? 'fork') as Mode
  if (mode !== 'fork' && mode !== 'testnet') throw new Error(`MODE must be fork or testnet (got ${mode})`)
  const fork = mode === 'fork'
  const chainId = fork ? FORK_CHAIN_ID : TESTNET_CHAIN_ID

  let keys: Keys
  if (fork) {
    keys = {
      server: key(env, 'SERVER_PRIVATE_KEY') ?? ANVIL_KEYS.server,
      facilitator: key(env, 'FACILITATOR_PRIVATE_KEY') ?? ANVIL_KEYS.facilitator,
      deployer: key(env, 'DEPLOYER_PRIVATE_KEY') ?? ANVIL_KEYS.deployer,
      agentPayer: key(env, 'AGENT_PAYER_PRIVATE_KEY') ?? ANVIL_KEYS.payer,
      agentAuthorizer: key(env, 'AGENT_AUTHORIZER_PRIVATE_KEY') ?? ANVIL_KEYS.agent,
    }
  } else {
    const server = key(env, 'SERVER_PRIVATE_KEY')
    const facilitator = key(env, 'FACILITATOR_PRIVATE_KEY')
    if (!server || !facilitator) throw new Error('testnet mode requires SERVER_PRIVATE_KEY and FACILITATOR_PRIVATE_KEY')
    keys = { server, facilitator, agentPayer: key(env, 'AGENT_PAYER_PRIVATE_KEY'), agentAuthorizer: key(env, 'AGENT_AUTHORIZER_PRIVATE_KEY') }
    for (const [name, pk] of Object.entries(keys)) {
      if (pk && isDevKey(pk)) throw new Error(`refusing a public anvil/hardhat dev key for ${name} on testnet`)
    }
    if (!env.RECEIVER_ADDRESS) throw new Error('testnet mode requires RECEIVER_ADDRESS')
  }
  if (keys.agentAuthorizer && keys.agentAuthorizer.toLowerCase() === keys.server.toLowerCase()) {
    throw new Error('the agent key must differ from the server key (the server never signs vouchers)')
  }

  const R = AEVUM_RECOMMENDED
  return {
    mode,
    chainId,
    network: `eip155:${chainId}`,
    rpcUrl: env.RPC_URL || (fork ? 'http://127.0.0.1:8555' : TESTNET_RPC),
    anvilAutostart: fork && env.ANVIL_AUTOSTART !== '0',
    forkUpstream: env.FORK_UPSTREAM_RPC || TESTNET_RPC,
    settlement: address(env, 'SETTLEMENT_ADDRESS', DEFAULT_SETTLEMENT),
    collector: address(env, 'COLLECTOR_ADDRESS', DEFAULT_COLLECTOR),
    token: address(env, 'TOKEN_ADDRESS', TUSD8),
    receiver: address(env, 'RECEIVER_ADDRESS', fork ? ANVIL_RECEIVER : undefined),
    keys,
    port: Number(env.PORT ?? 8402),
    host: env.HOST ?? '127.0.0.1',
    demoControls: env.DEMO_CONTROLS === '1',
    demoToken: env.DEMO_TOKEN?.trim() || undefined,
    webDist: env.WEB_DIST === '0' ? undefined : env.WEB_DIST || (existsSync(join(DEFAULT_WEB_DIST, 'index.html')) ? DEFAULT_WEB_DIST : undefined),
    provisionalCap: big(env.PROVISIONAL_CAP),
    provisionalGlobalCap: big(env.PROVISIONAL_GLOBAL_CAP),
    stateDir: env.STATE_DIR || join(APP_DIR, '.aevum-state', mode),
    explorer: fork ? '' : EXPLORER,
    priceMax: 1000n,
    minDeposit: big(env.MIN_DEPOSIT) ?? 1_000_000n,
    withdrawDelay: Number(env.WITHDRAW_DELAY ?? R.withdrawDelay),
    claimIntervalSecs: Number(env.CLAIM_INTERVAL_SECS ?? R.claimIntervalSecs),
    settleIntervalSecs: Number(env.SETTLE_INTERVAL_SECS ?? R.settleIntervalSecs),
    reconcileIntervalMs: Number(env.RECONCILE_INTERVAL_MS ?? (fork ? 3000 : R.reconcileIntervalMs)),
    watchIntervalMs: Number(env.WATCH_INTERVAL_MS ?? (fork ? 3000 : R.watchIntervalMs)),
  }
}

/** Addresses derived from the configured keys (safe to expose). */
export function addresses(cfg: Config) {
  const a = (pk?: Hex) => (pk ? privateKeyToAccount(pk).address : undefined)
  return {
    receiverAuthorizer: a(cfg.keys.server)!,
    facilitator: a(cfg.keys.facilitator)!,
    agentPayer: a(cfg.keys.agentPayer),
    agentAuthorizer: a(cfg.keys.agentAuthorizer),
  }
}

/** `/api/config` body (API.md). Contains no secrets. */
export function publicConfig(cfg: Config) {
  const a = addresses(cfg)
  return {
    /** On the fork this is 440050 (a local fork of Aevum 44005, so signatures cannot replay on testnet). */
    network: cfg.network,
    chainId: cfg.chainId,
    mode: cfg.mode,
    rpcUrl: cfg.rpcUrl,
    /** Empty on the fork: fork txs do not exist on the public explorer. */
    explorer: cfg.explorer,
    contracts: { settlement: cfg.settlement, collector: cfg.collector, token: cfg.token },
    receiver: cfg.receiver,
    receiverAuthorizer: a.receiverAuthorizer,
    facilitator: a.facilitator,
    agent: { payer: a.agentPayer ?? null, payerAuthorizer: a.agentAuthorizer ?? null },
    price: { max: cfg.priceMax.toString(), decimals: 6, symbol: 'tUSD8' },
    policy: {
      withdrawDelay: cfg.withdrawDelay,
      claimIntervalSecs: cfg.claimIntervalSecs,
      settleIntervalSecs: cfg.settleIntervalSecs,
      provisionalCap: cfg.provisionalCap?.toString() ?? null,
    },
    /** false = off; true = open; "token" = POST /api/demo/* need header `x-demo-token` (DEMO_TOKEN). */
    demoControls: cfg.demoControls ? (cfg.demoToken ? ('token' as const) : true) : false,
  }
}
