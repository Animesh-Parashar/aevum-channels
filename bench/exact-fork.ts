/**
 * x402 `exact` baseline on an anvil fork of QDay Aevum testnet.
 *
 * Measures the receipt gasUsed of the call the upstream x402 `exact` EVM facilitator submits per
 * paid request when the asset is an EIP-3009 token and the payer is an EOA:
 *
 *   tUSD8.transferWithAuthorization(from, to, value, validAfter, validBefore, nonce, v, r, s)
 *   selector 0xe3ee160e
 *
 * Upstream reference (coinbase/x402 @ b823aa5):
 *   - typescript/packages/mechanisms/evm/src/exact/facilitator/eip3009.ts:577
 *       settle() -> executeTransferWithAuthorization(signer, asset, settlePayload, dataSuffix)
 *   - typescript/packages/mechanisms/evm/src/exact/facilitator/eip3009-utils.ts:309-348
 *       65-byte ECDSA signature (130 hex chars) -> parseSignature -> (v, r, s) overload;
 *       any other length (ERC-1271 / smart wallet) -> (bytes signature) overload.
 *   - typescript/packages/mechanisms/evm/src/constants.ts:111-145  eip3009ABI (both overloads)
 *   dataSuffix is only set when a builder-code extension is configured; it is omitted here.
 *
 * Method: real transactions (legacy type 0) sent to an anvil fork, gasUsed read from receipts.
 * Nothing is sent to the public testnet.
 *
 * Prerequisite (separate terminal):
 *   anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 440050 --port 8560
 * Run:
 *   node exact-fork.ts            (FORK_RPC overrides http://127.0.0.1:8560)
 */
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeFunctionData,
  getAddress,
  hashDomain,
  hexToBytes,
  http,
  parseAbi,
  parseEther,
  parseSignature,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const HERE = dirname(fileURLToPath(import.meta.url));
const FORK_RPC = process.env.FORK_RPC ?? "http://127.0.0.1:8560";
const UPSTREAM_RPC = "https://rpc-test.qday.info";
const TOKEN: Address = "0x456569838f1d43009A91ebA4263147Afd7233483"; // tUSD8, 6 decimals
const EIP712_NAME = "tUSD8";
const EIP712_VERSION = "2";
// anvil default account #0 — a well-known dev key that only exists on the local fork.
const FACILITATOR_PK: Hex = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
const PRICE = 1_000n; // 0.001 tUSD8 per request
const REPEAT_SAMPLES = 10;
const FRESH_SAMPLES = 5;

const abi = parseAbi([
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
  "function balanceOf(address) view returns (uint256)",
  "function masterMinter() view returns (address)",
  "function configureMinter(address minter,uint256 minterAllowedAmount) returns (bool)",
  "function mint(address to,uint256 amount) returns (bool)",
  "function DOMAIN_SEPARATOR() view returns (bytes32)",
  "function name() view returns (string)",
  "function version() view returns (string)",
  "function authorizationState(address authorizer,bytes32 nonce) view returns (bool)",
]);

const pub0 = createPublicClient({ transport: http(FORK_RPC) });
const chainId = await pub0.getChainId();
const chain = defineChain({
  id: chainId,
  name: "aevum-fork",
  nativeCurrency: { name: "ETH", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [FORK_RPC] } },
});
const pub = createPublicClient({ chain, transport: http(FORK_RPC) });
const facilitator = privateKeyToAccount(FACILITATOR_PK);
const wallet = createWalletClient({ chain, account: facilitator, transport: http(FORK_RPC) });
const rpc = (method: string, params: unknown[]) =>
  pub.request({ method: method as never, params: params as never });

const forkBlock = await pub.getBlockNumber();
const clientVersion = (await rpc("web3_clientVersion", [])) as string;
if (!/anvil/i.test(clientVersion)) throw new Error(`refusing to run: ${FORK_RPC} is not anvil (${clientVersion})`);

