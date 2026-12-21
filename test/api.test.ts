import { describe, it, expect } from "vitest";
import { createIdentity } from "../src/identity";
import {
  HeliaxBackendAdapter,
  ResilientPaymentAdapter,
  usdtToBaseUnits,
} from "../src/payment";
import { BackendClient, IndexerClient, toEncryptedResource } from "../src/api/client";
import { selectSettlement } from "../src/api/config";
import type { WireChainConfig } from "../src/api/types";
import {
  approvePermit2Calldata,
  buildPermit2TypedData,
  PERMIT2_ADDRESS,
  type EvmWallet,
} from "../src/permit2";
import type { Address, Hex } from "viem";

// Test fixture shaped like the production /configuration/all response
// (field spellings observed live 21 Dec 2026). Addresses are synthetic.
const pk33 = "02" + "11".repeat(32);
const pk32 = "22".repeat(32);
const BSC_FORWARDER = "0x1111111111111111111111111111111111111111" as Address;
const BSC_USDT = "0x2222222222222222222222222222222222222222" as Address;

function chainFixture(overrides: Partial<WireChainConfig>): WireChainConfig {
  return {
    chain: "bsc",
    chainId: 56,
    caip2ChainId: "eip155:56",
    enabled: true,
    testnet: false,
    protocolAdapterAddress: "0x3333333333333333333333333333333333333333",
    trivialLogicVerifyingKey: "ab".repeat(32),
    transferLogicVerifyingKey: "cd".repeat(32),
    forwarderAddress: BSC_FORWARDER,
    percentageFee: 0,
    feeDiscoveryPk: pk33,
    feeEncryptionPk: pk33,
    feeAuthorityPk: pk33,
    feeNullifierKeyCommitment: pk32,
    genericCallForwarderAddress: "0x4444444444444444444444444444444444444444",
    genericCallLogicVerifyingKey: "ef".repeat(32),
    tokens: [
      {
        symbol: "USDT",
        name: "Tether USD",
        decimals: 18,
        address: BSC_USDT,
        feeEnabled: true,
        swapProviders: ["bebop", "fynd"],
        kind: "token",
      },
    ],
    ...overrides,
  };
}

const CONFIG = {
  configurations: [
    chainFixture({ chain: "ethereum", chainId: 1, caip2ChainId: "eip155:1" }),
    chainFixture({}),
  ],
};

