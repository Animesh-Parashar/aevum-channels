/**
 * Aevum Channels — end-to-end x402 `batch-settlement` lifecycle on a LOCAL anvil fork of QDay Aevum.
 *
 * One command (from the repo root, after `pnpm install` + building x402-ts and `make build` for contracts):
 *
 *   cd scripts && pnpm install --ignore-workspace && pnpm lifecycle:fork
 *
 * The script starts `anvil --fork-url https://rpc-test.qday.info --hardfork shanghai --chain-id 440050 --port 8555`
 * itself (set ANVIL_RPC=http://127.0.0.1:8555 to reuse a running fork instead). Chain id 440050 (not 44005) so
 * nothing signed here can replay on the real testnet. Only anvil's public dev keys are used, and only on the fork.
 *
 * Roles (all in this one process, spec-conformant SELF-MANAGED server mode):
 *   - facilitator: x402Facilitator + batch-settlement facilitator scheme; viem wallet sends LEGACY (type 0) txs.
 *                  It only verifies and submits txs; it holds no voucher state.
 *   - resource server: Express + @x402/express + batch-settlement server scheme, FileChannelStorage under
 *                  scripts/.aevum-state/<run>/server, receiverAuthorizer = server-owned key, ChannelManager for
 *                  claim/settle/refund.
 *   - client: @x402/fetch + batch-settlement client scheme. payer = funded key, payerAuthorizer (voucher signer)
 *                  = separate agent key. Fresh random channel salt per run.
 *
 * Env: N_REQUESTS (default 200), N_BEFORE_RESTART (10), N_AFTER_RESTART (20), SETTLE_GAS_LIMIT (SDK default
 * 120000), ANVIL_RPC, KEEP_ANVIL=1.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, rmSync, mkdirSync, existsSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { performance } from "node:perf_hooks";
import type { AddressInfo } from "node:net";
import express from "express";
import {
  concat,
  createPublicClient,
  createWalletClient,
  defineChain,
  encodeAbiParameters,
  erc20Abi,
  getContractAddress,
  http,
  keccak256,
  parseAbi,
  toHex,
  type Hex,
  type TransactionReceipt,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { x402Facilitator } from "@x402/core/facilitator";
import type { FacilitatorClient } from "@x402/core/server";
import { paymentMiddleware, setSettlementOverrides, x402ResourceServer } from "@x402/express";
import { wrapFetchWithPayment, x402Client, decodePaymentResponseHeader } from "@x402/fetch";
import { decodePaymentRequiredHeader } from "@x402/core/http";
import { toClientEvmSigner, toFacilitatorEvmSigner } from "@x402/evm";
import {
  registerBatchSettlementDeployment,
  computeChannelId,
  batchSettlementABI,
} from "@x402/evm/batch-settlement";
import { BatchSettlementEvmScheme as FacilitatorScheme } from "@x402/evm/batch-settlement/facilitator";
import { BatchSettlementEvmScheme as ServerScheme } from "@x402/evm/batch-settlement/server";
import { FileChannelStorage } from "@x402/evm/batch-settlement/server/file-storage";
import { BatchSettlementEvmScheme as ClientScheme } from "@x402/evm/batch-settlement/client";
import { FileClientChannelStorage } from "@x402/evm/batch-settlement/client/file-storage";

// ----------------------------------------------------------------------------------------- config
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, "..");
const FORK_UPSTREAM = "https://rpc-test.qday.info";
const PORT = 8555;
const CHAIN_ID = 440050;
const NETWORK = `eip155:${CHAIN_ID}` as const;
const RPC = process.env.ANVIL_RPC ?? `http://127.0.0.1:${PORT}`;
const TUSD8 = "0x456569838f1d43009A91ebA4263147Afd7233483" as const;
/** tUSD8 owner on QDay testnet; holds ~1.1M tUSD8. Impersonated on the FORK ONLY to fund the payer. */
const TUSD8_WHALE = "0x94ef5dB164e7BBf4149e298c5588C035Ea8E9C05" as const;
const CREATE2_DEPLOYER = "0x4e59b44847b379578588920cA78FbF26c0B4956C" as const;
/** Same salt as contracts/script/DeployAevum.s.sol, so addresses match a real testnet deployment. */
const DEPLOY_SALT = keccak256(toHex("aevum-channels/x402-batch-settlement/v1"));

