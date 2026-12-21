/**
 * Minimal HTTP clients for the public AnomaPay v2 backend and indexer.
 *
 * Both services are called by the official web app from the browser with no
 * API key or auth header (verified 21 Dec 2026: indexer answers from our
 * build VM; the backend is geo-blocked from that VM's egress region but
 * answers from Indonesia). This is an original implementation written
 * against the public wire format — see NOTICE.md for attribution.
 */
import type { Address, Hex } from "viem";
import type {
  ConfigurationResponse,
  FeeEstimateResponse,
  IndexerHealthResponse,
  IndexerTagsResponse,
  NullifyingTransactionsEntry,
  Permit2AllowanceResponse,
  SendTransactionResponse,
  TransactionResultResponse,
  WireIndexerResource,
} from "./types";
import type { EncryptedResource, FeeRequest, Parameters } from "@anomaorg/anoma-app-sdk";

export const DEFAULT_BACKEND_URL = "https://pay.v2.prod.heliax.app";
export const DEFAULT_INDEXER_URL = "https://galileo.v2.prod.heliax.app";

export type FetchFn = typeof fetch;

/**
 * Default fetch, invoked as a method of globalThis.
 *
 * Browsers throw "Failed to execute 'fetch' on 'Window': Illegal
 * invocation" when the bare global fetch is detached (stored in a field
 * or passed around) and later called with some other receiver — which
 * is exactly what `this.fetchFn(...)` did when the constructor default
 * was the unbound global. Calling through globalThis keeps the correct
 * receiver, and resolving it at call time lets tests stub it.
 */
const defaultFetch: FetchFn = (...args) => globalThis.fetch(...args);

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly body: unknown,
  ) {
    super(message);
    this.name = "ApiError";
  }
  /** True when the backend refused us for regional reasons (HTTP 451). */
  get geoBlocked(): boolean {
    return this.status === 451;
  }
}

const bigintReplacer = (_key: string, value: unknown) =>
  typeof value === "bigint" ? value.toString() : value;

abstract class HttpClient {
  protected readonly fetchFn: FetchFn;

  protected constructor(
    protected readonly baseUrl: string,
    fetchFn: FetchFn,
  ) {
    // Always invoke fetch with globalThis as receiver: an injected bare
    // `fetch` (or any window-bound function) throws Illegal invocation
    // when called as `this.fetchFn(...)`. Arrow-function mocks are
    // unaffected by the explicit receiver.
    this.fetchFn = ((input: RequestInfo | URL, init?: RequestInit) =>
      fetchFn.call(globalThis, input, init)) as FetchFn;
  }

  protected async request<T>(
    method: "GET" | "POST",
    path: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const res = await this.fetchFn(`${this.baseUrl}${path}`, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body, bigintReplacer) : undefined,
    });
    const text = await res.text();
    let parsed: unknown = text;
    try {
      parsed = JSON.parse(text);
    } catch {
      /* keep raw text */
    }
    if (!res.ok) {
      const detail =
        parsed && typeof parsed === "object" && "message" in parsed
          ? String((parsed as { message: unknown }).message)
          : text.slice(0, 200);
      throw new ApiError(`${method} ${path} failed: ${res.status} ${detail}`, res.status, parsed);
    }
    return parsed as T;
  }
}

/** Proving + submission backend (pay.v2.prod.heliax.app). */
export class BackendClient extends HttpClient {
  constructor(baseUrl = DEFAULT_BACKEND_URL, fetchFn: FetchFn = defaultFetch) {
    super(baseUrl.replace(/\/$/, ""), fetchFn);
  }

  /** Chain/token/fee configuration. All addresses come from here. */
  configuration(): Promise<ConfigurationResponse> {
    return this.request("GET", "/configuration/all");
  }

  /** Submit a Parameters payload for proving + onchain settlement. */
  sendTransaction(network: string, params: Parameters): Promise<SendTransactionResponse> {
    return this.request("POST", `/transactions/${encodeURIComponent(network)}`, params);
  }