type Route = { status?: number; body: unknown };
function mockFetch(routes: Record<string, Route>, calls: string[] = []) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push(`${method} ${url} ${init?.body ?? ""}`);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) return new Response("not found", { status: 404 });
    const route = routes[key];
    return new Response(JSON.stringify(route.body), {
      status: route.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as typeof fetch;
}

describe("backend configuration mapping", () => {
  it("selects BSC + USDT with 18 decimals and maps fee keys", () => {
    const { chain, token } = selectSettlement(CONFIG.configurations);
    expect(chain.chainId).toBe(56);
    expect(chain.network).toBe("bsc");
    expect(chain.forwarderAddress).toBe(BSC_FORWARDER);
    expect(token.address).toBe(BSC_USDT);
    expect(token.decimals).toBe(18);
    expect(chain.feePublicKeys.discoveryPublicKey).toHaveLength(33);
    expect(chain.feePublicKeys.nullifierKeyCommitment).toHaveLength(32);
    expect(usdtToBaseUnits(3, token.decimals)).toBe(3n * 10n ** 18n);
  });

  it("refuses to guess when BSC is absent", () => {
    expect(() =>
      selectSettlement([chainFixture({ chain: "ethereum", chainId: 1 })]),
    ).toThrow(/no enabled chainId 56/);
  });
});

describe("api clients", () => {
  it("default fetch keeps globalThis receiver (no Illegal invocation)", async () => {
    // Regression: browsers throw "Failed to execute 'fetch' on 'Window':
    // Illegal invocation" when the bare global fetch is stored and later
    // called as this.fetchFn(...). Simulate that receiver check.
    const original = globalThis.fetch;
    const urls: string[] = [];
    globalThis.fetch = function (this: unknown, input: string | URL | Request) {
      if (this !== globalThis) {
        throw new TypeError(
          "Failed to execute 'fetch' on 'Window': Illegal invocation",
        );
      }
      urls.push(String(input));
      return Promise.resolve(
        new Response(JSON.stringify({ configurations: [], status: "ok" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        }),
      );
    } as typeof fetch;
    try {
      // No fetchFn injected: exercises the constructor defaults, exactly
      // like the browser app (payment adapter passes undefined).
      const backend = new BackendClient("https://pay.example", undefined);
      const indexer = new IndexerClient("https://galileo.example", undefined);
      await backend.configuration();
      await indexer.health();
      // An explicitly injected bare fetch must also be re-bound.
      const bare = new BackendClient("https://pay.example", globalThis.fetch);
      await bare.configuration();
    } finally {
      globalThis.fetch = original;
    }
    expect(urls).toEqual([
      "https://pay.example/configuration/all",
      "https://galileo.example/health",
      "https://pay.example/configuration/all",
    ]);
  });

  it("backend client hits v2 paths and serializes bigints as strings", async () => {
    const calls: string[] = [];
    const backend = new BackendClient(
      "https://pay.example",
      mockFetch(
        {
          "/configuration/all": { body: CONFIG },
          "/transactions/bsc": { body: { requestId: "req-1" } },
        },
        calls,
      ),
    );
    await backend.configuration();
    const sent = await backend.sendTransaction("bsc", {
      resources: [{ created: { resource: { quantity: 5n } as never, witnessData: {} } }],
    });
    expect(sent.requestId).toBe("req-1");
    expect(calls[0]).toContain("GET https://pay.example/configuration/all");
    expect(calls[1]).toContain('"quantity":"5"');
  });

  it("indexer client sends discovery key header and maps resources", async () => {
    const calls: string[] = [];
    let seenHeader = "";
    const fetchFn = (async (input: string, init?: RequestInit) => {
      calls.push(String(input));
      seenHeader = (init?.headers as Record<string, string>)["x-discovery-key"];
      return new Response(JSON.stringify({ resources: [] }), { status: 200 });
    }) as typeof fetch;
    const indexer = new IndexerClient("https://galileo.example", fetchFn);
    const resources = await indexer.resourcesForDiscoveryKey("0xabcd" as Hex);
    expect(resources).toEqual([]);
    expect(seenHeader).toBe("0xabcd");

    const mapped = toEncryptedResource(
      {
        resource_payload: { blob: "0x1234" as Hex },
        transaction_hash: "0xhash",
        timestamp: 42,
      },
      56,
    );
    expect(mapped).toEqual({
      payload: "0x1234",
      transactionHash: "0xhash",
      transactionTimestamp: 42,
      chainId: 56,
    });
  });
});

describe("permit2", () => {
  it("builds witness typed data bound to the action tree root", () => {
    const typed = buildPermit2TypedData({
      chainId: 56,
      token: BSC_USDT,
      amount: 2n * 10n ** 18n,
      spender: BSC_FORWARDER,
      nonce: 7n,
      deadlineSeconds: 1_800_000_000,
      actionTreeRoot: ("0x" + "ab".repeat(32)) as Hex,
    });
    expect(typed.domain).toEqual({
      name: "Permit2",
      chainId: 56,
      verifyingContract: PERMIT2_ADDRESS,
    });
    expect(typed.primaryType).toBe("PermitWitnessTransferFrom");
    expect(typed.message.spender).toBe(BSC_FORWARDER);
    expect(typed.message.witness.actionTreeRoot).toHaveLength(66);
    // approve(address,uint256) selector
    expect(approvePermit2Calldata(1n).startsWith("0x095ea7b3")).toBe(true);
  });
});

describe("resilient adapter fallback", () => {
  it("geo-blocked backend (451) falls back to labelled simulation", async () => {
    const adapter = new ResilientPaymentAdapter({
      fetchFn: mockFetch({
        "/configuration/all": {
          status: 451,
          body: { message: "service not available in your region" },
        },
      }),
    });
    expect(await adapter.init()).toBe("simulation");
    expect(adapter.mode).toBe("local-simulation");
    expect(adapter.statusDetail).toMatch(/451/);
    const id = createIdentity("Sari");
    const receipt = await adapter.contribute({
      fromName: "Dewi",
      toName: "Sari",
      toPayAddress: id.payAddress,
      amountUsdt: 25,
    });
    expect(receipt.simulated).toBe(true);
    expect(receipt.ref).toMatch(/^sim:/);
  });

  it("reachable backend goes live and refuses keyring-less contributions", async () => {
    const adapter = new ResilientPaymentAdapter({
      fetchFn: mockFetch({ "/configuration/all": { body: CONFIG } }),
    });
    expect(await adapter.init()).toBe("live");
    expect(adapter.mode).toBe("heliax-backend");
    expect(adapter.statusDetail).toMatch(/bsc.*USDT.*18 decimals/);
    const id = createIdentity("Sari");
    await expect(
      adapter.contribute({
        fromName: "Dewi",
        toName: "Sari",
        toPayAddress: id.payAddress,
        amountUsdt: 25,
      }),
    ).rejects.toThrow(/own keyring/);
  });
});

describe("heliax adapter against mocked backend/indexer", () => {
  it("mints: allowance check, permit2 witness signature, submit, poll", async () => {
    const calls: string[] = [];
    const adapter = new HeliaxBackendAdapter({
      fetchFn: mockFetch(
        {
          "/configuration/all": { body: CONFIG },
          "/permit2/": { body: { erc20Allowance: (10n ** 19n).toString() } },
          "/transactions/bsc": { body: { requestId: "req-mint-1" } },
          "/transactions/req-mint-1": {
            body: {
              requestId: "req-mint-1",
              status: "completed",
              transactionHash: "0xdeadbeef",
            },
          },
        },
        calls,
      ),
      sleep: async () => {},
    });
    const id = createIdentity("Sari");
    let signedSpender = "";
    let signedRoot = "";
    const wallet: EvmWallet = {
      address: "0x5555555555555555555555555555555555555555",
      async signTypedData(typed) {
        signedSpender = typed.message.spender;
        signedRoot = typed.message.witness.actionTreeRoot;
        expect(typed.message.permitted.amount).toBe(2n * 10n ** 18n);
        expect(typed.domain.chainId).toBe(56);
        return ("0x" + "11".repeat(65)) as Hex;
      },
      async sendTransaction() {
        throw new Error("approval should not be needed");
      },
    };
    const receipt = await adapter.mint(2, id.keyring, wallet);
    expect(receipt.simulated).toBe(false);
    expect(receipt.txHash).toBe("0xdeadbeef");
    expect(receipt.quantityBaseUnits).toBe(2n * 10n ** 18n);
    expect(signedSpender).toBe(BSC_FORWARDER);
    expect(signedRoot).toMatch(/^0x[0-9a-f]{64}$/);
    expect(calls.some((c) => c.includes("POST") && c.includes("/transactions/bsc"))).toBe(true);
  });

  it("shielded balance is zero for a fresh keyring; transfer refuses", async () => {
    const adapter = new HeliaxBackendAdapter({
      fetchFn: mockFetch({
        "/configuration/all": { body: CONFIG },
        "/tags": { body: { resources: [] } },
      }),
      sleep: async () => {},
    });
    const id = createIdentity("Sari");
    const balance = await adapter.shieldedBalance(id.keyring);
    expect(balance.quantity).toBe(0n);
    expect(balance.decimals).toBe(18);
    const other = createIdentity("Dewi");
    await expect(adapter.transfer(1, id.keyring, other.payAddress)).rejects.toThrow(
      /No resources|Insufficient|Not enough/,
    );
  });
});
