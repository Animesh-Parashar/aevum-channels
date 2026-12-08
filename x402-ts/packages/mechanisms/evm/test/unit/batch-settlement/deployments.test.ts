import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MockedFunction } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { encodeAbiParameters, encodeEventTopics, getAddress, hashTypedData } from "viem";
import type { Log } from "viem";

vi.mock("../../../src/multicall", async importOriginal => {
  const actual = await importOriginal<typeof import("../../../src/multicall")>();
  return { ...actual, multicall: vi.fn() };
});

import { multicall } from "../../../src/multicall";
import {
  getBatchSettlementAddresses,
  registerBatchSettlementDeployment,
  unregisterBatchSettlementDeployment,
} from "../../../src/batch-settlement/deployments";
import * as clientBarrel from "../../../src/batch-settlement/client";
import * as serverBarrel from "../../../src/batch-settlement/server";
import * as facilitatorBarrel from "../../../src/batch-settlement/facilitator";
import * as rootBarrel from "../../../src/batch-settlement";
import {
  BATCH_SETTLEMENT_ADDRESS,
  ERC3009_DEPOSIT_COLLECTOR_ADDRESS,
  channelConfigTypes,
} from "../../../src/batch-settlement/constants";
import { batchSettlementABI } from "../../../src/batch-settlement/abi";
import {
  computeChannelId,
  getBatchSettlementEip712Domain,
  verifyEoaVoucherSignature,
} from "../../../src/batch-settlement/utils";
import { createBatchSettlementEIP3009DepositPayload } from "../../../src/batch-settlement/client/eip3009";
import { readChannelBalanceAndTotalClaimed } from "../../../src/batch-settlement/client/channel";
import { signVoucher } from "../../../src/batch-settlement/client/voucher";
import { BatchSettlementEvmScheme } from "../../../src/batch-settlement/facilitator/scheme";
import { readChannelState, findChannelEvents } from "../../../src/batch-settlement/facilitator/utils";
import { getEip3009DepositCollectorAddress } from "../../../src/batch-settlement/facilitator/deposit-eip3009";
import { claimedRowKeysFromLogs } from "../../../src/batch-settlement/attestation";
import type {
  AuthorizerSigner,
  BatchSettlementDepositPayload,
  ChannelConfig,
} from "../../../src/batch-settlement/types";
import type { ClientEvmSigner, FacilitatorEvmSigner } from "../../../src/signer";
import type { PaymentPayload, PaymentRequirements } from "@x402/core/types";

const mockedMulticall = multicall as unknown as MockedFunction<typeof multicall>;

const AEVUM = "eip155:440050";
const AEVUM_CHAIN_ID = 440050;
const OTHER = "eip155:84532";
const SETTLEMENT = getAddress("0x1000000000000000000000000000000000000a01");
const COLLECTOR = getAddress("0x1000000000000000000000000000000000000c02");
const CANONICAL_SETTLEMENT = getAddress(BATCH_SETTLEMENT_ADDRESS);
const CANONICAL_COLLECTOR = getAddress(ERC3009_DEPOSIT_COLLECTOR_ADDRESS);

const payerAccount = privateKeyToAccount(
  "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80",
);
const authorizerAccount = privateKeyToAccount(
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d",
);
const RECEIVER = getAddress("0x9876543210987654321098765432109876543210");
const ASSET = getAddress("0x4565000000000000000000000000000000003483");
const FACILITATOR = getAddress("0xFAC11174700123456789012345678901234aBCDe");
const TX = ("0x" + "ab".repeat(32)) as `0x${string}`;

const authorizer: AuthorizerSigner = {
  address: authorizerAccount.address,
  signTypedData: msg =>
    authorizerAccount.signTypedData(msg as Parameters<typeof authorizerAccount.signTypedData>[0]),
};

function config(): ChannelConfig {
  return {
    payer: payerAccount.address,
    payerAuthorizer: payerAccount.address,
    receiver: RECEIVER,
    receiverAuthorizer: authorizerAccount.address,
    token: ASSET,
    withdrawDelay: 900,
    salt: "0x0000000000000000000000000000000000000000000000000000000000000000",
  };
}

function requirements(network: string): PaymentRequirements {
  return {
    scheme: "batch-settlement",
    network,
    amount: "1000",
    asset: ASSET,
    payTo: RECEIVER,
    maxTimeoutSeconds: 3600,
    extra: {
      name: "tUSD8",
      version: "2",
      receiverAuthorizer: authorizerAccount.address,
      assetTransferMethod: "eip3009",
      withdrawDelay: 900,
    },
  } as PaymentRequirements;
}

