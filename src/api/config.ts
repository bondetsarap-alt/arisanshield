/**
 * Map the backend's wire configuration into the SDK's SupportedChainConfig
 * and select the chain/token ArisanShield settles on (BSC + USDT).
 *
 * No contract address is hardcoded anywhere in this app: forwarder,
 * protocol adapter, verifying keys, fee keys and the USDT token address +
 * decimals all come from `GET /configuration/all` at runtime.
 */
import { hexToBytes, type Address } from "viem";
import type {
  SupportedChainConfig,
  TokenRegistry,
  UserPublicKeys,
} from "@anomaorg/anoma-app-sdk";
import type { WireChainConfig } from "./types";

export const BSC_CHAIN_ID = 56;
export const SETTLEMENT_TOKEN_SYMBOL = "USDT";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000" as Address;

function keyBytes(hex: string): Uint8Array<ArrayBuffer> {
  const clean = hex.startsWith("0x") ? hex : `0x${hex}`;
  return hexToBytes(clean as `0x${string}`) as Uint8Array<ArrayBuffer>;
}

export function toSupportedChainConfig(wire: WireChainConfig): SupportedChainConfig {
  const feePublicKeys: UserPublicKeys = {
    authorityPublicKey: keyBytes(wire.feeAuthorityPk),
    nullifierKeyCommitment: keyBytes(wire.feeNullifierKeyCommitment),
    discoveryPublicKey: keyBytes(wire.feeDiscoveryPk),
    encryptionPublicKey: keyBytes(wire.feeEncryptionPk),
  };
  const tokens: TokenRegistry[] = wire.tokens.map((t) => ({
    address: t.address,
    decimals: t.decimals,
    name: t.name,
    symbol: t.symbol,
    network: wire.chain,
    feeEnabled: t.feeEnabled,
    apy: t.apy ?? null,
    swapProviders: (t.swapProviders ?? []).filter(
      (p): p is "bebop" => p === "bebop",
    ),
  }));
  return {
    chainId: wire.chainId,
    enabled: wire.enabled,
    testnet: wire.testnet,
    protocolAdapterAddress: wire.protocolAdapterAddress,
    transferLogicVerifyingKey: wire.transferLogicVerifyingKey,
    forwarderAddress: wire.forwarderAddress,
    percentageFee: wire.percentageFee,
    baseFee: wire.baseFee ?? 0,
    resourceFee: wire.resourceFee ?? 0,
    genericCallForwarderAddress: wire.genericCallForwarderAddress ?? ZERO_ADDRESS,
    genericCallLogicVerifyingKey: wire.genericCallLogicVerifyingKey ?? "",
    network: wire.chain,
    tokens,
    feePublicKeys,
  };
}

export interface SettlementSelection {
  chain: SupportedChainConfig;
  token: TokenRegistry;
}

/**
 * Pick BSC (chainId 56) + USDT from a configuration response.
 * Throws a descriptive error listing what the backend actually offers —
 * never falls back to a guessed address.
 */
export function selectSettlement(
  configurations: WireChainConfig[],
  chainId = BSC_CHAIN_ID,
  symbol = SETTLEMENT_TOKEN_SYMBOL,
): SettlementSelection {
  const wire = configurations.find((c) => c.chainId === chainId && c.enabled);
  if (!wire) {
    const offered = configurations
      .map((c) => `${c.chain}(${c.chainId}${c.enabled ? "" : ",disabled"})`)
      .join(", ");
    throw new Error(
      `Backend configuration has no enabled chainId ${chainId}. Offered: ${offered || "none"}`,
    );
  }
  const chain = toSupportedChainConfig(wire);
  const token = chain.tokens.find(
    (t) => t.symbol.toUpperCase() === symbol.toUpperCase(),
  );
  if (!token) {
    const offered = chain.tokens.map((t) => t.symbol).join(", ");
    throw new Error(
      `Backend configuration for ${wire.chain} has no ${symbol} token. Offered: ${offered || "none"}`,
    );
  }
  return { chain, token };
}
