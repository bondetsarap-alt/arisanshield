/**
 * Payment adapter layer.
 *
 * ArisanShield's money movement is a shielded AnomaPay transfer from each
 * contributing member directly to the member whose payout turn it is.
 *
 * Two adapters implement the same interface:
 *
 *  - HeliaxBackendAdapter (real): talks to the public AnomaPay v2 backend
 *    + indexer from the browser. Chain configuration (BSC forwarder,
 *    verifying key, USDT address/decimals, fee keys) is fetched from
 *    `GET /configuration/all` — nothing is hardcoded. Mint pulls USDT via
 *    a Permit2 witness signature from the member's own wallet; transfer
 *    and burn build Parameters with the SDK resolver/payload builder and
 *    submit them for proving + onchain settlement.
 *
 *  - LocalSimulationAdapter (fallback): builds a REAL transfer resource
 *    with the SDK's TransferBuilder WASM core but dummy chain config, and
 *    submits nothing. Used automatically when the backend is unreachable
 *    from the visitor's region (HTTP 451) or offline — the UI labels it
 *    SIMULATION and says why. We never pretend a mainnet transfer happened.
 *
 * ResilientPaymentAdapter probes the backend once and delegates.
 */
import {
  initSdk,
  TransferBuilder,
  ParametersDraftResolver,
  PayloadBuilder,
  NullifierKey,
  decodePayAddress,
  extractUserPublicKeys,
  deserializeResourcesPayload,
  pickNonEphemeralResources,
  attachNullifiers,
  type AppResource,
  type Parameters,
  type Receiver,
  type UserKeyring,
} from "@anomaorg/anoma-app-sdk";
import { formatUnits, parseUnits, toHex, type Address, type Hex } from "viem";
import {
  BackendClient,
  IndexerClient,
  ApiError,
  toEncryptedResource,
  type FetchFn,
} from "./api/client";
import {
  selectSettlement,
  type SettlementSelection,
} from "./api/config";
import {
  approvePermit2Calldata,
  randomPermit2Nonce,
  signPermit2,
  type EvmWallet,
} from "./permit2";

export interface ContributionRequest {
  fromName: string;
  toName: string;
  toPayAddress: string;
  amountUsdt: number;
  /** Required in live mode: the contributor's own keyring (never leaves the browser). */
  senderKeyring?: UserKeyring;
}

export interface PaymentReceipt {
  /** Reference shown in history, e.g. "sim:9f3ac21e" or a backend request id. */
  ref: string;
  simulated: boolean;
  /** Size of the SDK-built Parameters payload, bytes. */
  payloadBytes: number;
  detail: string;
  quantityBaseUnits?: bigint;
  txHash?: string;
  requestId?: string;
}

export interface PaymentAdapter {
  readonly mode: "local-simulation" | "heliax-backend";
  contribute(req: ContributionRequest): Promise<PaymentReceipt>;
}

/** BSC USDT has 18 decimals (unlike Ethereum USDT's 6). */
export const BSC_USDT_DECIMALS = 18;

export function usdtToBaseUnits(amountUsdt: number, decimals = BSC_USDT_DECIMALS): bigint {
  return parseUnits(String(amountUsdt), decimals);
}

// Dummy chain config for local resource construction ONLY. These are not
// real BSC addresses and the resulting resource is not valid on any network.
const DUMMY_VERIFYING_KEY = "00".repeat(32);
const DUMMY_FORWARDER = "0x0000000000000000000000000000000000000001" as Address;
const DUMMY_USDT = "0x0000000000000000000000000000000000000002" as Address;

let simBuilderPromise: Promise<TransferBuilder> | undefined;

async function getSimBuilder(): Promise<TransferBuilder> {
  simBuilderPromise ??= (async () => {
    await initSdk();
    return TransferBuilder.init(DUMMY_VERIFYING_KEY);
  })();
  return simBuilderPromise;
}

export class LocalSimulationAdapter implements PaymentAdapter {
  readonly mode = "local-simulation" as const;

  async contribute(req: ContributionRequest): Promise<PaymentReceipt> {
    const builder = await getSimBuilder();
    const receiverPublicKeys = decodePayAddress(req.toPayAddress);
    const quantity = usdtToBaseUnits(req.amountUsdt);
    const resource = builder.client.createTransferResource({
      forwarderAddress: DUMMY_FORWARDER,
      quantity,
      receiverPublicKeys,
      token: DUMMY_USDT,
    });
    const encoded = JSON.stringify(resource.encode(), (_k, v) =>
      typeof v === "bigint" ? v.toString() : v,
    );
    const ref =
      "sim:" +
      Array.from(crypto.getRandomValues(new Uint8Array(4)))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    return {
      ref,
      simulated: true,
      payloadBytes: encoded.length,
      quantityBaseUnits: quantity,
      detail:
        `SDK transfer resource built locally (${encoded.length} bytes) for ` +
        `${req.amountUsdt} USDT → ${req.toName}. Not submitted onchain ` +
        `(simulation fallback).`,
    };
  }
}

