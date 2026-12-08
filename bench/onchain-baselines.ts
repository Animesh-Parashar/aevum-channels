/**
 * Existing payment approaches on QDay Aevum testnet, reproduced from PUBLIC transaction receipts.
 *
 * Read-only: eth_getTransactionByHash / eth_getTransactionReceipt / eth_call against the public
 * RPC, plus the public explorer's tx list. Sends nothing.
 *
 * Every entry below was taken from a public page (DoraHacks BUIDL page or the project's public
 * GitHub README) that names the tx and says what it did. The script re-checks each one on chain:
 * the receipt must exist, `to` must be the expected contract, and the calldata selector must equal
 * the selector of the function signature taken from the project's public contract source. Entries
 * that fail a check are written with `confirmed: false` and excluded from summaries.
 *
 * Run: node onchain-baselines.ts   (AEVUM_RPC overrides https://rpc-test.qday.info)
 */
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createPublicClient,
  decodeFunctionData,
  getAddress,
  http,
  parseAbi,
  toFunctionSelector,
  type Address,
  type Hex,
} from "viem";

const HERE = dirname(fileURLToPath(import.meta.url));
const RPC = process.env.AEVUM_RPC ?? "https://rpc-test.qday.info";
const EXPLORER = "https://explorer-test.qday.info";
const TUSD8: Address = "0x456569838f1d43009A91ebA4263147Afd7233483";
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";

type Kind = "per-request" | "setup" | "teardown";
type Entry = {
  project: string;
  publicSource: string;
  txHash: Hex;
  expectedTo: Address;
  functionSig: string; // from the project's public contract source (or a well-known standard)
  kind: Kind;
  note: string; // what the public source says the tx did
};

const TAB402_GH = "https://github.com/hhddyhiid/tab402";
const TAB402_DH = "https://dorahacks.io/buidl/52433";
const FAIRMETER_GH = "https://github.com/SRKRZ23/fairmeter";
const QM_GH = "https://github.com/Manuel-dev01/quartermaster";
const LEASH_GH = "https://github.com/risingjerry/spendleash-x402";

const TAB402_V3 = "0x5fC5AD048bB091A8Ba25110791a78D5Fb30ce6Ff" as Address; // tab in current README
const TAB402_V2 = "0x64b6549d64De6B51CC75948932135f9C4203E4AD" as Address; // tab on DoraHacks page
const FAIRMETER = "0x347bB333a61B804C27B17a949fE763b4BA572380" as Address;
const QM_DM = "0xd2cb139905fbe06fc8770905d8ba3d77d9e98008" as Address; // DelegationManager
const LEASH = "0x516B4ccB43a7875bD2FDe8eB536BBE9C7E083728" as Address;
const ENTRYPOINT_V07 = "0x0000000071727De22E5E9d8BAf0edAc6f37da032" as Address;

const TAB_CHARGE = "charge(uint16,address,uint128,bytes32,uint256,bytes32,bytes)";
const FM_SETTLE = "settle(uint256,bytes32,uint256,uint64,uint256,bytes32,bytes)";
const QM_REDEEM = "redeemDelegations(bytes[],bytes32[],bytes[])";
const LEASH_PAY = "pay((bytes32,address,uint256,bytes32,bytes32,uint256),bytes)";

