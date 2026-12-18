# ArisanShield — Private Rotating Savings on AnomaPay

**BNB Chain Privacy Hackathon · AnomaPay track ("Onchain Privacy Made Easy")**

ArisanShield brings the arisan — the rotating savings group used by hundreds
of millions of people across Indonesia and Southeast Asia — onchain without
giving up its social discretion.

## The problem

An arisan is simple: every round, each member contributes a fixed amount,
and one member in turn receives the pooled payout. It runs on trust and
manual notes. Moving it onchain naively breaks its core norm: a transparent
ledger shows everyone who contributed, how much, and who just received a
lump sum. For many communities that visibility is exactly what makes the
arisan feel unsafe.

## How ArisanShield works

1. **Create a group** — name, contribution per round (USDT), number of
   members, schedule.
2. **Members join with an AnomaPay Pay Address** — a real keyring generated
   locally by the official `@anomaorg/anoma-app-sdk`. No wallet address is
   ever shown to the group or the public.
3. **Each round, members contribute directly to the member whose payout
   turn it is**, as shielded AnomaPay transfers on BNB Chain. There is no
   shared custody keyring and no pooled wallet to trust: the chair is a
   coordinator, not a custodian.
4. **The group sees contribution status** (contributed / pending) and the
   payout rotation; **the public sees only the shielded pool total** —
   never who paid whom, or how much.

This maps to two categories in the AnomaPay brief at once: *recurring
payments* and *private payouts*, for a real, existing social behaviour —
privacy made easy, not a gimmick.

## Architecture

```
src/domain.ts    Group / member / round model, payout rotation, history
src/identity.ts  Real SDK keyring + Pay Address create/validate (local)
src/payment.ts   Payment adapter interface
                   ├─ LocalSimulationAdapter (active now)
                   └─ HeliaxBackendAdapter  (plug-in, BSC/USDT)
src/main.ts      Demo UI (Vite + TypeScript, no framework)
test/            End-to-end flow tests (vitest)
```

The payment layer is an adapter on purpose: the app logic never changes,
only the settlement backend does.

## Integration status — what is real, what is waiting

**Real today, from the official SDK (`@anomaorg/anoma-app-sdk@2.0.1`):**

- Keyring generation and Pay Address encode/decode/validation, fully local
  in the browser. An address created here is a genuine AnomaPay address
  (184-char Base64URL, CRC-checked, round-trip verified in tests).
- Transfer *resources* built by the SDK's WASM `TransferBuilder` core for
  every simulated contribution (payload size shown in the UI receipt).

**Waiting on Heliax (honest blocker):**

- The published npm package contains **no backend/indexer client**, and
  chain configuration (forwarder, verifying key, BSC/USDT token list, fee
  keys) only comes from the Heliax backend's `configuration()` response.
  The official docs still describe the older SDK generation.
- We have asked Heliax via the BNB Hack builder group which path hackathon
  builders should use: credentials + a published client, building the SDK
  from source, or an HTTP API spec — and to confirm BSC + USDT in the
  production configuration.
- Until then, **every transfer in this app is an honestly-labelled local
  simulation** (red "SIMULATION MODE" badge, `sim:` references). We do not
  pretend any mainnet transfer has happened. `HeliaxBackendAdapter` in
  `src/payment.ts` documents the exact plug-in steps and refuses to run
  without backend access.

**Trust boundaries, stated plainly:**

- Group bookkeeping (who contributed, whose turn) is app state visible to
  members; the SDK cannot prove "member X contributed this round" to other
  members without revealing data. Status comes from each contributor's own
  transfer confirmation.
- AnomaPay's indexer holds members' discovery keys so incoming resources
  can be routed (metadata), while amounts stay encrypted. Proving runs on
  the Heliax backend. Both are operational trust assumptions of the
  platform, not hidden by this app.

## Run locally

Requires Node ≥ 22.

```bash
npm install
npm run dev        # http://localhost:5173  (add #demo for a seeded group)
npm test           # end-to-end flow tests
npm run build      # production build in dist/
```

Try it: open the app, click **Load demo group**, contribute for the pending
members, complete the round payout, and watch the turn rotate.

## Roadmap to submission

1. Heliax backend access → flip the adapter to `HeliaxBackendAdapter`,
   verify BSC + USDT from `backend.configuration()`.
2. One real micro-cycle on BSC (mint → shielded transfer → burn) recorded
   for the pitch video.
3. Host the static demo, publish the intro post on X, record the pitch
   video, submit on HackQuest before 16 Jan 2027 06:59 WIB.