// Sanity: metadata from the forked token.
const [name, version, domainSep] = await Promise.all([
  pub.readContract({ address: TOKEN, abi, functionName: "name" }),
  pub.readContract({ address: TOKEN, abi, functionName: "version" }),
  pub.readContract({ address: TOKEN, abi, functionName: "DOMAIN_SEPARATOR" }),
]);
if (name !== EIP712_NAME || version !== EIP712_VERSION) throw new Error(`unexpected token ${name} v${version}`);
// FiatToken v2.2 derives the separator from block.chainid; pick whichever chain id matches.
const sigChainId = [chainId, 44005].find(
  (id) => hashDomain({ domain: { name, version, chainId: BigInt(id), verifyingContract: TOKEN }, types: {
    EIP712Domain: [
      { name: "name", type: "string" }, { name: "version", type: "string" },
      { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
    ] } }) === domainSep,
);
if (sigChainId === undefined) throw new Error(`DOMAIN_SEPARATOR ${domainSep} matches neither ${chainId} nor 44005`);

const gasPrice = await pub.getGasPrice();

async function send(tx: { to: Address; data: Hex; from?: Address }) {
  const hash = await wallet.sendTransaction({ to: tx.to, data: tx.data, type: "legacy", gasPrice, account: facilitator });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`tx ${hash} reverted`);
  return r;
}

// ---- fund a fresh payer on the fork only (not measured) ----
const masterMinter = await pub.readContract({ address: TOKEN, abi, functionName: "masterMinter" });
await rpc("anvil_setBalance", [masterMinter, toHex(parseEther("10"))]);
await rpc("anvil_impersonateAccount", [masterMinter]);
const fundAmount = PRICE * BigInt(REPEAT_SAMPLES + FRESH_SAMPLES + 10);
{
  const hash = (await rpc("eth_sendTransaction", [{
    from: masterMinter, to: TOKEN, gasPrice: toHex(gasPrice),
    data: encodeFunctionData({ abi, functionName: "configureMinter", args: [facilitator.address, fundAmount * 10n] }),
  }])) as Hex;
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error("configureMinter failed on fork");
}
await rpc("anvil_stopImpersonatingAccount", [masterMinter]);

const payerPk = generatePrivateKey();
const payer = privateKeyToAccount(payerPk);
await send({ to: TOKEN, data: encodeFunctionData({ abi, functionName: "mint", args: [payer.address, fundAmount] }) });

// ---- one paid request = one facilitator transferWithAuthorization ----
type Sample = {
  scenario: string;
  txHash: Hex;
  blockNumber: number;
  gasUsed: number;
  calldataBytes: number;
  calldataZeroBytes: number;
  calldataGas: number;
  executionGas: number; // gasUsed - 21000 - calldataGas (net of refunds)
  payeeBalanceBefore: string;
  payerBalanceAfter: string;
};