const ENTRIES: Entry[] = [
  // ---- Tab402 (SpendTab: prepaid tab + per-request on-chain charge with a 3% facilitator fee) ----
  { project: "Tab402", publicSource: TAB402_GH, txHash: "0x0d2114455550f10ff3a5c2130a351615a3f05f5ebfc007692f395b345d9db3ef", expectedTo: TAB402_V3, functionSig: TAB_CHARGE, kind: "per-request", note: "Charge: agent A buys /api/v1/market-signal at 0.25 (merchant 0.2425, fee 0.0075). One charge() tx per paid request; 2 tUSD8 transfers (merchant + facilitator fee)." },
  { project: "Tab402", publicSource: TAB402_GH, txHash: "0x989cdf521a7cce8d76db5a0d7d75ddb25d140fb3f3db706d6d769711efd3d7b2", expectedTo: TAB402_V3, functionSig: TAB_CHARGE, kind: "per-request", note: "Charge: agent A buys /api/v1/sentiment at 0.20." },
  { project: "Tab402", publicSource: TAB402_GH, txHash: "0x5839c5e30e95d626acc6d1d345cb7fb94a110e3c121953297e021a65cbd5cbc4", expectedTo: TAB402_V3, functionSig: TAB_CHARGE, kind: "per-request", note: "Charge: agent A buys /api/v1/forecast at 0.35." },
  { project: "Tab402", publicSource: TAB402_GH, txHash: "0xd95596fe55e14ae7c43575dd20f05a53508ab47f369827199e3980446a350527", expectedTo: TAB402_V3, functionSig: TAB_CHARGE, kind: "per-request", note: "Charge: delegated sub-session (agent B) buys /api/v1/sentiment at 0.20; debits parent budget too (deeper policy walk)." },
  { project: "Tab402", publicSource: TAB402_GH, txHash: "0xf1f3dfb53c83e2dda032bae5336a6c988c8f64242a5e5649ae776af315dad2eb", expectedTo: TAB402_V3, functionSig: TAB_CHARGE, kind: "per-request", note: "Charge: agent A buys /shop/quote at 0.001 via the merchant SDK shop." },
  { project: "Tab402", publicSource: TAB402_DH, txHash: "0x26481b4d0035c2958e80a7c3b53ad3b34e8bb64ec889eef467a53aa4f574473f", expectedTo: TAB402_V2, functionSig: TAB_CHARGE, kind: "per-request", note: "Earlier deployment (DoraHacks page): agent A buys /api/v1/market-signal, 0.25 gross." },
  { project: "Tab402", publicSource: TAB402_DH, txHash: "0xcd19bf051590e6cca27941e3e03c4f82427dbddb2e60943f48b31ff1ab010f26", expectedTo: TAB402_V2, functionSig: TAB_CHARGE, kind: "per-request", note: "Earlier deployment: agent A buys /api/v1/sentiment, 0.20 gross." },
  { project: "Tab402", publicSource: TAB402_DH, txHash: "0xd224267e7d80797482564c0846fff9efbf9227f29b12bfb510a251d7521947a9", expectedTo: TAB402_V2, functionSig: TAB_CHARGE, kind: "per-request", note: "Earlier deployment: agent A buys /api/v1/forecast, 0.35 gross." },
  { project: "Tab402", publicSource: TAB402_DH, txHash: "0xb1d3b5fdd30edf4c0bdc384485e2d626207db2b36fc18d0c2b7a24cec40835af", expectedTo: TAB402_V2, functionSig: TAB_CHARGE, kind: "per-request", note: "Earlier deployment: delegated sub-session B buys /api/v1/sentiment, 0.20." },
  { project: "Tab402", publicSource: TAB402_GH, txHash: "0xc808e4d4f295ca9f5cf1ff92479f603dceaf0b267c12b34555f0e06faa2da887", expectedTo: TAB402_V3, functionSig: "deposit(uint256)", kind: "setup", note: "Deposit 2.59 tUSD8 into the tab (preceded by a separate approve tx, not included)." },
  { project: "Tab402", publicSource: TAB402_GH, txHash: "0x21c63106b6c64cbc6ef22918686ee945c8a5adecf292a464124db080659c7ce4", expectedTo: TAB402_V3, functionSig: "openSession(address,uint16,(uint128,uint128,uint128,uint32,uint64,bool,bytes32),address[])", kind: "setup", note: "Open root session #1 for agent A (caps + payee allowlist)." },
  { project: "Tab402", publicSource: TAB402_DH, txHash: "0xd1959e0422c8ccade25b0262a261d3319e16d75acbc9538a5d64666becee493f", expectedTo: TAB402_V2, functionSig: "withdraw(uint256)", kind: "teardown", note: "Withdraw unspent budget back to the owner (earlier deployment)." },

  // ---- FairMeter (mandate escrow + one on-chain settle() per metered request) ----
  { project: "FairMeter", publicSource: FAIRMETER_GH, txHash: "0xa0418139b1cf5942f5a6f45c187c0a61b071c935591381efd9c6bdf31b9bf1b2", expectedTo: FAIRMETER, functionSig: FM_SETTLE, kind: "per-request", note: "Per-request settle: easy question, charged 0.002011 of 0.041704 max (first settle on mandate #2)." },
  { project: "FairMeter", publicSource: FAIRMETER_GH, txHash: "0x0029ded7e677d5f9f57e476500037078dfbf769086378850a540f89a103414f1", expectedTo: FAIRMETER, functionSig: FM_SETTLE, kind: "per-request", note: "Per-request settle: hard question escalated to 120B model, charged 0.03453." },
  { project: "FairMeter", publicSource: FAIRMETER_GH, txHash: "0xc9340b9f2361b0f8a4510ca2c57d797a3090456359dc6ff36db6cc57c38724a2", expectedTo: FAIRMETER, functionSig: FM_SETTLE, kind: "per-request", note: "Per-request settle: prompt injection blocked, charged 0.00002." },
  { project: "FairMeter", publicSource: FAIRMETER_GH, txHash: "0x13eb4e1893cced0e9d35fe40061331d43643cd1ff31609a922fe9626580a77fd", expectedTo: FAIRMETER, functionSig: FM_SETTLE, kind: "per-request", note: "Per-request settle: request through the live Vercel deployment." },
  { project: "FairMeter", publicSource: FAIRMETER_GH, txHash: "0xd0345aab279c302349fcc517464f81a1f95bd3b2bd38d0855410e215c5917a3c", expectedTo: FAIRMETER, functionSig: "open(address,address,uint256,uint256,uint256,uint64)", kind: "setup", note: "Mandate #2 opened: 2 tUSD8 locked, 0.2 per-request max, 30 days (requires prior approve, not included)." },
  { project: "FairMeter", publicSource: FAIRMETER_GH, txHash: "0xe08bd6846f7b9cd7c5343c804cf6bff7f5851ddf29f7ebc2db5baf5bb26164da", expectedTo: FAIRMETER, functionSig: "openWithAuthorization((address,address,address,uint256,uint256,uint256,uint64,bytes32),(uint256,uint256,uint8,bytes32,bytes32))", kind: "setup", note: "Gasless mandate open (#3) via EIP-3009 receiveWithAuthorization; relayer pays gas." },
  { project: "FairMeter", publicSource: FAIRMETER_GH, txHash: "0x731b5f96fa970b456bdf75956275dd58af161be01fd861ce51b6301c5d0e9ca7", expectedTo: FAIRMETER, functionSig: "revoke(uint256)", kind: "teardown", note: "Mandate #1 revoked: 1.963 tUSD8 refunded to owner." },

  // ---- Quartermaster (ERC-7710 delegation chain redeemed per payment via DelegationManager) ----
  { project: "Quartermaster", publicSource: QM_GH, txHash: "0x3345f66936c20af6f4afb61c38295f85e2a83d82042c93f18e32bbbd9991252b", expectedTo: QM_DM, functionSig: QM_REDEEM, kind: "per-request", note: "x402 `erc7710` payment through a 3-level delegation chain (README 'Pay' row / G2)." },
  { project: "Quartermaster", publicSource: QM_GH, txHash: "0x369230af27553ece1a138e8f0945fd2ef2701a0d3e83d317736296508b9edf7f", expectedTo: QM_DM, functionSig: QM_REDEEM, kind: "per-request", note: "First delegated payment: 3-link chain -> MarketData vendor." },
  { project: "Quartermaster", publicSource: QM_GH, txHash: "0x24caea740e165b7262dc20060aff7f716c94a5e09442887490da29d580aba17b", expectedTo: QM_DM, functionSig: QM_REDEEM, kind: "per-request", note: "Over-limit buy paid with a CFO single-use delegation." },
  { project: "Quartermaster", publicSource: QM_GH, txHash: "0xcac996e82bba56d7eae4ba371657b5424bf558f010aff1ed974d3b7d0885f387", expectedTo: QM_DM, functionSig: QM_REDEEM, kind: "per-request", note: "G4: first-time visitor's sandbox payment." },
  { project: "Quartermaster", publicSource: QM_GH, txHash: "0x2dd48a3eb2ee6b87778f6362338c8d5e63879796ce52f0a1ea50cb9baf92adf9", expectedTo: QM_DM, functionSig: QM_REDEEM, kind: "per-request", note: "G4 re-run on the redesigned console." },

  // ---- SpendLeash (deposit + session caps; one on-chain pay() per API call, relayer-submitted) ----
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0x1d9cce7bb6f9c9e0ed60116c02008a224927785b269c052e44f08a7dd5387964", expectedTo: LEASH, functionSig: LEASH_PAY, kind: "per-request", note: "Agent pays API call 1 (first payment on the session: cold counters)." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0x19dc950917d269194c73b068a85790f7385d5344c71c2d9fdc874caf55533735", expectedTo: LEASH, functionSig: LEASH_PAY, kind: "per-request", note: "Agent pays API call 2." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0xfaab603c175fb29b5e03c8f883c00ce6895d8bad00f508d7aa82b05e697f8afb", expectedTo: LEASH, functionSig: LEASH_PAY, kind: "per-request", note: "Agent pays API call 3." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0x1173b87420336d7047ae1ffcb4006592ba58fe0bef197fb8b38027f88b9e574b", expectedTo: LEASH, functionSig: LEASH_PAY, kind: "per-request", note: "Agent pays API call 4 (reaches 0.20 daily cap)." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0xf526c98388911047e4b54e462b3a85319bc47aae891e80cfb4177cfb4d421a9f", expectedTo: LEASH, functionSig: LEASH_PAY, kind: "per-request", note: "x402 payment with ERC-1271 (Kernel smart account) signature, relayer settles 0.05 tUSD8." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0x3811e4382f09b686ff50d517968ceba77d335cd16b483ea2b97d904417912362", expectedTo: LEASH, functionSig: "deposit(uint256)", kind: "setup", note: "Owner deposits 1 tUSD8 (requires prior approve, not included)." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0x1b26acc31122d753792c1477e946cd066e6f21ec742a74edf74cc46e1e1e433b", expectedTo: LEASH, functionSig: "openSession(address,(uint96,uint96,uint96,uint40),address[])", kind: "setup", note: "Owner opens leash: 0.05/call, 0.20/day, 0.30 total, 2 h." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0x7584094b2e37ca8f0d4289d21cc1549e79248a7bb1fdf22947931d0998424dc6", expectedTo: LEASH, functionSig: "revoke(bytes32)", kind: "teardown", note: "Owner revokes the session (no funds move)." },
  { project: "SpendLeash", publicSource: LEASH_GH, txHash: "0xd114d1e316465058f3c659beb8339f2d2a41ae2013fd39b85f1147999aa236c4", expectedTo: ENTRYPOINT_V07, functionSig: "handleOps((address,uint256,bytes,bytes,bytes32,uint256,bytes32,bytes,bytes)[],address)", kind: "per-request", note: "ERC-4337 UserOperation: the smart account pays 0.05 tUSD8 itself via the bundler (gasUsed is the whole bundle tx)." },
];