export interface HeliaxAdapterOptions {
  backendUrl?: string;
  indexerUrl?: string;
  fetchFn?: FetchFn;
  /** Add the backend-estimated fee as an extra receiver (transfer/burn). */
  includeFeeReceiver?: boolean;
  sleep?: (ms: number) => Promise<void>;
}

export class HeliaxBackendAdapter implements PaymentAdapter {
  readonly mode = "heliax-backend" as const;
  private readonly backend: BackendClient;
  private readonly indexer: IndexerClient;
  private readonly includeFeeReceiver: boolean;
  private readonly sleep: (ms: number) => Promise<void>;
  private selection?: SettlementSelection;
  private builder?: TransferBuilder;

  constructor(opts: HeliaxAdapterOptions = {}) {
    this.backend = new BackendClient(opts.backendUrl, opts.fetchFn);
    this.indexer = new IndexerClient(opts.indexerUrl, opts.fetchFn);
    this.includeFeeReceiver = opts.includeFeeReceiver ?? true;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  }

  /** Fetch configuration and select BSC + USDT. Throws ApiError(451) if geo-blocked. */
  async probe(): Promise<SettlementSelection> {
    if (!this.selection) {
      const config = await this.backend.configuration();
      this.selection = selectSettlement(config.configurations);
    }
    return this.selection;
  }

  /** Reuse an already-probed selection (avoids a second configuration fetch). */
  prime(selection: SettlementSelection): void {
    this.selection = selection;
  }

  private async getBuilder(): Promise<TransferBuilder> {
    const { chain } = await this.probe();
    if (!this.builder) {
      await initSdk();
      this.builder = await TransferBuilder.init(chain.transferLogicVerifyingKey);
    }
    return this.builder;
  }

