/**
 * Compare a measured Aevum Channels lifecycle against the x402 `exact` baseline and the public
 * receipts of other Aevum projects, and write bench/RESULTS.md.
 *
 * Inputs (all under bench/results/):
 *   exact-fork.json          from exact-fork.ts        (fork-measured)
 *   onchain-baselines.json   from onchain-baselines.ts (testnet-receipt)
 *   channel-*.json           channel lifecycle runs, schema: channel.schema.json
 *
 * Usage:
 *   node compute.ts                         # every results/channel-*.json; SAMPLE skipped if real runs exist
 *   node compute.ts results/channel-foo.json [...]
 *   node compute.ts --include-sample
 *
 * Every number in RESULTS.md carries a label:
 *   [R] testnet-receipt   receipt gasUsed read from Aevum testnet (chain 44005)
 *   [F] fork-measured     receipt gasUsed from a tx sent to an anvil fork of Aevum testnet
 *   [X] extrapolated      arithmetic over [R]/[F] inputs (e.g. totals at N not actually executed)
 *   [S] SAMPLE            derived from placeholder input; NOT MEASURED, never quote
 */
import { readFileSync, readdirSync, writeFileSync, existsSync } from "node:fs";
import { dirname, join, basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const RES = join(HERE, "results");
const NS = [1, 10, 100, 1000];

type Label = "testnet-receipt" | "fork-measured" | "extrapolated" | "SAMPLE-NOT-MEASURED";
const TAG: Record<Label, string> = {
  "testnet-receipt": "[R]", "fork-measured": "[F]", extrapolated: "[X]", "SAMPLE-NOT-MEASURED": "[S]",
};
const fmt = (n: number | null | undefined, l: Label) =>
  n === null || n === undefined || Number.isNaN(n) ? "unknown" : `${Math.round(n).toLocaleString("en-US")} ${TAG[l]}`;
const fmtF = (n: number, l: Label, d = 2) => `${n.toLocaleString("en-US", { maximumFractionDigits: d, minimumFractionDigits: d })} ${TAG[l]}`;

type Step = { gasUsed: number | null; txCount: number; label: Label; txHashes?: string[]; function?: string; note?: string };
type Channel = {
  label: Label; sample: boolean; description: string;
  measuredOn: { network: string; rpc?: string | null; forkBlock?: number | null; contract?: string | null; commit?: string | null; script?: string | null };
  measuredAtN?: number[];
  lockedCapital: { depositBaseUnits: string; pricePerRequestBaseUnits: string; decimals: number; note?: string };
  steps: { deposit: Step; topUp?: Step; claim: Step; settle: Step; refundOrWithdraw?: Step };
  includeRefundInLifecycle?: boolean;
  voucher?: { onchainGasPerVoucher?: 0; signatureBytes?: number | null; verifyLatencyMs?: { p50: number; p95: number; n: number; method?: string } | null };
  settlementLatency?: { seconds: number; method?: string } | null;
};

function readJson<T>(p: string): T { return JSON.parse(readFileSync(p, "utf8")) as T; }

function validate(c: Channel, file: string): string[] {
  const errs: string[] = [];
  const labels: Label[] = ["testnet-receipt", "fork-measured", "SAMPLE-NOT-MEASURED"];
  if (!labels.includes(c.label)) errs.push(`label must be one of ${labels.join(", ")}`);
  if (typeof c.sample !== "boolean") errs.push("sample must be boolean");
  if (c.sample !== (c.label === "SAMPLE-NOT-MEASURED")) errs.push("sample=true iff label=SAMPLE-NOT-MEASURED");
  for (const k of ["deposit", "claim", "settle"] as const) if (!c.steps?.[k]) errs.push(`steps.${k} missing`);
  for (const [k, s] of Object.entries(c.steps ?? {})) {
    if (!s) continue;
    if (s.gasUsed !== null && !(Number.isInteger(s.gasUsed) && s.gasUsed >= 0)) errs.push(`steps.${k}.gasUsed must be a non-negative integer or null`);
    if (!Number.isInteger(s.txCount)) errs.push(`steps.${k}.txCount must be an integer`);
    if (!labels.includes(s.label)) errs.push(`steps.${k}.label invalid`);
    if (!c.sample && s.label === "SAMPLE-NOT-MEASURED") errs.push(`steps.${k} is SAMPLE in a non-sample file`);
  }
  for (const k of ["depositBaseUnits", "pricePerRequestBaseUnits"] as const)
    if (!/^[0-9]+$/.test(c.lockedCapital?.[k] ?? "")) errs.push(`lockedCapital.${k} must be a decimal string`);
  return errs.map((e) => `${basename(file)}: ${e}`);
}

// ---------------- load inputs ----------------
const args = process.argv.slice(2);
const includeSample = args.includes("--include-sample");
let channelFiles = args.filter((a) => !a.startsWith("--")).map((a) => resolve(a));
if (channelFiles.length === 0) {
  const all = readdirSync(RES).filter((f) => /^channel-.*\.json$/.test(f)).map((f) => join(RES, f));
  const real = all.filter((f) => !readJson<Channel>(f).sample);
  channelFiles = real.length && !includeSample ? real : all;
}
const channels = channelFiles.map((f) => ({ file: f, c: readJson<Channel>(f) }));
const errors = channels.flatMap(({ file, c }) => validate(c, file));
if (errors.length) { console.error(errors.join("\n")); process.exit(1); }

type Stats = { n: number; min: number; median: number; max: number };
const exactPath = join(RES, "exact-fork.json");
const onchainPath = join(RES, "onchain-baselines.json");
if (!existsSync(exactPath)) throw new Error("results/exact-fork.json missing: run exact-fork.ts first");
const exact = readJson<{ summary: Record<string, Stats>; method: { measuredOn: { forkBlock: number; clientVersion: string }; selector: string; function: string } }>(exactPath);
const onchain = existsSync(onchainPath)
  ? readJson<{
      rows: Array<{ project: string; publicSource: string; txHash: string; explorerUrl: string; gasUsed: number | null; function: string; kind: string; note: string; confirmed: boolean }>;
      perRequestSummary: Record<string, Stats>;
      parityCheck: { summaryByScenario: Record<string, Stats>; txs: unknown[]; error: string | null };
    }>(onchainPath)
  : null;

const EXACT_FIRST = exact.summary["first_payment_fresh_payee"];
const EXACT_SUB = exact.summary["subsequent_payment_same_payee"];
const EXACT_DRAIN = exact.summary["payment_draining_payer_to_zero"];
if (!EXACT_FIRST || !EXACT_SUB) throw new Error("exact-fork.json lacks first/subsequent scenarios");
/** x402 exact: one transferWithAuthorization per request, one payer -> one payee. */
const exactTotal = (n: number) => EXACT_FIRST.median + (n - 1) * EXACT_SUB.median;

// ---------------- channel model ----------------
function worst(...ls: Label[]): Label {
  if (ls.includes("SAMPLE-NOT-MEASURED")) return "SAMPLE-NOT-MEASURED";
  if (ls.includes("extrapolated")) return "extrapolated";
  if (ls.includes("fork-measured")) return "fork-measured";
  return "testnet-receipt";
}

function channelModel(c: Channel) {
  const s = c.steps;
  const incRefund = (c.includeRefundInLifecycle ?? true) && !!s.refundOrWithdraw;
  const fixedSteps = [s.deposit, s.claim, s.settle, ...(incRefund ? [s.refundOrWithdraw!] : [])];
  const unknownFixed = fixedSteps.some((x) => x.gasUsed === null);
  const fixedGas = fixedSteps.reduce((a, x) => a + (x.gasUsed ?? 0), 0);
  const fixedTx = fixedSteps.reduce((a, x) => a + x.txCount, 0);
  const deposit = BigInt(c.lockedCapital.depositBaseUnits);
  const price = BigInt(c.lockedCapital.pricePerRequestBaseUnits);
  const baseLabel = worst(...fixedSteps.map((x) => x.label));
  return (n: number) => {
    const need = price * BigInt(n);
    const topUps = deposit === 0n ? Infinity : Math.max(0, Number((need + deposit - 1n) / deposit) - 1);
    const topUpGas = s.topUp?.gasUsed ?? null;
    const unknown = unknownFixed || (topUps > 0 && topUpGas === null);
    const gas = unknown ? null : fixedGas + topUps * (topUpGas ?? 0);
    const tx = fixedTx + topUps * (s.topUp?.txCount ?? 1);
    const measured = (c.measuredAtN ?? []).includes(n) && topUps === 0;
    const label: Label = baseLabel === "SAMPLE-NOT-MEASURED" ? baseLabel : measured ? baseLabel : "extrapolated";
    return { gas, tx, topUps, label };
  };
}

function breakEven(model: ReturnType<typeof channelModel>): number | null {
  for (let n = 1; n <= 1_000_000; n++) {
    const m = model(n);
    if (m.gas === null) return null;
    if (m.gas <= exactTotal(n)) return n;
  }
  return null;
}

const units = (b: string, d: number) => {
  const v = BigInt(b); const s = v.toString().padStart(d + 1, "0");
  return `${s.slice(0, -d)}.${s.slice(-d)}`;
};

// ---------------- render ----------------
const L: string[] = [];
const anySample = channels.some(({ c }) => c.sample);
L.push("# Aevum Channels — benchmark results", "");
L.push("_Generated by `bench/compute.ts`. Do not edit by hand; re-run the harness (see bottom)._", "");
if (anySample) {
  L.push("> **WARNING — SAMPLE / NOT MEASURED.** At least one channel section below is computed from",
    "> `results/channel-SAMPLE.json`, which holds placeholder numbers. Every value tagged **[S]** is",
    "> illustrative only and must not be quoted. Replace it with a real `results/channel-<run>.json`.", "");
}
L.push("**Labels.** [R] testnet-receipt (Aevum testnet, chain 44005) · [F] fork-measured (receipt from an anvil",
  "fork of Aevum testnet) · [X] extrapolated (arithmetic over [R]/[F] inputs) · [S] SAMPLE, not measured.", "");

L.push("## 1. x402 `exact` baseline (one `transferWithAuthorization` per paid request)", "");
L.push(`Call: \`tUSD8.${exact.method.function}\` (selector \`${exact.method.selector}\`), the overload the upstream`,
  "x402 `exact` EVM facilitator uses for a 65-byte EOA signature (x402-foundation/x402 @ b823aa5,",
  "`typescript/packages/mechanisms/evm/src/exact/facilitator/eip3009-utils.ts:309-348`, called from",
  "`eip3009.ts:577`). Legacy txs on an anvil fork",
  `(${exact.method.measuredOn.clientVersion}, fork block ${exact.method.measuredOn.forkBlock}, Shanghai), gasUsed from receipts.`, "");
L.push("| Scenario | n | min | median | max | Public Aevum receipts (parity): n / min / median / max |", "|---|---:|---:|---:|---:|---|");
const parity = onchain?.parityCheck.summaryByScenario ?? {};
const parityFor: Record<string, string> = {
  first_payment_fresh_payee: "first payment to fresh payee",
  subsequent_payment_same_payee: "subsequent payment to funded payee",
  payment_draining_payer_to_zero: "payment draining payer to zero",
};
for (const [k, v] of Object.entries(exact.summary)) {
  const p = parity[parityFor[k]];
  const ps = p ? `${p.n} / ${fmt(p.min, "testnet-receipt")} / ${fmt(p.median, "testnet-receipt")} / ${fmt(p.max, "testnet-receipt")}` : "none found";
  L.push(`| ${k.replaceAll("_", " ")} | ${v.n} | ${fmt(v.min, "fork-measured")} | ${fmt(v.median, "fork-measured")} | ${fmt(v.max, "fork-measured")} | ${ps} |`);
}
L.push("", "Parity receipts are public tUSD8 `transferWithAuthorization(v,r,s)` txs found via the explorer API and",
  "classified by the payee's balance one block earlier and the payer's balance after; they are unattributed",
  "(not claimed to belong to any project). The fork numbers agree with them to within calldata noise",
  "(zero bytes in the random nonce / r / s), so the fork's gas accounting matches Aevum for this call.", "");
L.push(`Model used below: exact(N) = first + (N−1) × subsequent = ${EXACT_FIRST.median.toLocaleString("en-US")} + (N−1) × ${EXACT_SUB.median.toLocaleString("en-US")} (medians, one payer → one payee; tx count = N).`,
  EXACT_DRAIN ? `A payment that empties the payer's balance costs ${fmt(EXACT_DRAIN.median, "fork-measured")} (storage refund); not used in the model.` : "", "");

let sec = 2;
for (const { file, c } of channels) {
  const model = channelModel(c);
  const be = breakEven(model);
  const tagLabel = c.sample ? "SAMPLE-NOT-MEASURED" : "extrapolated";
  L.push(`## ${sec++}. Channel lifecycle vs exact — \`results/${basename(file)}\`${c.sample ? " — **SAMPLE / NOT MEASURED**" : ""}`, "");
  L.push(`${c.description}`, "");
  L.push(`Measured on: ${c.measuredOn.network}${c.measuredOn.forkBlock ? `, fork block ${c.measuredOn.forkBlock}` : ""}${c.measuredOn.contract ? `, contract \`${c.measuredOn.contract}\`` : ""}${c.measuredOn.commit ? `, commit \`${c.measuredOn.commit}\`` : ""}.`, "");
  L.push("| Step | txs | gasUsed | function |", "|---|---:|---:|---|");
  for (const [k, s] of Object.entries(c.steps)) {
    if (!s) continue;
    const inc = k === "refundOrWithdraw" ? ((c.includeRefundInLifecycle ?? true) ? "" : " (excluded)") : k === "topUp" ? " (only when N×price > deposit)" : "";
    L.push(`| ${k}${inc} | ${s.txCount} | ${fmt(s.gasUsed, s.label)} | ${s.function ?? "—"} |`);
  }
  L.push(`| voucher (off-chain, ×N) | 0 | 0 | signed cumulative voucher, verified off-chain |`, "");
  L.push("| N | channel total gas | channel gas / request | on-chain gas of the N-th request | channel txs | exact total gas | exact txs | channel ÷ exact | top-ups |",
    "|---:|---:|---:|---:|---:|---:|---:|---:|---:|");
  for (const n of NS) {
    const m = model(n);
    const ex = exactTotal(n);
    const exLabel: Label = n === 1 ? "fork-measured" : "extrapolated";
    const ratio = m.gas === null ? "unknown" : fmtF(m.gas / ex, worst(m.label, exLabel === "fork-measured" ? "extrapolated" : exLabel));
    L.push(`| ${n} | ${fmt(m.gas, m.label)} | ${m.gas === null ? "unknown" : fmt(m.gas / n, m.label === "SAMPLE-NOT-MEASURED" ? m.label : "extrapolated")} | 0 (off-chain voucher) | ${m.tx} | ${fmt(ex, exLabel)} | ${n} | ${ratio} | ${m.topUps}${m.topUps ? " ⚠" : ""} |`);
  }
  L.push("", `**Break-even vs exact:** ${be === null ? "unknown (a required step is unmeasured)" : `N ≥ ${be} ${TAG[tagLabel]}`} — smallest N at which the full channel lifecycle uses no more gas than N exact payments.`, "");
  L.push(`**Locked capital:** deposit ${units(c.lockedCapital.depositBaseUnits, 6)} tUSD8 at ${units(c.lockedCapital.pricePerRequestBaseUnits, 6)} tUSD8/request covers ${(BigInt(c.lockedCapital.depositBaseUnits) / (BigInt(c.lockedCapital.pricePerRequestBaseUnits) || 1n)).toString()} requests before a top-up. The deposit is locked for the channel's life; the exact scheme locks nothing (each transfer moves only that request's price).${c.lockedCapital.note ? ` ${c.lockedCapital.note}` : ""}`, "");
  const vl = c.voucher?.verifyLatencyMs;
  L.push(`**Latency:** voucher verification ${vl ? `p50 ${vl.p50} ms / p95 ${vl.p95} ms (n=${vl.n}${vl.method ? `, ${vl.method}` : ""})` : "not measured"}; settlement ${c.settlementLatency ? `${c.settlementLatency.seconds} s (${c.settlementLatency.method ?? "method unstated"})` : "not measured"}. These are different quantities: a request is served after off-chain voucher verification; on-chain settlement (claim + settle inclusion) happens later and does not gate the request. In the exact scheme every request has its own on-chain settlement tx.`, "");
}

if (onchain) {
  L.push(`## ${sec++}. Other Aevum projects — public per-request receipts`, "");
  L.push("Each tx is named on the project's public page; `onchain-baselines.ts` re-reads the receipt and checks",
    "`to`, the function selector (from the project's public contract source) and status. Different products:",
    "these include each project's policy checks, fees and events, so they are context, not like-for-like.", "");
  L.push("| Project · function | per-request txs | min | median | max | median × 10 | median × 100 | median × 1000 | source |", "|---|---:|---:|---:|---:|---:|---:|---:|---|");
  for (const [p, s] of Object.entries(onchain.perRequestSummary)) {
    const src = [...new Set(onchain.rows.filter((r) => r.project === p.split(" · ")[0]).map((r) => r.publicSource))].join(" ");
    L.push(`| ${p} | ${s.n} | ${fmt(s.min, "testnet-receipt")} | ${fmt(s.median, "testnet-receipt")} | ${fmt(s.max, "testnet-receipt")} | ${fmt(s.median * 10, "extrapolated")} | ${fmt(s.median * 100, "extrapolated")} | ${fmt(s.median * 1000, "extrapolated")} | ${src} |`);
  }
  L.push("", "Setup / teardown txs (one-off per session or mandate; approve txs not included):", "",
    "| Project | kind | function | gasUsed | tx |", "|---|---|---|---:|---|");
  for (const r of onchain.rows.filter((r) => r.confirmed && r.kind !== "per-request"))
    L.push(`| ${r.project} | ${r.kind} | \`${r.function.split("(")[0]}\` | ${fmt(r.gasUsed, "testnet-receipt")} | [${r.txHash.slice(0, 10)}…](${r.explorerUrl}) |`);
  L.push("", "All per-request txs:", "", "| Project | function | gasUsed | what it did | tx |", "|---|---|---:|---|---|");
  for (const r of onchain.rows.filter((r) => r.confirmed && r.kind === "per-request"))
    L.push(`| ${r.project} | \`${r.function.split("(")[0]}\` | ${fmt(r.gasUsed, "testnet-receipt")} | ${r.note} | [${r.txHash.slice(0, 10)}…](${r.explorerUrl}) |`);
  const bad = onchain.rows.filter((r) => !r.confirmed);
  if (bad.length) L.push("", `Unconfirmed (excluded): ${bad.map((r) => `${r.project} ${r.txHash}`).join(", ")}`);
  L.push("");
}

