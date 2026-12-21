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
src/api/         Public AnomaPay v2 backend + indexer clients (original
                 implementation, see NOTICE.md) + configuration mapping
src/permit2.ts   Permit2 witness signing for mint deposits (user's wallet)
src/payment.ts   Payment adapter interface
                   ├─ HeliaxBackendAdapter  (real BSC/USDT settlement)
                   ├─ LocalSimulationAdapter (labelled fallback)
                   └─ ResilientPaymentAdapter (probes, then delegates)
src/main.ts      Demo UI (Vite + TypeScript, no framework)
test/            Flow + API/integration tests (vitest, mocked backend)
```

The payment layer is an adapter on purpose: the app logic never changes,
only the settlement backend does.

## Integration status — what is real, what is waiting

**Real today:**

- Keyring generation and Pay Address encode/decode/validation, fully local
  in the browser via the official SDK (`@anomaorg/anoma-app-sdk@2.0.1`).
  An address created here is a genuine AnomaPay address (184-char
  Base64URL, CRC-checked, round-trip verified in tests).
- **Live settlement path** (`HeliaxBackendAdapter`): the Anoma team told
  builders (21 Dec 2026) that no backend/indexer credentials are issued —
  the public SDK sources are the builder path, and BSC + USDT run on
  production. The production backend/indexer are public browser endpoints
  with no API key, so this app ships its own small client (`src/api/`,
  original implementation, see `NOTICE.md`): configuration is fetched at
  runtime (BSC forwarder, verifying key, USDT address + 18 decimals, fee
  keys — nothing hardcoded), mint pulls USDT via a Permit2 witness
  signature from the member's own wallet (exact-amount approval), and
  transfer/withdraw build SDK `Parameters` and submit them for proving +
  onchain settlement, polling to completion.
- **Honest fallback**: the backend is region-blocked from some networks
  (HTTP 451 observed from our build VM; reachable from Indonesia). The app
  probes on load and, when blocked, runs a clearly-labelled local
  simulation (red badge, `sim:` references, reason shown) instead of raw
  errors. We never pretend a mainnet transfer happened.

**Not yet proven onchain (next step, small real funds):** one full
mint → shielded transfer → withdraw cycle on BSC (2–3 USDT) recorded for
the pitch video, tx hashes to be listed here. Fee semantics
(`baseFee + percentageFee` from `estimate-fee`, added as a fee receiver)
follow the wire types but have not been observed live yet; the indexer
resource item shape is parsed defensively for the same reason.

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

1. ✅ Live adapter wired to the public backend/indexer; BSC + USDT selected
   from runtime configuration; labelled simulation fallback for
   region-blocked visitors.
2. One real micro-cycle on BSC (mint → shielded transfer → withdraw,
   2–3 USDT) recorded for the pitch video; tx hashes added above.
3. Host the static demo, publish the intro post on X, record the pitch
   video, submit on HackQuest before 16 Jan 2027 06:59 WIB.
