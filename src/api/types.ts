/**
 * Wire types for the public AnomaPay production backend + indexer (v2).
 *
 * The endpoint shapes follow the public reference in
 * github.com/anoma/anoma-app-sdk (branch `feat/balance-refactoring`,
 * `src/api/`, Apache-2.0 — see NOTICE.md) adjusted to the v2 production
 * hosts observed in the public anomapay.app bundle: paths carry no
 * `/api/v1` prefix and the indexer takes the discovery key as a header.
 * This file is an original implementation for ArisanShield, not a copy.
 */
import type { Address, Hex } from "viem";

/** One token entry inside a chain configuration, as served by the backend. */
export interface WireToken {
  symbol: string;
  name: string;
  decimals: number;
  address: Address;
  feeEnabled: boolean;
  swapProviders?: string[];
  kind?: string;
  apy?: number | null;
}

/** One chain entry of `GET /configuration/all`. Extra fields are tolerated. */
export interface WireChainConfig {
  chain: string;
  chainId: number;
  caip2ChainId?: string;
  enabled: boolean;
  testnet: boolean;
  protocolAdapterAddress: Address;
  trivialLogicVerifyingKey?: string;
  transferLogicVerifyingKey: string;
  forwarderAddress: Address;
  percentageFee: number;
  baseFee?: number;
  resourceFee?: number;
  feeDiscoveryPk: string;
  feeEncryptionPk: string;
  feeAuthorityPk: string;
  feeNullifierKeyCommitment: string;
  genericCallForwarderAddress?: Address;
  genericCallLogicVerifyingKey?: string;
  tokens: WireToken[];
}

export interface ConfigurationResponse {
  configurations: WireChainConfig[];
}

export type TransactionStatus =
  | "pending"
  | "validating"
  | "proofGeneration"
  | "broadcast"
  | "completed"
  | "failed";

export interface SendTransactionResponse {
  requestId: string;
}

export interface TransactionResultResponse {
  requestId: string;
  status: TransactionStatus;
  transactionHash?: Hex | null;
  error?: string | null;
}

export interface FeeEstimateResponse {
  baseFee: string;
  percentageFee: string;
  token: Address;
}

export interface Permit2AllowanceResponse {
  erc20Allowance: string;
}

/** Indexer `GET /health`. */
export interface IndexerHealthResponse {
  status: string;
  version: string;
  indexed_chains?: { chain_id: number; last_block: number }[];
  indexing_progress?: { chain_id: number; block_height: number }[];
}

/**
 * One encrypted resource from indexer `GET /tags`. The v2 item shape is
 * parsed defensively in the client because only the empty-list response
 * could be observed from our build environment.
 */
export interface WireIndexerResource {
  resource_payload?: { blob: Hex; id?: string };
  payload?: Hex;
  blob?: Hex;
  transaction_hash?: string;
  transactionHash?: string;
  timestamp?: number;
  transaction_timestamp?: number;
  transactionTimestamp?: number;
  chain_id?: number;
  chainId?: number;
}

export interface IndexerTagsResponse {
  resources: WireIndexerResource[];
}

export interface NullifyingTransactionsEntry {
  chain_id: number;
  contract_address: Address;
  nullifiers: { timestamp: number; tag: Hex; transaction_hash: string }[];
}
