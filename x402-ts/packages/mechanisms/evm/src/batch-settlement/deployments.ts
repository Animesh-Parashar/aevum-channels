import { getAddress } from "viem";
import { BATCH_SETTLEMENT_ADDRESS, ERC3009_DEPOSIT_COLLECTOR_ADDRESS } from "./constants";
import { getEvmChainId } from "../utils";

/**
 * Contract addresses of one batch-settlement deployment.
 *
 * The collector is bound to its settlement contract at construction time, so both
 * addresses must come from the same deployment.
 */
export type BatchSettlementDeployment = {
  settlement: `0x${string}`;
  erc3009DepositCollector: `0x${string}`;
};

const CANONICAL_DEPLOYMENT: BatchSettlementDeployment = {
  settlement: getAddress(BATCH_SETTLEMENT_ADDRESS),
  erc3009DepositCollector: getAddress(ERC3009_DEPOSIT_COLLECTOR_ADDRESS),
};

// Kept on globalThis so every bundle entry (each subpath export is a separate CJS
// bundle) and both ESM and CJS copies of this package share one registry.
const REGISTRY_KEY = Symbol.for("@x402/evm/batch-settlement/deployments");
const registry: Map<number, BatchSettlementDeployment> = ((globalThis as Record<symbol, unknown>)[
  REGISTRY_KEY
] ??= new Map()) as Map<number, BatchSettlementDeployment>;

const toChainId = (networkOrChainId: string | number): number =>
  typeof networkOrChainId === "number" ? networkOrChainId : getEvmChainId(networkOrChainId);

/**
 * Registers a non-canonical batch-settlement deployment for one chain, e.g. a chain
 * where the canonical CREATE2 addresses cannot be deployed. Every EIP-712 domain,
 * channel id, ERC-3009 deposit target, contract read and transaction for that chain
 * then uses these addresses. Chains without a registration keep the canonical ones.
 *
 * Register once at startup, in every process (client, server, facilitator), before
 * any payment is built or verified.
 *
 * @param networkOrChainId - CAIP-2 network identifier or numeric EVM chain id.
 * @param deployment - Settlement and ERC-3009 deposit collector addresses.
 */
export function registerBatchSettlementDeployment(
  networkOrChainId: string | number,
  deployment: BatchSettlementDeployment,
): void {
  registry.set(toChainId(networkOrChainId), {
    settlement: getAddress(deployment.settlement),
    erc3009DepositCollector: getAddress(deployment.erc3009DepositCollector),
  });
}

/**
 * Removes a registration made with {@link registerBatchSettlementDeployment}.
 *
 * @param networkOrChainId - CAIP-2 network identifier or numeric EVM chain id.
 */
export function unregisterBatchSettlementDeployment(networkOrChainId: string | number): void {
  registry.delete(toChainId(networkOrChainId));
}

/**
 * Returns the batch-settlement addresses for a chain: the registered deployment if
 * any, else the canonical CREATE2 addresses.
 *
 * @param networkOrChainId - CAIP-2 network identifier or numeric EVM chain id.
 * @returns Checksummed settlement and ERC-3009 deposit collector addresses.
 */
export function getBatchSettlementAddresses(
  networkOrChainId: string | number,
): BatchSettlementDeployment {
  return registry.get(toChainId(networkOrChainId)) ?? CANONICAL_DEPLOYMENT;
}