const client = createPublicClient({ transport: http(RPC, { retryCount: 5, retryDelay: 1500, timeout: 30_000 }) });

async function retry<T>(fn: () => Promise<T>, tries = 5): Promise<T> {
  let last: unknown;
  for (let i = 0; i < tries; i++) {
    try { return await fn(); } catch (e) { last = e; await new Promise((r) => setTimeout(r, 2000 * (i + 1))); }
  }
  throw last;
}

const chainId = await retry(() => client.getChainId());
if (chainId !== 44005) throw new Error(`expected chain 44005, got ${chainId}`);

type Row = {
  project: string; publicSource: string; txHash: Hex; explorerUrl: string; gasUsed: number | null;
  function: string; selector: Hex; kind: Kind; note: string; confirmed: boolean; checks: string[];
  status?: "success" | "reverted"; to?: Address; blockNumber?: number; txType?: string; tUSD8Transfers?: number;
  label: "testnet-receipt";
};

const rows: Row[] = [];
for (const e of ENTRIES) {
  const selector = toFunctionSelector(`function ${e.functionSig}`);
  const row: Row = {
    project: e.project, publicSource: e.publicSource, txHash: e.txHash, explorerUrl: `${EXPLORER}/tx/${e.txHash}`,
    gasUsed: null, function: e.functionSig, selector, kind: e.kind, note: e.note, confirmed: false, checks: [],
    label: "testnet-receipt",
  };
  try {
    const [tx, rc] = await Promise.all([
      retry(() => client.getTransaction({ hash: e.txHash })),
      retry(() => client.getTransactionReceipt({ hash: e.txHash })),
    ]);
    row.gasUsed = Number(rc.gasUsed);
    row.status = rc.status;
    row.to = rc.to ? getAddress(rc.to) : undefined;
    row.blockNumber = Number(rc.blockNumber);
    row.txType = tx.type;
    row.tUSD8Transfers = rc.logs.filter((l) => getAddress(l.address) === TUSD8 && l.topics[0] === TRANSFER_TOPIC).length;
    const okTo = row.to === getAddress(e.expectedTo);
    const okSel = tx.input.slice(0, 10).toLowerCase() === selector.toLowerCase();
    const okStatus = rc.status === "success";
    const okMoves = e.kind !== "per-request" || row.tUSD8Transfers > 0;
    row.checks.push(`to==expected:${okTo}`, `selector==${selector}:${okSel}`, `status==success:${okStatus}`, `tUSD8 Transfer logs:${row.tUSD8Transfers}`);
    row.confirmed = okTo && okSel && okStatus && okMoves;
  } catch (err) {
    row.checks.push(`fetch failed: ${(err as Error).message.split("\n")[0]}`);
  }
  rows.push(row);
  console.log(`${row.confirmed ? "OK " : "BAD"} ${e.project.padEnd(13)} ${e.kind.padEnd(11)} gas=${row.gasUsed} ${e.txHash}`);
}