function clientSigner(): ClientEvmSigner & { signTypedData: ReturnType<typeof vi.fn> } {
  return {
    address: payerAccount.address,
    signTypedData: vi.fn(msg =>
      payerAccount.signTypedData(msg as Parameters<typeof payerAccount.signTypedData>[0]),
    ),
    readContract: vi.fn().mockResolvedValue([10_000n, 0n]),
  } as unknown as ClientEvmSigner & { signTypedData: ReturnType<typeof vi.fn> };
}

function facilitatorSigner(logs: Log[] = []): FacilitatorEvmSigner {
  return {
    getAddresses: () => [FACILITATOR],
    readContract: vi.fn().mockImplementation(args => {
      if (args.functionName === "receivers") return Promise.resolve([2500n, 0n]);
      return Promise.resolve(undefined);
    }),
    verifyTypedData: vi.fn().mockResolvedValue(true),
    writeContract: vi.fn().mockResolvedValue(TX),
    sendTransaction: vi.fn(),
    waitForTransactionReceipt: vi.fn().mockResolvedValue({ status: "success", logs }),
    getCode: vi.fn().mockResolvedValue("0x"),
  };
}

function depositedLog(address: `0x${string}`, channelId: `0x${string}`, amount: bigint): Log {
  return {
    address,
    topics: encodeEventTopics({
      abi: batchSettlementABI,
      eventName: "Deposited",
      args: { channelId, sender: FACILITATOR },
    }),
    data: encodeAbiParameters([{ type: "uint128" }, { type: "uint128" }], [amount, amount]),
    blockHash: null,
    blockNumber: null,
    logIndex: null,
    transactionHash: null,
    transactionIndex: null,
    removed: false,
  } as Log;
}

function claimedLog(address: `0x${string}`, channelId: `0x${string}`, total: bigint): Log {
  return {
    address,
    topics: encodeEventTopics({
      abi: batchSettlementABI,
      eventName: "Claimed",
      args: { channelId, sender: FACILITATOR },
    }),
    data: encodeAbiParameters([{ type: "uint128" }, { type: "uint128" }], [total, total]),
    blockHash: null,
    blockNumber: null,
    logIndex: null,
    transactionHash: null,
    transactionIndex: null,
    removed: false,
  } as Log;
}

function channelIdWithSettlement(cfg: ChannelConfig, chainId: number, settlement: `0x${string}`) {
  return hashTypedData({
    domain: { name: "x402 Batch Settlement", version: "1", chainId, verifyingContract: settlement },
    types: channelConfigTypes,
    primaryType: "ChannelConfig",
    message: cfg,
  });
}

beforeEach(() => {
  mockedMulticall.mockReset();
});

afterEach(() => {
  unregisterBatchSettlementDeployment(AEVUM);
});

describe("batch-settlement deployment registry — unregistered chain (unchanged behaviour)", () => {
  it("returns the canonical addresses", () => {
    expect(getBatchSettlementAddresses(OTHER)).toEqual({
      settlement: CANONICAL_SETTLEMENT,
      erc3009DepositCollector: CANONICAL_COLLECTOR,
    });
    expect(getBatchSettlementAddresses(AEVUM_CHAIN_ID).settlement).toBe(CANONICAL_SETTLEMENT);
  });

  it("uses the canonical settlement address in the EIP-712 domain and channel id", () => {
    expect(getBatchSettlementEip712Domain(84532).verifyingContract).toBe(CANONICAL_SETTLEMENT);
    expect(computeChannelId(config(), OTHER)).toBe(
      channelIdWithSettlement(config(), 84532, CANONICAL_SETTLEMENT),
    );
  });

  it("signs the ERC-3009 authorization to the canonical collector", async () => {
    const signer = clientSigner();
    await createBatchSettlementEIP3009DepositPayload(
      signer,
      2,
      requirements(OTHER),
      config(),
      "10000",
      "1000",
    );
    const auth = signer.signTypedData.mock.calls.find(
      ([m]) => m.primaryType === "ReceiveWithAuthorization",
    )![0];
    expect(auth.message.to).toBe(CANONICAL_COLLECTOR);
    expect(getEip3009DepositCollectorAddress(OTHER)).toBe(CANONICAL_COLLECTOR);
  });
});