const N_REQUESTS = Number(process.env.N_REQUESTS ?? 200);
const N_BEFORE_RESTART = Number(process.env.N_BEFORE_RESTART ?? 10);
const N_AFTER_RESTART = Number(process.env.N_AFTER_RESTART ?? 20);
const SETTLE_GAS_LIMIT = process.env.SETTLE_GAS_LIMIT ? BigInt(process.env.SETTLE_GAS_LIMIT) : undefined;

const PRICE_MAX = 1_000n; // 0.001 tUSD8 (6 decimals)
const MIN_DEPOSIT = 1_000_000n; // 1 tUSD8
const PAYER_FUNDING = 10_000_000n; // 10 tUSD8
const WITHDRAW_DELAY = 900;

// anvil's public dev keys (fork only).
const KEYS = {
  deployer: "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
  facilitator: "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
  payer: "0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a",
  agent: "0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6",
  receiverAuthorizer: "0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a",
} as const;

const chain = defineChain({
  id: CHAIN_ID,
  name: "QDay Aevum (local fork)",
  nativeCurrency: { name: "QDAY", symbol: "QDAY", decimals: 18 },
  rpcUrls: { default: { http: [RPC] } },
});

// ----------------------------------------------------------------------------------------- helpers
const publicClient = createPublicClient({ chain, transport: http(RPC) });
const txLog: { label: string; hash: Hex }[] = [];

function walletFor(pk: Hex) {
  return createWalletClient({ account: privateKeyToAccount(pk), chain, transport: http(RPC) });
}

async function rpc<T>(method: string, params: unknown[]): Promise<T> {
  return publicClient.request({ method: method as never, params: params as never }) as Promise<T>;
}

async function startOrReuseAnvil(): Promise<ChildProcess | undefined> {
  if (process.env.ANVIL_RPC) return undefined;
  const foundryBin = join(process.env.HOME ?? "", ".config/.foundry/bin");
  const proc = spawn(
    "anvil",
    ["--fork-url", FORK_UPSTREAM, "--hardfork", "shanghai", "--chain-id", String(CHAIN_ID), "--port", String(PORT), "--silent"],
    { env: { ...process.env, PATH: `${process.env.PATH}:${foundryBin}` }, stdio: "inherit" },
  );
  for (let i = 0; i < 120; i++) {
    try {
      if ((await publicClient.getChainId()) === CHAIN_ID) return proc;
    } catch {
      /* not up yet */
    }
    await new Promise(r => setTimeout(r, 500));
  }
  proc.kill();
  throw new Error("anvil did not start");
}

function artifact(name: string): Hex {
  const path = join(REPO, "contracts/out", `${name}.sol`, `${name}.json`);
  if (!existsSync(path)) throw new Error(`missing ${path}: run \`make build\` at the repo root first`);
  return JSON.parse(readFileSync(path, "utf8")).bytecode.object as Hex;
}

async function create2Deploy(label: string, initCode: Hex): Promise<`0x${string}`> {
  const address = getContractAddress({ opcode: "CREATE2", from: CREATE2_DEPLOYER, salt: DEPLOY_SALT, bytecode: initCode });
  const existing = await publicClient.getCode({ address });
  if (existing && existing !== "0x") return address; // already deployed upstream (forked state)
  const hash = await walletFor(KEYS.deployer).sendTransaction({ to: CREATE2_DEPLOYER, data: concat([DEPLOY_SALT, initCode]), type: "legacy" });
  txLog.push({ label, hash });
  const receipt = await publicClient.waitForTransactionReceipt({ hash });
  if (receipt.status !== "success" || (await publicClient.getCode({ address })) === undefined) {
    throw new Error(`${label} deployment failed`);
  }
  return address;
}

const balanceOf = (who: `0x${string}`) =>
  publicClient.readContract({ address: TUSD8, abi: erc20Abi, functionName: "balanceOf", args: [who] });

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, idx)] * 100) / 100;
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`ASSERTION FAILED: ${msg}`);
}