// ---- Parity check: public, unattributed tUSD8.transferWithAuthorization(v,r,s) receipts ----
// These are the same call the x402 `exact` facilitator makes; comparing their receipt gas with
// results/exact-fork.json validates that the anvil fork's gas accounting matches Aevum.
const twaAbi = parseAbi([
  "function transferWithAuthorization(address from,address to,uint256 value,uint256 validAfter,uint256 validBefore,bytes32 nonce,uint8 v,bytes32 r,bytes32 s)",
  "function balanceOf(address) view returns (uint256)",
]);
const TWA_SEL = "0xe3ee160e";
const PARITY_MAX = Number(process.env.PARITY_MAX ?? 24);
type ParityRow = {
  txHash: Hex; explorerUrl: string; blockNumber: number; gasUsed: number; facilitator: Address;
  payeeBalanceBefore: string | null; payerBalanceAfter: string | null; scenario: string;
};
const parity: ParityRow[] = [];
let parityError: string | undefined;
try {
  const url = `${EXPLORER}/api?module=account&action=txlist&address=${TUSD8}&sort=desc&page=1&offset=1000`;
  const res = await retry(async () => { const r = await fetch(url); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json() as Promise<{ result: Array<{ hash: Hex; input: string; txreceipt_status: string }> }>; });
  const candidates = res.result.filter((t) => t.input.startsWith(TWA_SEL) && t.txreceipt_status === "1").slice(0, PARITY_MAX);
  for (const c of candidates) {
    const [tx, rc] = await Promise.all([
      retry(() => client.getTransaction({ hash: c.hash })),
      retry(() => client.getTransactionReceipt({ hash: c.hash })),
    ]);
    if (rc.status !== "success" || getAddress(rc.to!) !== TUSD8) continue;
    const { args } = decodeFunctionData({ abi: twaAbi, data: tx.input });
    const [from, to] = args as unknown as [Address, Address];
    let before: bigint | null = null, after: bigint | null = null;
    try {
      before = await retry(() => client.readContract({ address: TUSD8, abi: twaAbi, functionName: "balanceOf", args: [to], blockNumber: rc.blockNumber - 1n }), 2);
      after = await retry(() => client.readContract({ address: TUSD8, abi: twaAbi, functionName: "balanceOf", args: [from], blockNumber: rc.blockNumber }), 2);
    } catch { /* RPC may not serve historical state */ }
    // A payee balance of 0 one block earlier is only a proxy for "slot was zero at tx start"
    // (another tx earlier in the same block could have touched it).
    const scenario = before === null ? "unclassified (no archive state)"
      : before === 0n ? (after === 0n ? "fresh payee + payer drained to zero" : "first payment to fresh payee")
      : after === 0n ? "payment draining payer to zero" : "subsequent payment to funded payee";
    parity.push({
      txHash: c.hash, explorerUrl: `${EXPLORER}/tx/${c.hash}`, blockNumber: Number(rc.blockNumber), gasUsed: Number(rc.gasUsed),
      facilitator: getAddress(tx.from), payeeBalanceBefore: before?.toString() ?? null, payerBalanceAfter: after?.toString() ?? null, scenario,
    });
  }
} catch (err) {
  parityError = (err as Error).message.split("\n")[0];
}