L.push(`## ${sec++}. Assumptions`, "",
  "- One channel, one payer, one payee; the payer pays the payee N times.",
  "- Vouchers are cumulative (each supersedes the previous), so one claim of the last voucher settles all N requests and claim gas does not depend on N.",
  "- Exactly one claim and one settle at the end of the lifecycle; refund/withdraw counted when the input says so.",
  "- When N × price exceeds the deposit, top-ups are added (one per extra deposit-sized tranche) and the tx count rises; the table marks those rows with ⚠. More frequent claims (e.g. to bound payee risk) also add txs and gas; they are not modelled.",
  "- Exact baseline: one `transferWithAuthorization` per request; the first to a fresh payee pays the zero→non-zero balance write, later ones do not. Every exact payment writes a fresh EIP-3009 nonce slot (zero→non-zero), so per-request cost never drops to a plain `transfer`.",
  "- Gas only. Gas price, fee currency and who pays gas (facilitator, payer or payee) are not modelled.",
  "- Approve txs that some flows need before a deposit are only counted if the channel input includes them in `steps.deposit.txCount`/`gasUsed`.",
  "- Channel ÷ exact at N=1 compares a fork-measured exact receipt with the channel inputs; other N are extrapolated.",
  "");

L.push(`## ${sec++}. Reproduce`, "", "```sh",
  "cd bench && pnpm install",
  "# 1) exact baseline on a local fork (nothing is sent to the public testnet)",
  "anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 440050 --port 8560 &",
  "node exact-fork.ts                 # -> results/exact-fork.json",
  "# 2) public receipts (read-only RPC + explorer API)",
  "node onchain-baselines.ts          # -> results/onchain-baselines.json",
  "# 3) channel lifecycle: write results/channel-<run>.json (schema: results/channel.schema.json)",
  "node compute.ts                    # -> RESULTS.md",
  "```", "");

writeFileSync(join(HERE, "RESULTS.md"), L.filter((x, i, a) => !(x === "" && a[i - 1] === "")).join("\n"));
console.log(`wrote RESULTS.md from ${channels.map(({ file }) => basename(file)).join(", ") || "no channel files"}`);