  /**
   * The member's unspent shielded resources on BSC, via the indexer:
   * register discovery key if needed → fetch encrypted resources →
   * decrypt locally → drop ephemeral + already-nullified.
   */
  async fetchResources(keyring: UserKeyring): Promise<AppResource[]> {
    const { chain } = await this.probe();
    const discoverySecret = toHex(keyring.discoveryKeyPair.privateKey);
    let wire;
    try {
      wire = await this.indexer.resourcesForDiscoveryKey(discoverySecret);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        await this.indexer.addDiscoveryKey(
          toHex(keyring.discoveryKeyPair.publicKey),
          discoverySecret,
        );
        wire = await this.indexer.resourcesForDiscoveryKey(discoverySecret);
      } else {
        throw e;
      }
    }
    const encrypted = wire
      .map((item) => toEncryptedResource(item, chain.chainId))
      .filter(
        (r): r is NonNullable<typeof r> =>
          r !== undefined && r.chainId === chain.chainId,
      );
    const decrypted = await deserializeResourcesPayload(
      keyring.encryptionKeyPair.privateKey,
      encrypted,
    );
    const withNullifiers = attachNullifiers(
      pickNonEphemeralResources(decrypted),
      new NullifierKey(keyring.nullifierKeyPair.nk),
    );
    let unspent = withNullifiers;
    if (withNullifiers.length > 0) {
      const consumed = await this.indexer.nullifyingTransactions(
        withNullifiers.map((r) => r.nullifierHex),
      );
      const consumedTags = new Set(
        consumed.flatMap((entry) =>
          entry.nullifiers.map((n) => n.tag.toLowerCase().replace(/^0x/, "")),
        ),
      );
      unspent = withNullifiers.filter(
        (r) => !consumedTags.has(r.nullifierHex.toLowerCase().replace(/^0x/, "")),
      );
    }
    return unspent.map((r) => ({
      ...r.encoded,
      chainId: r.chainId,
      network: chain.network,
      erc20TokenAddress: r.erc20TokenAddress,
      forwarder: r.forwarder,
    }));
  }

  /** Shielded USDT balance (base units) + resource count for a keyring. */
  async shieldedBalance(
    keyring: UserKeyring,
  ): Promise<{ quantity: bigint; resources: number; decimals: number }> {
    const { token } = await this.probe();
    const resources = await this.fetchResources(keyring);
    const mine = resources.filter(
      (r) => r.erc20TokenAddress.toLowerCase() === token.address.toLowerCase(),
    );
    return {
      quantity: mine.reduce((sum, r) => sum + r.quantity, 0n),
      resources: mine.length,
      decimals: token.decimals,
    };
  }

  private async submit(params: Parameters): Promise<PaymentReceipt> {
    const { chain } = await this.probe();
    const payloadBytes = JSON.stringify(params, (_k, v) =>
      typeof v === "bigint" ? v.toString() : v,
    ).length;
    const { requestId } = await this.backend.sendTransaction(chain.network, params);
    const result = await this.backend.waitForTransaction(requestId, {
      sleep: this.sleep,
    });
    return {
      ref: requestId,
      simulated: false,
      payloadBytes,
      requestId,
      txHash: result.transactionHash ?? undefined,
      detail: `Settled on ${chain.network} via AnomaPay backend. Request ${requestId}` +
        (result.transactionHash ? `, tx ${result.transactionHash}` : ""),
    };
  }

  /**
   * Mint (deposit): pull USDT from the member's EVM wallet into the
   * shielded pool, credited to their Pay Address. One exact-amount ERC-20
   * approval to Permit2 if the current allowance is short, then a Permit2
   * witness signature over the action-tree root. No gas is paid by the
   * member for the shielded leg; the backend submits onchain.
   */
  async mint(
    amountUsdt: number,
    keyring: UserKeyring,
    wallet: EvmWallet,
  ): Promise<PaymentReceipt> {
    const { chain, token } = await this.probe();
    const builder = await this.getBuilder();
    const quantity = usdtToBaseUnits(amountUsdt, token.decimals);

    const allowance = await this.backend.permit2Allowance(
      chain.network,
      wallet.address,
      token.address,
    );
    if (BigInt(allowance.erc20Allowance) < quantity) {
      await wallet.sendTransaction({
        to: token.address,
        data: approvePermit2Calldata(quantity),
      });
      // Wait for the approval to be visible before signing the permit.
      const deadline = Date.now() + 2 * 60_000;
      for (;;) {
        const now = await this.backend.permit2Allowance(
          chain.network,
          wallet.address,
          token.address,
        );
        if (BigInt(now.erc20Allowance) >= quantity) break;
        if (Date.now() > deadline) {
          throw new Error(
            "ERC-20 approval to Permit2 not visible yet — wait for it to confirm, then retry the mint (do not approve twice).",
          );
        }
        await this.sleep(3_000);
      }
    }

    const mintResources = builder.client.createMintResources({
      userAddress: wallet.address,
      forwarderAddress: chain.forwarderAddress,
      token: token.address,
      quantity,
      keyring,
    });
    const rootHex = mintResources.actionTree.root().toHex();
    const actionTreeRoot = (rootHex.startsWith("0x") ? rootHex : `0x${rootHex}`) as Hex;
    const permit2Data = await signPermit2(wallet, {
      chainId: chain.chainId,
      token: token.address,
      amount: quantity,
      spender: chain.forwarderAddress,
      nonce: randomPermit2Nonce(),
      deadlineSeconds: Math.floor(Date.now() / 1000) + 30 * 60,
      actionTreeRoot,
    });
    const params = builder.buildMintParameters(
      mintResources,
      permit2Data,
      wallet.address,
      token.address,
      keyring,
    );
    const receipt = await this.submit(params);
    return {
      ...receipt,
      quantityBaseUnits: quantity,
      detail: `Minted ${amountUsdt} USDT into the shielded pool. ${receipt.detail}`,
    };
  }

  private async buildSpendParameters(
    keyring: UserKeyring,
    receivers: Receiver[],
    resources: AppResource[],
  ): Promise<Parameters> {
    const { chain } = await this.probe();
    const builder = await this.getBuilder();
    const resolver = new ParametersDraftResolver(
      builder,
      extractUserPublicKeys(keyring),
      keyring.nullifierKeyPair.nk,
      chain,
    );
    for (const receiver of receivers) resolver.addReceiver(receiver);
    const resolved = resolver.build(resources);
    return new PayloadBuilder(resolved)
      .withAuthorization(keyring.authorityKeyPair.privateKey)
      .build();
  }

  /**
   * Shared transfer/burn path: build, ask the backend for the fee, rebuild
   * with the fee as an extra receiver to the fee keys when nonzero, submit.
   * Fee semantics (base + percentage) are as documented by the wire types
   * but not yet observed live from our build region — see README.
   */
  private async spend(
    keyring: UserKeyring,
    receiver: Receiver,
    amountUsdt: number,
    label: string,
  ): Promise<PaymentReceipt> {
    const { chain, token } = await this.probe();
    const quantity = usdtToBaseUnits(amountUsdt, token.decimals);
    const resources = await this.fetchResources(keyring);

    let params = await this.buildSpendParameters(keyring, [receiver], resources);
    let feeNote = "";
    if (this.includeFeeReceiver) {
      const fee = await this.backend.estimateFee(chain.network, {
        feeToken: token.address,
        transaction: params,
      });
      const feeTotal = BigInt(fee.baseFee) + BigInt(fee.percentageFee);
      if (feeTotal > 0n) {
        const feeReceiver: Receiver = {
          type: "AnomaAddress",
          userPublicKeys: chain.feePublicKeys,
          quantity: feeTotal,
          token,
        };
        try {
          params = await this.buildSpendParameters(
            keyring,
            [receiver, feeReceiver],
            resources,
          );
        } catch (e) {
          throw new Error(
            `Shielded balance covers ${amountUsdt} USDT but not the backend fee ` +
              `(${formatUnits(feeTotal, token.decimals)} USDT). Mint a little extra first. ` +
              `(${e instanceof Error ? e.message : String(e)})`,
          );
        }
        feeNote = ` Fee ${formatUnits(feeTotal, token.decimals)} USDT.`;
      }
    }
    const receipt = await this.submit(params);
    return {
      ...receipt,
      quantityBaseUnits: quantity,
      detail: `${label} ${amountUsdt} USDT shielded.${feeNote} ${receipt.detail}`,
    };
  }

  /** Shielded transfer to another member's Pay Address. */
  async transfer(
    amountUsdt: number,
    keyring: UserKeyring,
    toPayAddress: string,
  ): Promise<PaymentReceipt> {
    const { token } = await this.probe();
    return this.spend(
      keyring,
      {
        type: "AnomaAddress",
        userPublicKeys: decodePayAddress(toPayAddress),
        quantity: usdtToBaseUnits(amountUsdt, token.decimals),
        token,
      },
      amountUsdt,
      "Transferred",
    );
  }

  /** Burn (withdraw) shielded USDT back to an EVM wallet address. */
  async burn(
    amountUsdt: number,
    keyring: UserKeyring,
    toEvmAddress: Address,
  ): Promise<PaymentReceipt> {
    const { token } = await this.probe();
    return this.spend(
      keyring,
      {
        type: "EvmAddress",
        address: toEvmAddress,
        quantity: usdtToBaseUnits(amountUsdt, token.decimals),
        token,
      },
      amountUsdt,
      "Withdrew",
    );
  }

  async contribute(req: ContributionRequest): Promise<PaymentReceipt> {
    if (!req.senderKeyring) {
      throw new Error(
        "Live contribution needs the contributor's own keyring — generate your Pay Address in this browser first (demo members cannot spend real funds).",
      );
    }
    const receipt = await this.transfer(req.amountUsdt, req.senderKeyring, req.toPayAddress);
    return {
      ...receipt,
      detail: `${req.fromName} → ${req.toName}: ${receipt.detail}`,
    };
  }
}