function summarize<T>(xs: T[], key: (x: T) => string, val: (x: T) => number) {
  const out: Record<string, { n: number; min: number; median: number; max: number }> = {};
  for (const k of [...new Set(xs.map(key))]) {
    const v = xs.filter((x) => key(x) === k).map(val).sort((a, b) => a - b);
    out[k] = { n: v.length, min: v[0], median: v.length % 2 ? v[(v.length - 1) / 2] : Math.round((v[v.length / 2 - 1] + v[v.length / 2]) / 2), max: v[v.length - 1] };
  }
  return out;
}

const confirmed = rows.filter((r) => r.confirmed && r.gasUsed !== null);
const out = {
  label: "testnet-receipt",
  description: "Receipt gasUsed of publicly documented payment transactions of other Aevum x402 projects (chain 44005), re-read from the public RPC.",
  method: {
    rpc: RPC, chainId, explorer: EXPLORER,
    calls: ["eth_getTransactionByHash", "eth_getTransactionReceipt", "eth_call (historical balanceOf, parity only)"],
    confirmation: "receipt exists; to == contract named by the source; calldata selector == keccak of the function signature in the project's public contract source (or the ERC-4337 EntryPoint / ERC-7710 DelegationManager standard ABI); status success; per-request txs must emit >=1 tUSD8 Transfer",
    caveat: "Different products: these txs include each project's own policy checks, fees and events. They are not the same workload as an x402 `exact` transfer or a channel voucher.",
  },
  perRequestSummary: summarize(confirmed.filter((r) => r.kind === "per-request"), (r) => `${r.project} · ${r.function.split("(")[0]}`, (r) => r.gasUsed!),
  rows,
  parityCheck: {
    purpose: "Validate fork-measured `exact` gas (results/exact-fork.json) against real Aevum receipts of the identical call.",
    source: `${EXPLORER}/api?module=account&action=txlist&address=${TUSD8} filtered to selector ${TWA_SEL}`,
    attribution: "Unattributed: submitters are whoever relays EIP-3009 transfers on tUSD8; not claimed to belong to any listed project.",
    error: parityError ?? null,
    summaryByScenario: summarize(parity, (p) => p.scenario, (p) => p.gasUsed),
    txs: parity,
  },
  generatedAt: new Date().toISOString(),
};

mkdirSync(join(HERE, "results"), { recursive: true });
writeFileSync(join(HERE, "results/onchain-baselines.json"), JSON.stringify(out, null, 2) + "\n");
console.log(JSON.stringify({ perRequestSummary: out.perRequestSummary, parity: out.parityCheck.summaryByScenario, parityError }, null, 2));