  transactionResult(requestId: string): Promise<TransactionResultResponse> {
    return this.request("GET", `/transactions/${encodeURIComponent(requestId)}`);
  }

  estimateFee(network: string, req: FeeRequest): Promise<FeeEstimateResponse> {
    return this.request(
      "POST",
      `/transactions/${encodeURIComponent(network)}/estimate-fee`,
      req,
    );
  }

  permit2Allowance(
    network: string,
    owner: Address,
    token: Address,
  ): Promise<Permit2AllowanceResponse> {
    return this.request(
      "GET",
      `/tokens/${encodeURIComponent(network)}/${owner}/permit2/${token}/allowance`,
    );
  }

  /**
   * Poll until the transaction completes or fails. Proving takes a while,
   * so the default budget is generous; `sleep` is injectable for tests.
   */
  async waitForTransaction(
    requestId: string,
    opts: {
      timeoutMs?: number;
      intervalMs?: number;
      onStatus?: (status: string) => void;
      sleep?: (ms: number) => Promise<void>;
    } = {},
  ): Promise<TransactionResultResponse> {
    const timeoutMs = opts.timeoutMs ?? 5 * 60_000;
    const intervalMs = opts.intervalMs ?? 3_000;
    const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const result = await this.transactionResult(requestId);
      opts.onStatus?.(result.status);
      if (result.status === "completed") return result;
      if (result.status === "failed") {
        throw new Error(
          `Backend transaction ${requestId} failed: ${result.error ?? "unknown reason"}`,
        );
      }
      if (Date.now() + intervalMs > deadline) {
        throw new Error(
          `Backend transaction ${requestId} still "${result.status}" after ${timeoutMs}ms — check status again later, do not resubmit blindly.`,
        );
      }
      await sleep(intervalMs);
    }
  }
}

/** Resource indexer (galileo.v2.prod.heliax.app). */
export class IndexerClient extends HttpClient {
  constructor(baseUrl = DEFAULT_INDEXER_URL, fetchFn: FetchFn = defaultFetch) {
    super(baseUrl.replace(/\/$/, ""), fetchFn);
  }

  health(): Promise<IndexerHealthResponse> {
    return this.request("GET", "/health");
  }

  /**
   * Register a discovery keypair so the indexer can route incoming
   * resources to this Pay Address. Note the trust boundary: the indexer
   * holds the discovery secret key (metadata), amounts stay encrypted.
   */
  addDiscoveryKey(publicKeyHex: Hex, secretKeyHex: Hex): Promise<{ status: string }> {
    return this.request("POST", "/add_key", {
      public_key: publicKeyHex,
      secret_key: secretKeyHex,
    });
  }

  /** Encrypted resources routed to this discovery key. */
  async resourcesForDiscoveryKey(secretKeyHex: Hex): Promise<WireIndexerResource[]> {
    const res = await this.request<IndexerTagsResponse>("GET", "/tags", undefined, {
      "x-discovery-key": secretKeyHex,
    });
    return res.resources ?? [];
  }

  /** Which of these nullifier tags have already been consumed onchain. */
  nullifyingTransactions(
    nullifiers: string[],
  ): Promise<NullifyingTransactionsEntry[]> {
    return this.request("POST", "/nullifying-transactions", { nullifiers });
  }
}

/**
 * Map one wire indexer item into the SDK's EncryptedResource shape.
 * Defensive about field spellings (see types.ts note).
 */
export function toEncryptedResource(
  item: WireIndexerResource,
  defaultChainId: number,
): EncryptedResource | undefined {
  const payload = item.resource_payload?.blob ?? item.payload ?? item.blob;
  if (!payload) return undefined;
  return {
    payload,
    transactionHash: item.transaction_hash ?? item.transactionHash ?? "",
    transactionTimestamp:
      item.transaction_timestamp ?? item.transactionTimestamp ?? item.timestamp ?? 0,
    chainId: item.chain_id ?? item.chainId ?? defaultChainId,
  };
}