export type BackendStatus = "unchecked" | "live" | "simulation";

/**
 * Probes the backend once; delegates to the real adapter when BSC + USDT
 * configuration is reachable, otherwise to the labelled simulation.
 */
export class ResilientPaymentAdapter implements PaymentAdapter {
  readonly live: HeliaxBackendAdapter;
  private readonly simulation = new LocalSimulationAdapter();
  status: BackendStatus = "unchecked";
  statusDetail = "Checking AnomaPay backend…";
  selection?: SettlementSelection;
  private initPromise?: Promise<BackendStatus>;

  constructor(opts: HeliaxAdapterOptions = {}) {
    this.live = new HeliaxBackendAdapter(opts);
  }

  get mode(): PaymentAdapter["mode"] {
    return this.status === "live" ? "heliax-backend" : "local-simulation";
  }

  init(): Promise<BackendStatus> {
    this.initPromise ??= (async () => {
      try {
        this.selection = await this.live.probe();
        this.status = "live";
        const { chain, token } = this.selection;
        this.statusDetail =
          `Live: ${chain.network} (chainId ${chain.chainId}) + ${token.symbol} ` +
          `(${token.decimals} decimals) from backend configuration.`;
      } catch (e) {
        this.status = "simulation";
        this.statusDetail =
          e instanceof ApiError && e.geoBlocked
            ? "AnomaPay backend is not available in this region (HTTP 451) — running the honestly-labelled local simulation."
            : `AnomaPay backend unreachable (${e instanceof Error ? e.message : String(e)}) — running the honestly-labelled local simulation.`;
      }
      return this.status;
    })();
    return this.initPromise;
  }

  async contribute(req: ContributionRequest): Promise<PaymentReceipt> {
    await this.init();
    return this.status === "live"
      ? this.live.contribute(req)
      : this.simulation.contribute(req);
  }
}

/** Active adapter: real backend when reachable, labelled simulation otherwise. */
export const paymentAdapter = new ResilientPaymentAdapter();
