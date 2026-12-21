# Attribution

ArisanShield's AnomaPay integration (`src/api/`, `src/permit2.ts`,
`src/payment.ts`) is an original implementation written for this project
against the public wire format of the AnomaPay v2 backend and indexer.

Reference material consulted (facts about endpoints and payload shapes):

- `github.com/anoma/anoma-app-sdk`, public branch `feat/balance-refactoring`,
  `src/api/` — Apache License 2.0, Copyright the Anoma / Heliax authors.
  The published npm package `@anomaorg/anoma-app-sdk@2.0.1` (also
  Apache-2.0) is used as a dependency for keyring, Pay Address and
  transfer-resource construction.
- The public `anomapay.app` web bundle, for the v2 production hostnames
  (`pay.v2.prod.heliax.app`, `galileo.v2.prod.heliax.app`) and path shapes.

No source code was copied from the reference branch; endpoint paths, field
names and payload shapes are interface facts needed for interoperability.
The Anoma team confirmed in the BNB Hack builder group (21 Dec 2026) that
builders should use the public SDK sources and that BSC + USDT run on
production; no builder credentials are issued.