async function payOnce(to: Address, value: bigint, scenario: string): Promise<Sample> {
  const nonce = toHex(crypto.getRandomValues(new Uint8Array(32)));
  const validAfter = 0n;
  const validBefore = BigInt(Math.floor(Date.now() / 1000) + 3600);
  const signature = await payer.signTypedData({
    domain: { name: EIP712_NAME, version: EIP712_VERSION, chainId: sigChainId!, verifyingContract: TOKEN },
    types: {
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" },
        { name: "value", type: "uint256" }, { name: "validAfter", type: "uint256" },
        { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    message: { from: payer.address, to, value, validAfter, validBefore, nonce },
  });
  // Same argument shaping as upstream eip3009-utils.ts:330-337 (ECDSA branch).
  const p = parseSignature(signature);
  const v = p.v !== undefined ? Number(p.v) : p.yParity + 27;
  const data = encodeFunctionData({
    abi, functionName: "transferWithAuthorization",
    args: [getAddress(payer.address), getAddress(to), value, validAfter, validBefore, nonce, v, p.r, p.s],
  });
  const payeeBalanceBefore = await pub.readContract({ address: TOKEN, abi, functionName: "balanceOf", args: [to] });
  const r = await send({ to: TOKEN, data });
  const bytes = hexToBytes(data);
  const zeros = bytes.filter((b) => b === 0).length;
  const calldataGas = zeros * 4 + (bytes.length - zeros) * 16;
  const payerBalanceAfter = await pub.readContract({ address: TOKEN, abi, functionName: "balanceOf", args: [payer.address] });
  return {
    scenario, txHash: r.transactionHash, blockNumber: Number(r.blockNumber), gasUsed: Number(r.gasUsed),
    calldataBytes: bytes.length, calldataZeroBytes: zeros, calldataGas,
    executionGas: Number(r.gasUsed) - 21_000 - calldataGas,
    payeeBalanceBefore: payeeBalanceBefore.toString(), payerBalanceAfter: payerBalanceAfter.toString(),
  };
}

const fresh = () => privateKeyToAccount(generatePrivateKey()).address;
const samples: Sample[] = [];

// A. first payment to a fresh payee (payee balance slot 0 -> non-zero), payer balance stays non-zero
const payeeA = fresh();
samples.push(await payOnce(payeeA, PRICE, "first_payment_fresh_payee"));
// B. subsequent payments to the same payee (payee slot non-zero -> non-zero)
for (let i = 0; i < REPEAT_SAMPLES; i++) samples.push(await payOnce(payeeA, PRICE, "subsequent_payment_same_payee"));
// C. more fresh payees for variance
for (let i = 0; i < FRESH_SAMPLES; i++) samples.push(await payOnce(fresh(), PRICE, "first_payment_fresh_payee"));
// D. final payment that empties the payer (payer slot non-zero -> 0 earns a refund)
const rest = await pub.readContract({ address: TOKEN, abi, functionName: "balanceOf", args: [payer.address] });
samples.push(await payOnce(payeeA, rest, "payment_draining_payer_to_zero"));

function stats(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  const median = s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
  return { n: s.length, min: s[0], median, max: s[s.length - 1], mean: Math.round(s.reduce((a, b) => a + b, 0) / s.length) };
}
const byScenario: Record<string, ReturnType<typeof stats>> = {};
for (const sc of [...new Set(samples.map((x) => x.scenario))]) {
  byScenario[sc] = stats(samples.filter((x) => x.scenario === sc).map((x) => x.gasUsed));
}

const implSlot = "0x7050c9e0f4ca769c69bd3a8ef740bc37934f8e2c036e5a723fd8ee048ed3f8c3"; // FiatTokenProxy impl slot
const impl = getAddress("0x" + ((await pub.getStorageAt({ address: TOKEN, slot: implSlot })) ?? "0x").slice(-40));
const viemVersion = JSON.parse(readFileSync(join(HERE, "node_modules/viem/package.json"), "utf8")).version;

const out = {
  label: "fork-measured",
  description:
    "Receipt gasUsed of tUSD8.transferWithAuthorization(v,r,s) — the single tx the x402 `exact` facilitator submits per paid request for an EOA payer — on an anvil fork of QDay Aevum testnet.",
  method: {
    transport: "real transactions (legacy, type 0) sent to anvil; gasUsed read from eth_getTransactionReceipt",
    measuredOn: { rpc: "anvil fork (local)", clientVersion, chainId, forkedFrom: UPSTREAM_RPC, forkedChainId: 44005, forkBlock: Number(forkBlock), hardfork: "shanghai" },
    gasPriceWei: gasPrice.toString(),
    eip712: { name: EIP712_NAME, version: EIP712_VERSION, chainIdUsedForSignature: sigChainId, domainSeparatorOnFork: domainSep },
    token: { address: TOKEN, implementation: impl, decimals: 6, pricePerRequestBaseUnits: PRICE.toString() },
    selector: "0xe3ee160e",
    function: "transferWithAuthorization(address,address,uint256,uint256,uint256,bytes32,uint8,bytes32,bytes32)",
    payerFunding: "fork-only: impersonated masterMinter -> configureMinter(facilitator) -> mint(payer); not measured",
    tooling: { viem: viemVersion, node: process.version },
    upstreamReference: {
      repo: "https://github.com/coinbase/x402",
      commit: "b823aa5",
      settleCallSite: "typescript/packages/mechanisms/evm/src/exact/facilitator/eip3009.ts:577",
      executeTransferWithAuthorization: "typescript/packages/mechanisms/evm/src/exact/facilitator/eip3009-utils.ts:309-348",
      abi: "typescript/packages/mechanisms/evm/src/constants.ts:111-145",
      overloadRule: "65-byte ECDSA sig -> (uint8 v, bytes32 r, bytes32 s) overload; otherwise (bytes signature) overload (ERC-1271 smart wallets) — not measured here",
      dataSuffix: "omitted (only appended when a builder-code extension is configured)",
    },
    caveats: [
      "Gas is computed by anvil's EVM (revm) under Shanghai rules against forked Aevum state; validate parity against a real Aevum receipt before quoting as on-chain (see onchain-baselines.json parityCheck if present).",
      "calldataGas depends on zero bytes in the random nonce and r/s, so totals vary by a few dozen gas between samples.",
      "Excludes facilitator verify-time eth_calls (no gas) and any ERC-6492 wallet deployment.",
    ],
  },
  summary: byScenario,
  samples,
  generatedAt: new Date().toISOString(),
};

mkdirSync(join(HERE, "results"), { recursive: true });
writeFileSync(join(HERE, "results/exact-fork.json"), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify(byScenario, null, 2));
