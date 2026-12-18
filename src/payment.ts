/**
 * Payment adapter layer.
 *
 * ArisanShield's money movement is a shielded AnomaPay transfer from each
 * contributing member directly to the member whose payout turn it is.
 *
 * Two adapters implement the same interface:
 *
 *  - LocalSimulationAdapter (active now): builds a REAL transfer resource
 *    with the Anoma App SDK's TransferBuilder WASM core, but with dummy
 *    chain configuration, because the published npm package
 *    (@anomaorg/anoma-app-sdk@2.0.1) contains no backend/indexer client and
 *    chain configuration (forwarder, verifying key, BSC/USDT token list)
 *    only comes from the Heliax backend. Nothing is submitted onchain and
 *    the UI labels every such transfer "SIMULATION". We never pretend a
 *    mainnet transfer happened.
 *
 *  - HeliaxBackendAdapter (ready to plug in): same interface, real config
 *    (BSC chainId 56 + USDT) fetched from backend.configuration(), real
 *    Parameters payload submitted to the Heliax backend for proving and
 *    onchain submission. Activates once Heliax grants hackathon access
 *    (credentials + published client, source-build guidance, or HTTP API
 *    spec). Until then its methods throw a clear error.
 */
import {
  initSdk,
  TransferBuilder,
  decodePayAddress,
} from "@anomaorg/anoma-app-sdk";

export interface ContributionRequest {
  fromName: string;
  toName: string;
  toPayAddress: string;
  amountUsdt: number;
}

export interface PaymentReceipt {
  /** Reference shown in history, e.g. "sim:9f3ac21e" or a backend tx id. */
  ref: string;
  simulated: boolean;
  /** Size of the SDK-built transfer resource / Parameters payload, bytes. */
  payloadBytes: number;
  detail: string;
}

export interface PaymentAdapter {
  readonly mode: "local-simulation" | "heliax-backend";
  contribute(req: ContributionRequest): Promise<PaymentReceipt>;
}

// Dummy chain config for local resource construction ONLY. These are not
// real BSC addresses and the resulting resource is not valid on any network.
const DUMMY_VERIFYING_KEY = "00".repeat(32);
const DUMMY_FORWARDER = "0x0000000000000000000000000000000000000001";
const DUMMY_USDT = "0x0000000000000000000000000000000000000002";

let builderPromise: Promise<TransferBuilder> | undefined;

async function getBuilder(): Promise<TransferBuilder> {
  builderPromise ??= (async () => {
    await initSdk();
    return TransferBuilder.init(DUMMY_VERIFYING_KEY);
  })();
  return builderPromise;
}

export class LocalSimulationAdapter implements PaymentAdapter {
  readonly mode = "local-simulation" as const;

  async contribute(req: ContributionRequest): Promise<PaymentReceipt> {
    const builder = await getBuilder();
    const receiverPublicKeys = decodePayAddress(req.toPayAddress);
    const resource = builder.client.createTransferResource({
      forwarderAddress: DUMMY_FORWARDER,
      quantity: BigInt(Math.round(req.amountUsdt * 1_000_000)), // USDT 6dp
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
      detail:
        `SDK transfer resource built locally (${encoded.length} bytes) for ` +
        `${req.amountUsdt} USDT → ${req.toName}. Not submitted onchain: ` +
        `waiting for Heliax backend access.`,
    };
  }
}

export interface HeliaxConfig {
  backendUrl: string;
  indexerUrl: string;
  /** Filled from backend.configuration() once access is granted. */
  chainId: 56;
  tokenSymbol: "USDT";
  credentials?: string;
}

export class HeliaxBackendAdapter implements PaymentAdapter {
  readonly mode = "heliax-backend" as const;
  constructor(private readonly config?: HeliaxConfig) {}

  async contribute(_req: ContributionRequest): Promise<PaymentReceipt> {
    if (!this.config?.credentials) {
      throw new Error(
        "Heliax backend access not configured yet. The published SDK has no " +
          "backend/indexer client; chain config (BSC/USDT) comes from " +
          "backend.configuration(). Requested from Heliax via the BNB Hack " +
          "builder group — see README 'Integration status'.",
      );
    }
    // Plug-in point once access lands:
    //  1. backend.configuration() -> SupportedChainConfig for BSC + USDT
    //  2. ParametersDraftResolver -> PayloadBuilder -> Parameters
    //  3. submit Parameters to backend for proving + onchain settlement
    //  4. return the backend transaction reference as a real receipt
    throw new Error("Heliax adapter not wired yet — see plug-in steps in source.");
  }
}

/** Active adapter. Swap to HeliaxBackendAdapter when credentials arrive. */
export const paymentAdapter: PaymentAdapter = new LocalSimulationAdapter();