describe("batch-settlement deployment registry — registered chain", () => {
  beforeEach(() => {
    registerBatchSettlementDeployment(AEVUM, {
      settlement: SETTLEMENT.toLowerCase() as `0x${string}`,
      erc3009DepositCollector: COLLECTOR,
    });
  });

  it("is exported from every batch-settlement barrel and shares one registry", () => {
    for (const barrel of [rootBarrel, clientBarrel, serverBarrel, facilitatorBarrel]) {
      expect(barrel.registerBatchSettlementDeployment).toBe(registerBatchSettlementDeployment);
      expect(barrel.getBatchSettlementAddresses(AEVUM).settlement).toBe(SETTLEMENT);
    }
  });

  it("resolves by CAIP-2 network or chain id, checksummed, without affecting other chains", () => {
    expect(getBatchSettlementAddresses(AEVUM)).toEqual({
      settlement: SETTLEMENT,
      erc3009DepositCollector: COLLECTOR,
    });
    expect(getBatchSettlementAddresses(AEVUM_CHAIN_ID).settlement).toBe(SETTLEMENT);
    expect(getBatchSettlementAddresses(OTHER).settlement).toBe(CANONICAL_SETTLEMENT);
  });

  it("falls back to canonical after unregistering", () => {
    unregisterBatchSettlementDeployment(AEVUM_CHAIN_ID);
    expect(getBatchSettlementAddresses(AEVUM).settlement).toBe(CANONICAL_SETTLEMENT);
  });

  it("uses the registered settlement as EIP-712 verifyingContract and in the channel id", () => {
    expect(getBatchSettlementEip712Domain(AEVUM_CHAIN_ID).verifyingContract).toBe(SETTLEMENT);
    const id = computeChannelId(config(), AEVUM);
    expect(id).toBe(channelIdWithSettlement(config(), AEVUM_CHAIN_ID, SETTLEMENT));
    expect(id).not.toBe(channelIdWithSettlement(config(), AEVUM_CHAIN_ID, CANONICAL_SETTLEMENT));
  });

  it("client deposit: ERC-3009 `to` is the registered collector, voucher domain is the registered settlement", async () => {
    const signer = clientSigner();
    const result = await createBatchSettlementEIP3009DepositPayload(
      signer,
      2,
      requirements(AEVUM),
      config(),
      "10000",
      "1000",
    );
    const auth = signer.signTypedData.mock.calls.find(
      ([m]) => m.primaryType === "ReceiveWithAuthorization",
    )![0];
    expect(auth.message.to).toBe(COLLECTOR);
    const voucher = signer.signTypedData.mock.calls.find(([m]) => m.primaryType === "Voucher")![0];
    expect(voucher.domain.verifyingContract).toBe(SETTLEMENT);
    const payload = result.payload as unknown as BatchSettlementDepositPayload;
    expect(payload.voucher.channelId).toBe(computeChannelId(config(), AEVUM));
    // The server-side local verify accepts it under the same registered domain.
    const asVoucher = { type: "voucher", channelConfig: config(), voucher: payload.voucher };
    expect(await verifyEoaVoucherSignature(asVoucher as never, AEVUM)).toBe(true);
    // ...and rejects it when checked against the canonical domain.
    unregisterBatchSettlementDeployment(AEVUM);
    expect(await verifyEoaVoucherSignature(asVoucher as never, AEVUM)).toBe(false);
  });

  it("client recovery read targets the registered settlement", async () => {
    const signer = clientSigner();
    const id = computeChannelId(config(), AEVUM);
    await readChannelBalanceAndTotalClaimed(signer, id, AEVUM);
    expect(signer.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: SETTLEMENT, functionName: "channels", args: [id] }),
    );
  });

  it("facilitator reads (multicall) and event filters use the registered settlement", async () => {
    mockedMulticall.mockResolvedValueOnce([
      { status: "success", result: [1n, 0n] },
      { status: "success", result: [0n, 0n] },
      { status: "success", result: 0n },
    ]);
    const id = computeChannelId(config(), AEVUM);
    await readChannelState(facilitatorSigner(), id, AEVUM);
    const calls = mockedMulticall.mock.calls[0][1] as Array<{ address: string }>;
    expect(calls.map(c => c.address)).toEqual([SETTLEMENT, SETTLEMENT, SETTLEMENT]);

    const logs = [depositedLog(CANONICAL_SETTLEMENT, id, 5n), depositedLog(SETTLEMENT, id, 7n)];
    expect(findChannelEvents(logs, "Deposited", id, AEVUM).map(e => e.args.amount)).toEqual([7n]);
    expect(findChannelEvents(logs, "Deposited", id, OTHER).map(e => e.args.amount)).toEqual([5n]);

    const claimed = [claimedLog(CANONICAL_SETTLEMENT, id, 3n), claimedLog(SETTLEMENT, id, 4n)];
    expect([...claimedRowKeysFromLogs(claimed, AEVUM)]).toEqual([`${id.toLowerCase()}:4`]);
    expect([...claimedRowKeysFromLogs(claimed)]).toEqual([`${id.toLowerCase()}:3`]);
  });

  it("facilitator deposit: simulation, pre-state reads and tx go to the registered settlement with the registered collector", async () => {
    const cfg = config();
    const id = computeChannelId(cfg, AEVUM);
    const deposit = (await createBatchSettlementEIP3009DepositPayload(
      clientSigner(),
      2,
      requirements(AEVUM),
      cfg,
      "10000",
      "1000",
    )) as { payload: unknown };
    const signer = facilitatorSigner([depositedLog(SETTLEMENT, id, 10_000n)]);
    mockedMulticall.mockResolvedValue([
      { status: "success", result: [0n, 0n] },
      { status: "success", result: 1_000_000n },
      { status: "success", result: [0n, 0n] },
      { status: "success", result: 0n },
    ]);
    const scheme = new BatchSettlementEvmScheme(signer, authorizer);
    const payment = {
      x402Version: 2,
      accepted: { scheme: "batch-settlement", network: AEVUM },
      payload: deposit.payload,
    } as unknown as PaymentPayload;

    const verified = await scheme.verify(payment, requirements(AEVUM));
    expect(verified.isValid).toBe(true);
    const settled = await scheme.settle(payment, requirements(AEVUM));
    expect(settled.success).toBe(true);
    expect(settled.extra).toMatchObject({ channelState: { channelId: id, balance: "10000" } });

    const preStateTargets = (mockedMulticall.mock.calls[0][1] as Array<{ address: string }>).map(
      c => c.address,
    );
    expect(preStateTargets).toEqual([SETTLEMENT, ASSET, SETTLEMENT, SETTLEMENT]);
    expect(signer.readContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: SETTLEMENT, functionName: "deposit" }),
    );
    expect(signer.writeContract).toHaveBeenCalledWith(
      expect.objectContaining({ address: SETTLEMENT, functionName: "deposit" }),
    );
    const write = (signer.writeContract as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(write.args[2]).toBe(COLLECTOR);
    for (const [arg] of (signer.readContract as ReturnType<typeof vi.fn>).mock.calls) {
      expect(arg.address).not.toBe(CANONICAL_SETTLEMENT);
    }
  });

  it("facilitator claim and settle txs go to the registered settlement; settle gas limit is configurable", async () => {
    const cfg = config();
    const voucherSig = await signVoucher(
      { address: payerAccount.address, signTypedData: m => payerAccount.signTypedData(m as never) },
      computeChannelId(cfg, AEVUM),
      "1000",
      AEVUM,
    );
    const signer = facilitatorSigner();
    const scheme = new BatchSettlementEvmScheme(signer, authorizer, { settleGasLimit: 150_000n });
    const envelope = (payload: unknown) =>
      ({
        x402Version: 2,
        accepted: { scheme: "batch-settlement", network: AEVUM },
        payload,
      }) as unknown as PaymentPayload;

    const claim = await scheme.settle(
      envelope({
        type: "claim",
        claims: [
          {
            voucher: { channel: cfg, maxClaimableAmount: "1000" },
            signature: voucherSig.signature,
            totalClaimed: "1000",
          },
        ],
      }),
      requirements(AEVUM),
    );
    expect(claim.success).toBe(true);
    const settle = await scheme.settle(
      envelope({ type: "settle", receiver: RECEIVER, token: ASSET }),
      requirements(AEVUM),
    );
    expect(settle.success).toBe(true);

    const writes = (signer.writeContract as ReturnType<typeof vi.fn>).mock.calls.map(([a]) => a);
    expect(writes.map(w => [w.functionName, w.address])).toEqual([
      ["claimWithSignature", SETTLEMENT],
      ["settle", SETTLEMENT],
    ]);
    expect(writes[1].gas).toBe(150_000n);
    for (const [arg] of (signer.readContract as ReturnType<typeof vi.fn>).mock.calls) {
      expect(arg.address).toBe(SETTLEMENT);
    }
  });

  it("settle keeps the upstream 120k gas limit when not configured", async () => {
    const signer = facilitatorSigner();
    const scheme = new BatchSettlementEvmScheme(signer, authorizer);
    await scheme.settle(
      {
        x402Version: 2,
        accepted: { scheme: "batch-settlement", network: AEVUM },
        payload: { type: "settle", receiver: RECEIVER, token: ASSET },
      } as unknown as PaymentPayload,
      requirements(AEVUM),
    );
    expect((signer.writeContract as ReturnType<typeof vi.fn>).mock.calls[0][0].gas).toBe(120_000n);
  });
});