/** Deterministic "actual usage" charge in [100, 1000] atomic units for request i. */
const chargeFor = (i: number) => 100n + BigInt((i * 7919) % 901);

// ----------------------------------------------------------------------------------------- main
async function main() {
  const anvil = await startOrReuseAnvil();
  const runId = `${Date.now()}`;
  const stateDir = join(HERE, ".aevum-state", runId);
  rmSync(stateDir, { recursive: true, force: true });
  mkdirSync(stateDir, { recursive: true });
  const summary: Record<string, unknown> = { network: NETWORK, rpc: RPC, forkOf: FORK_UPSTREAM, runId };

  try {
    // a) tUSD8 EIP-712 domain on chain id 440050
    const forkBlock = await publicClient.getBlockNumber();
    const onchainSep = await publicClient.readContract({
      address: TUSD8,
      abi: parseAbi(["function DOMAIN_SEPARATOR() view returns (bytes32)"]),
      functionName: "DOMAIN_SEPARATOR",
    });
    const domainSep = (chainId: number) =>
      keccak256(
        encodeAbiParameters(
          [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
          [
            keccak256(toHex("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)")),
            keccak256(toHex("tUSD8")),
            keccak256(toHex("2")),
            BigInt(chainId),
            TUSD8,
          ],
        ),
      );
    summary.tusd8Domain = {
      onchain: onchainSep,
      computedFor440050: domainSep(CHAIN_ID),
      computedFor44005: domainSep(44005),
      recomputesForForkChainId: onchainSep === domainSep(CHAIN_ID),
    };
    assert(onchainSep === domainSep(CHAIN_ID), "tUSD8 DOMAIN_SEPARATOR does not follow block.chainid on the fork");

    // b) deploy settlement + collector (CREATE2, Shanghai build) and fund accounts
    const settlement = await create2Deploy("deploy x402BatchSettlement", artifact("x402BatchSettlement"));
    const collector = await create2Deploy(
      "deploy ERC3009DepositCollector",
      concat([artifact("ERC3009DepositCollector"), encodeAbiParameters([{ type: "address" }], [settlement])]),
    );
    registerBatchSettlementDeployment(NETWORK, { settlement, erc3009DepositCollector: collector });

    const facilitatorAccount = privateKeyToAccount(KEYS.facilitator);
    const payer = privateKeyToAccount(KEYS.payer);
    const agent = privateKeyToAccount(KEYS.agent);
    const receiverAuthorizer = privateKeyToAccount(KEYS.receiverAuthorizer);
    const receiver = privateKeyToAccount(keccak256(toHex(`aevum-receiver-${runId}`))).address; // fresh, empty
    await rpc("anvil_setBalance", [facilitatorAccount.address, toHex(10n ** 21n)]);
    await rpc("anvil_impersonateAccount", [TUSD8_WHALE]);
    await rpc("anvil_setBalance", [TUSD8_WHALE, toHex(10n ** 20n)]);
    const whale = createWalletClient({ account: TUSD8_WHALE, chain, transport: http(RPC) });
    const fundHash = await whale.writeContract({
      address: TUSD8,
      abi: erc20Abi,
      functionName: "transfer",
      args: [payer.address, PAYER_FUNDING],
      type: "legacy",
      gasPrice: await publicClient.getGasPrice(),
    });
    txLog.push({ label: "fund payer (whale impersonation, fork only)", hash: fundHash });
    await publicClient.waitForTransactionReceipt({ hash: fundHash });
    await rpc("anvil_stopImpersonatingAccount", [TUSD8_WHALE]);
    const payerStart = await balanceOf(payer.address);

    // c1) in-process facilitator (legacy txs)
    const facilitatorWallet = walletFor(KEYS.facilitator);
    const facilitatorSigner = toFacilitatorEvmSigner({
      address: facilitatorAccount.address,
      readContract: args => publicClient.readContract(args as never),
      verifyTypedData: args => publicClient.verifyTypedData(args as never),
      writeContract: async args => {
        const hash = await facilitatorWallet.writeContract({ ...(args as object), type: "legacy" } as never);
        txLog.push({ label: `facilitator ${args.functionName}`, hash });
        return hash;
      },
      sendTransaction: async args => {
        const hash = await facilitatorWallet.sendTransaction({ ...args, type: "legacy" });
        txLog.push({ label: "facilitator sendTransaction", hash });
        return hash;
      },
      waitForTransactionReceipt: args => publicClient.waitForTransactionReceipt(args),
      getCode: args => publicClient.getCode(args),
    });
    const facilitator = new x402Facilitator().register(
      NETWORK,
      new FacilitatorScheme(facilitatorSigner, undefined, SETTLE_GAS_LIMIT ? { settleGasLimit: SETTLE_GAS_LIMIT } : undefined),
    );
    const facilitatorClient: FacilitatorClient = {
      verify: (p, r) => facilitator.verify(p, r),
      settle: (p, r) => facilitator.settle(p, r),
      getSupported: async () => facilitator.getSupported() as Awaited<ReturnType<FacilitatorClient["getSupported"]>>,
    };

    // c2) resource server (self-managed, file storage, server-owned receiverAuthorizer)
    const serverScheme = new ServerScheme(receiver, {
      receiverAuthorizerSigner: {
        address: receiverAuthorizer.address,
        signTypedData: msg => receiverAuthorizer.signTypedData(msg as never),
      },
      withdrawDelay: WITHDRAW_DELAY,
      storage: new FileChannelStorage({ directory: join(stateDir, "server") }),
    });
    const resourceServer = new x402ResourceServer(facilitatorClient).register(NETWORK, serverScheme);
    const manager = serverScheme.createChannelManager(facilitatorClient, NETWORK, TUSD8);
    let charged = 0n;
    let requestCounter = 0;
    const app = express();
    app.use(
      paymentMiddleware(
        {
          "GET /quote": {
            accepts: {
              scheme: "batch-settlement",
              network: NETWORK,
              payTo: receiver,
              price: { amount: PRICE_MAX.toString(), asset: TUSD8, extra: { name: "tUSD8", version: "2" } },
              extra: { minDeposit: MIN_DEPOSIT.toString() },
            },
            description: "Aevum quote (max 0.001 tUSD8, billed by usage)",
          },
        },
        resourceServer,
      ),
    );
    app.get("/quote", (_req, res) => {
      const amount = chargeFor(requestCounter++);
      setSettlementOverrides(res, { amount: amount.toString() });
      res.json({ quote: Number(amount) / 1e6, unit: "tUSD8" });
    });
    const httpServer = app.listen(0);
    await new Promise(r => httpServer.once("listening", r));
    const url = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}/quote`;

    // c3) client (payer funds, agent key signs vouchers)
    const salt = keccak256(toHex(`aevum-channel-${runId}`)); // fresh channel per run
    let http402 = 0;
    let corrective402 = 0; // 402s carrying the server's channel/voucher state (spec "Recovery After State Loss")
    const countingFetch: typeof fetch = async (input, init) => {
      const res = await fetch(input, init);
      if (res.status === 402) {
        http402++;
        const header = res.headers.get("PAYMENT-REQUIRED");
        const accepts = header ? decodePaymentRequiredHeader(header).accepts : [];
        if (accepts.some(a => (a.extra as Record<string, unknown> | undefined)?.voucherState)) corrective402++;
      }
      return res;
    };
    const makeClient = (dir: string, salt: Hex) => {
      const scheme = new ClientScheme(toClientEvmSigner(payer, publicClient), {
        voucherSigner: toClientEvmSigner(agent),
        storage: new FileClientChannelStorage({ directory: dir }),
        salt,
        depositPolicy: { depositMultiplier: Number(MIN_DEPOSIT / PRICE_MAX) },
      });
      const client = new x402Client();
      client.register("eip155:*", scheme);
      client.setSpendControls({ allowedAssets: [{ network: NETWORK, asset: TUSD8, maxAmountPerPayment: PRICE_MAX.toString() }] });
      return { scheme, pay: wrapFetchWithPayment(countingFetch, client) };
    };

    const latencies: number[] = [];
    let channelId: Hex | undefined;
    const doRequests = async (pay: typeof fetch, n: number, tag: string) => {
      for (let i = 0; i < n; i++) {
        const before = requestCounter;
        const t0 = performance.now();
        const res = await pay(url);
        const ms = performance.now() - t0;
        const body = await res.text();
        assert(res.status === 200, `${tag} request ${i}: HTTP ${res.status} ${body.slice(0, 300)}`);
        latencies.push(ms);
        charged += chargeFor(before);
        const header = res.headers.get("PAYMENT-RESPONSE") ?? res.headers.get("X-PAYMENT-RESPONSE");
        if (header) {
          const pr = decodePaymentResponseHeader(header) as { extra?: { channelState?: { channelId?: Hex } } };
          channelId ??= pr.extra?.channelState?.channelId;
        }
      }
    };

    const client1 = makeClient(join(stateDir, "client-1"), salt);
    // d) first request -> deposit, then vouchers
    const tStart = performance.now();
    await doRequests(client1.pay, N_REQUESTS, "phase1");
    const phase1Ms = performance.now() - tStart;
    const phase1Charged = charged;
    if (!channelId) {
      channelId = computeChannelId(
        client1.scheme.buildChannelConfig({
          scheme: "batch-settlement",
          network: NETWORK,
          asset: TUSD8,
          amount: PRICE_MAX.toString(),
          payTo: receiver,
          maxTimeoutSeconds: 300,
          extra: { receiverAuthorizer: receiverAuthorizer.address, withdrawDelay: WITHDRAW_DELAY },
        }),
        NETWORK,
      );
    }
    const chAfterDeposit = (await publicClient.readContract({
      address: settlement,
      abi: batchSettlementABI,
      functionName: "channels",
      args: [channelId],
    })) as readonly [bigint, bigint];
    assert(chAfterDeposit[0] === MIN_DEPOSIT, `channel balance after deposit ${chAfterDeposit[0]} != ${MIN_DEPOSIT}`);
    assert(chAfterDeposit[1] === 0n, "nothing should be claimed yet");

    // claim + settle via the server's channel manager
    const cs = await manager.claimAndSettle();
    const chAfterClaim = (await publicClient.readContract({
      address: settlement,
      abi: batchSettlementABI,
      functionName: "channels",
      args: [channelId],
    })) as readonly [bigint, bigint];
    const receiverAfterSettle = await balanceOf(receiver);
    assert(chAfterClaim[1] === phase1Charged, `totalClaimed ${chAfterClaim[1]} != charged ${phase1Charged}`);
    assert(receiverAfterSettle === phase1Charged, `receiver ${receiverAfterSettle} != charged ${phase1Charged}`);

    // more paid requests (unclaimed), then client restart with EMPTY local state, same keys + salt
    await doRequests(client1.pay, N_BEFORE_RESTART, "pre-restart");
    const http402BeforeRestart = http402;
    const corrective402BeforeRestart = corrective402;
    const client2 = makeClient(join(stateDir, "client-2-empty"), salt);
    await doRequests(client2.pay, N_AFTER_RESTART, "post-restart");
    const http402AfterRestart = http402 - http402BeforeRestart;
    const corrective402AfterRestart = corrective402 - corrective402BeforeRestart;

    // cooperative refund (client-initiated; server claims outstanding vouchers + signs Refund; facilitator relays)
    const payerBeforeRefund = await balanceOf(payer.address);
    const refund = await client2.scheme.refund(url, { fetch: countingFetch });
    assert(refund.success, `refund failed: ${JSON.stringify(refund)}`);
    const payerAfterRefund = await balanceOf(payer.address);
    const chAfterRefund = (await publicClient.readContract({
      address: settlement,
      abi: batchSettlementABI,
      functionName: "channels",
      args: [channelId],
    })) as readonly [bigint, bigint];
    const finalSettle = await manager.settle(); // sweep claims made during refund
    const payerEnd = await balanceOf(payer.address);
    const receiverEnd = await balanceOf(receiver);
    assert(receiverEnd === charged, `receiver final ${receiverEnd} != total charged ${charged}`);
    assert(payerStart - payerEnd === charged, `payer spent ${payerStart - payerEnd} != charged ${charged}`);
    assert(chAfterRefund[0] === chAfterRefund[1], "channel escrow not fully returned/claimed after refund");

    // Timed withdrawal on a SECOND, fresh channel (never re-deposit into the drained one).
    // The SDK has no client withdraw API; the agent key (payerAuthorizer) calls the contract directly.
    const salt2 = keccak256(toHex(`aevum-channel-${runId}-withdraw`));
    const client3 = makeClient(join(stateDir, "client-3-withdraw"), salt2);
    const channel1 = channelId;
    const mainLatencies = [...latencies];
    channelId = undefined;
    const chargedBeforeCh2 = charged;
    await doRequests(client3.pay, 5, "withdraw-channel");
    const channel2 = channelId as Hex | undefined;
    assert(channel2, "no channel id for withdraw channel");
    const ch2Charged = charged - chargedBeforeCh2;
    const ch2Config = client3.scheme.buildChannelConfig({
      scheme: "batch-settlement",
      network: NETWORK,
      asset: TUSD8,
      amount: PRICE_MAX.toString(),
      payTo: receiver,
      maxTimeoutSeconds: 300,
      extra: { receiverAuthorizer: receiverAuthorizer.address, withdrawDelay: WITHDRAW_DELAY },
    });
    assert(computeChannelId(ch2Config, NETWORK) === channel2, "channel 2 config/id mismatch");
    const contractConfig = { ...ch2Config, withdrawDelay: ch2Config.withdrawDelay } as never;
    const agentWallet = walletFor(KEYS.agent);
    const ch2Before = (await publicClient.readContract({
      address: settlement,
      abi: batchSettlementABI,
      functionName: "channels",
      args: [channel2],
    })) as readonly [bigint, bigint];
    const initHash = await agentWallet.writeContract({
      address: settlement,
      abi: batchSettlementABI,
      functionName: "initiateWithdraw",
      args: [contractConfig, ch2Before[0] - ch2Before[1]],
      type: "legacy",
    });
    txLog.push({ label: "agent initiateWithdraw (payerAuthorizer)", hash: initHash });
    await publicClient.waitForTransactionReceipt({ hash: initHash });
    // One more voucher while the withdrawal is pending. The self-managed server verifies EOA vouchers
    // locally while its mirrored onchain snapshot is younger than onchainStateTtlMs (default
    // clamp(withdrawDelay/3, 30s, 5min) = 300s here), so it may still accept it; that is safe only
    // because the server claims before withdrawDelay elapses. Recorded, not asserted.
    const pendingCounter = requestCounter;
    const pendingRes = await client3.pay(url);
    const rejectedStatus = pendingRes.status;
    await pendingRes.text();
    if (rejectedStatus === 200) charged += chargeFor(pendingCounter);
    const ch2ChargedFinal = charged - chargedBeforeCh2;
    // Server must claim before the delay elapses (ChannelManager always claims withdraw-pending channels).
    const cs2 = await manager.claimAndSettle();
    await rpc("evm_increaseTime", [WITHDRAW_DELAY + 1]);
    await rpc("evm_mine", []);
    const payerBeforeWithdraw = await balanceOf(payer.address);
    const finHash = await agentWallet.writeContract({
      address: settlement,
      abi: batchSettlementABI,
      functionName: "finalizeWithdraw",
      args: [contractConfig],
      type: "legacy",
    });
    txLog.push({ label: "agent finalizeWithdraw (funds -> payer)", hash: finHash });
    await publicClient.waitForTransactionReceipt({ hash: finHash });
    const withdrawnToPayer = (await balanceOf(payer.address)) - payerBeforeWithdraw;
    const ch2After = (await publicClient.readContract({
      address: settlement,
      abi: batchSettlementABI,
      functionName: "channels",
      args: [channel2],
    })) as readonly [bigint, bigint];
    assert(ch2After[1] === ch2ChargedFinal, `channel 2 totalClaimed ${ch2After[1]} != ${ch2ChargedFinal}`);
    assert(withdrawnToPayer === MIN_DEPOSIT - ch2ChargedFinal, `withdrawn ${withdrawnToPayer}`);
    const payerFinal = await balanceOf(payer.address);
    const receiverFinal = await balanceOf(receiver);
    assert(receiverFinal === charged, `receiver final ${receiverFinal} != total charged ${charged}`);
    assert(payerStart - payerFinal === charged, `payer net spend ${payerStart - payerFinal} != ${charged}`);

    httpServer.close();

    // e) receipts
    const receipts: Record<string, unknown>[] = [];
    for (const { label, hash } of txLog) {
      const r: TransactionReceipt = await publicClient.getTransactionReceipt({ hash });
      const tx = await publicClient.getTransaction({ hash });
      receipts.push({ label, hash, status: r.status, gasUsed: Number(r.gasUsed), gasLimit: Number(tx.gas), type: r.type });
    }
    const sorted = [...mainLatencies].sort((a, b) => a - b);
    Object.assign(summary, {
      forkBlock: Number(forkBlock),
      contracts: { settlement, collector, create2Salt: DEPLOY_SALT },
      accounts: {
        facilitator: facilitatorAccount.address,
        payer: payer.address,
        payerAuthorizerAgent: agent.address,
        receiverAuthorizer: receiverAuthorizer.address,
        receiver,
      },
      channelId: channel1,
      counts: {
        paidRequestsMainChannel: mainLatencies.length,
        paidRequestsAll: latencies.length,
        phase1: N_REQUESTS,
        beforeRestart: N_BEFORE_RESTART,
        afterRestart: N_AFTER_RESTART,
        http402Total: http402,
        http402AfterRestart,
        corrective402Total: corrective402,
        corrective402AfterRestart,
        claimBatches: cs.claims.length,
        vouchersClaimedInBatch: cs.claims.reduce((a, c) => a + c.vouchers, 0),
      },
      latencyMs: {
        p50: percentile(sorted, 50),
        p95: percentile(sorted, 95),
        max: Math.round(sorted[sorted.length - 1] * 100) / 100,
        scope: "main channel paid requests (incl. 402 probe round-trip); fetch->response, in-process",
        firstRequestIncludingDeposit: Math.round(latencies[0] * 100) / 100,
        phase1WallClockMs: Math.round(phase1Ms),
      },
      onchain: {
        afterDeposit: { balance: chAfterDeposit[0].toString(), totalClaimed: chAfterDeposit[1].toString() },
        afterClaimSettle: { balance: chAfterClaim[0].toString(), totalClaimed: chAfterClaim[1].toString() },
        afterRefund: { balance: chAfterRefund[0].toString(), totalClaimed: chAfterRefund[1].toString() },
      },
      amounts: {
        phase1Charged: phase1Charged.toString(),
        totalCharged: charged.toString(),
        refundedToPayer: (payerAfterRefund - payerBeforeRefund).toString(),
      },
      balances: {
        payerStart: payerStart.toString(),
        payerEnd: payerEnd.toString(),
        receiverAfterFirstSettle: receiverAfterSettle.toString(),
        receiverEnd: receiverEnd.toString(),
        payerFinalAfterWithdraw: payerFinal.toString(),
        receiverFinal: receiverFinal.toString(),
      },
      timedWithdrawal: {
        channelId: channel2,
        paidRequestsBeforeWithdraw: 5,
        chargedBeforeWithdraw: ch2Charged.toString(),
        chargedTotal: ch2ChargedFinal.toString(),
        voucherWhilePendingHttpStatus: rejectedStatus,
        claimedBeforeDelayElapsed: ch2After[1].toString(),
        withdrawnToPayer: withdrawnToPayer.toString(),
        onchainAfter: { balance: ch2After[0].toString(), totalClaimed: ch2After[1].toString() },
      },
      txs: {
        claim: cs.claims.map(c => c.transaction),
        settle: cs.settle?.transaction,
        refund: refund.transaction,
        finalSettle: finalSettle.transaction,
        withdrawChannel: {
          claim: cs2.claims.map(c => c.transaction),
          settle: cs2.settle?.transaction,
          initiateWithdraw: initHash,
          finalizeWithdraw: finHash,
        },
      },
      receipts,
      settleGasLimit: (SETTLE_GAS_LIMIT ?? 120_000n).toString(),
      stateDir: relative(HERE, stateDir),
      result: "PASS",
    });
    console.log(JSON.stringify(summary, null, 2));
  } finally {
    if (anvil && !process.env.KEEP_ANVIL) anvil.kill();
  }
}

main().then(
  () => process.exit(0),
  err => {
    console.error(err);
    process.exit(1);
  },
);

