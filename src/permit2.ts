/**
 * Permit2 signature-transfer signing for mint (deposit) transactions.
 *
 * The AnomaPay forwarder pulls the depositor's ERC-20 via Uniswap Permit2
 * `permitWitnessTransferFrom`, with the transaction's action-tree root as
 * the witness — so the signature authorizes exactly this shielded deposit
 * and nothing else. The SDK takes the resulting {deadline, nonce,
 * signature}; producing the signature is the app's job (viem/wallet).
 */
import {
  encodeFunctionData,
  erc20Abi,
  type Address,
  type Hex,
} from "viem";
import type { Permit2Data } from "@anomaorg/anoma-app-sdk";

/** Canonical Permit2 deployment (same address on BSC and most EVM chains). */
export const PERMIT2_ADDRESS: Address =
  "0x000000000022D473030F116dDEE9F6B43aC78BA3";

/** Minimal wallet surface the payment adapter needs. */
export interface EvmWallet {
  address: Address;
  /** EIP-712 signTypedData; returns the 65-byte signature hex. */
  signTypedData(typedData: Permit2TypedData): Promise<Hex>;
  /** Send a plain transaction (used for the one-time ERC-20 approval). */
  sendTransaction(tx: { to: Address; data: Hex }): Promise<Hex>;
}

export interface Permit2TypedData {
  domain: {
    name: "Permit2";
    chainId: number;
    verifyingContract: Address;
  };
  types: Record<string, { name: string; type: string }[]>;
  primaryType: "PermitWitnessTransferFrom";
  message: {
    permitted: { token: Address; amount: bigint };
    spender: Address;
    nonce: bigint;
    deadline: bigint;
    witness: { actionTreeRoot: Hex };
  };
}

export function buildPermit2TypedData(input: {
  chainId: number;
  token: Address;
  amount: bigint;
  spender: Address; // the AnomaPay forwarder from backend configuration
  nonce: bigint;
  deadlineSeconds: number;
  actionTreeRoot: Hex;
}): Permit2TypedData {
  return {
    domain: {
      name: "Permit2",
      chainId: input.chainId,
      verifyingContract: PERMIT2_ADDRESS,
    },
    types: {
      PermitWitnessTransferFrom: [
        { name: "permitted", type: "TokenPermissions" },
        { name: "spender", type: "address" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
        { name: "witness", type: "Witness" },
      ],
      TokenPermissions: [
        { name: "token", type: "address" },
        { name: "amount", type: "uint256" },
      ],
      Witness: [{ name: "actionTreeRoot", type: "bytes32" }],
    },
    primaryType: "PermitWitnessTransferFrom",
    message: {
      permitted: { token: input.token, amount: input.amount },
      spender: input.spender,
      nonce: input.nonce,
      deadline: BigInt(input.deadlineSeconds),
      witness: { actionTreeRoot: input.actionTreeRoot },
    },
  };
}

/** Random unordered Permit2 nonce (bitmap-based, any uint256 works once). */
export function randomPermit2Nonce(): bigint {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return BigInt(
    "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join(""),
  );
}

export async function signPermit2(
  wallet: EvmWallet,
  input: Parameters<typeof buildPermit2TypedData>[0],
): Promise<Permit2Data> {
  const signature = await wallet.signTypedData(buildPermit2TypedData(input));
  return {
    deadline: input.deadlineSeconds,
    nonce: input.nonce.toString(),
    signature,
  };
}

/** ERC-20 `approve(Permit2, amount)` calldata — exact amount, never unlimited. */
export function approvePermit2Calldata(amount: bigint): Hex {
  return encodeFunctionData({
    abi: erc20Abi,
    functionName: "approve",
    args: [PERMIT2_ADDRESS, amount],
  });
}

interface Eip1193Provider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

/**
 * EvmWallet over an injected browser wallet (window.ethereum).
 * The user signs in their own wallet; this app never sees a private key.
 */
export function injectedWallet(provider: Eip1193Provider, address: Address): EvmWallet {
  return {
    address,
    async signTypedData(typedData) {
      const payload = JSON.stringify(typedData, (_k, v) =>
        typeof v === "bigint" ? v.toString() : v,
      );
      return (await provider.request({
        method: "eth_signTypedData_v4",
        params: [address, payload],
      })) as Hex;
    },
    async sendTransaction(tx) {
      return (await provider.request({
        method: "eth_sendTransaction",
        params: [{ from: address, to: tx.to, data: tx.data }],
      })) as Hex;
    },
  };
}

export async function connectInjectedWallet(): Promise<EvmWallet> {
  const provider = (globalThis as { ethereum?: Eip1193Provider }).ethereum;
  if (!provider) {
    throw new Error(
      "No injected EVM wallet found. Open this page in a wallet browser (e.g. MetaMask / Binance Wallet) to mint or burn.",
    );
  }
  const accounts = (await provider.request({
    method: "eth_requestAccounts",
  })) as Address[];
  if (!accounts?.[0]) throw new Error("Wallet returned no account");
  return injectedWallet(provider, accounts[0]);
}
