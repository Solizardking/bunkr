# Bunker Mode

**Create and manage your own Squads v4 multisig — a "bunker" — on Clawd Chain.**

Bunker Mode is a dependency-free static web app. Connect a Solana wallet,
create a multisig with your own members and threshold, fund its vault, and
run the full proposal lifecycle (propose → approve/reject → execute) for
vault transfers — all against **our own deployment** of the Squads v4
program on Clawd Chain, with browser-wallet signing only. The app never
holds, stores, or transmits a private key.

| | |
|---|---|
| Program (ours) | `7mTZGnBiUvSDRXnELXmMUKH77Jx4Mhxwo7w4VRbZ2hGy` |
| Chain | Clawd Chain |
| RPC | `https://rpc.clawdchain.trade` |
| Protocol | Squads v4 (`multisigCreateV2`, vault transactions, proposals) |

## Current status

- **Front end: built and protocol-tested.** Every instruction builder is
  byte-identical to the staged reference client (see "Verification"
  below); the full test suite passes.
- **Program deploy: PENDING.** As of 2026-12-05 the Squads program binary
  (SBPF V3, 753,144 B) is built and the deployer is funded, but the deploy
  has not landed yet — the build VM's outbound network is stalled and a
  retry loop is cycling (see `~/workspace/squads-clawdchain/DEPLOY.md` in
  the operator's workspace for the live record). Bunker Mode checks for
  the program account on load: until the deploy lands it shows a clear
  **"program deployment pending"** state and disables creation instead of
  erroring or pretending to work. An unreachable RPC is reported as
  exactly that — unknown state, not "not deployed".

## Features

- **Connect wallet** via wallet-standard (Phantom, Solflare, Backpack, …).
  Legacy injected providers are detected, but signing requires a
  wallet-standard build — the app says so rather than faking a flow.
- **Create a bunker** — add/remove member pubkeys (validated base58,
  duplicates rejected), threshold picker validated to `1..members`.
  New bunkers are *autonomous* (`config_authority = None`): after
  creation, only member votes can change anything. All members are
  created with full permissions (Initiate | Vote | Execute).
- **My bunkers** — scans the program's accounts for multisigs whose
  member list contains the connected wallet; shows threshold, member
  count, transaction count, and vault balance.
- **Bunker detail** — members + permission bits, config authority, vault
  address and balance.
- **Proposals for vault transfers** — a member with Initiate can propose
  a transfer (recipient + CLAWD amount, validated against the vault
  balance). The proposal is created in the same transaction as the vault
  transaction. Members can **approve** or **reject** while Active; once
  the status is Approved, a member with Execute can **execute** it.
  Transfers are decoded and displayed (amount + recipient) before anyone
  votes; anything that is not a plain system transfer is labelled
  "could not be decoded — inspect before voting" rather than guessed at.

### The one in-page key: the ephemeral create key

Squads requires the multisig *create key* (the PDA seed) to sign the
create transaction. Bunker Mode generates a fresh ed25519 keypair in the
browser for each new bunker, co-signs the single create transaction with
it, and discards it (the seed buffer is zeroed). It is never stored,
never leaves the page, and controls nothing after creation — it is not a
member and cannot sign for the vault. Your wallet remains the fee payer
and the only persistent signer.

## How instruction building works

Everything is hand-rolled in plain JS (`js/`), with **zero runtime
dependencies and no build step**:

- `js/base.js` — base58, borsh read/write, WebCrypto SHA-256/512, and a
  BigInt ed25519 implementation (PDA on-curve checks, create-key
  keygen/signing).
- `js/squads.js` — PDA derivations, Anchor instruction builders
  (`multisig_create_v2`, `vault_transaction_create`, `proposal_create`,
  `proposal_approve`, `proposal_reject`, `vault_transaction_execute`),
  the Squads `TransactionMessage` compiler, and parsers for the
  `Multisig`, `Proposal`, `VaultTransaction`, and `ProgramConfig`
  accounts — all following the Squads v4 IDL layouts.
- `js/tx.js` — legacy Solana transaction compilation and partial signing.
- `js/rpc.js` — a minimal JSON-RPC client for Clawd Chain.
- `js/wallet.js` — wallet-standard discovery + signing.
- `js/app.js` — the UI and flows.

**Why not the `@sqds/multisig` TS SDK?** Its helper layer does accept a
`programId` override, but it is a TypeScript/npm package that cannot be
consumed by a build-free static page without a bundler, and its defaults
target the upstream program (`SQDS4ep65…`). Bunker Mode instead mirrors
the operator's staged Python client (`squads_client.py`, hand-rolled
against the same IDL for this exact deployment), and the test suite
proves byte-equality. `PROGRAM_ID` in `js/squads.js` is ours everywhere —
there is no fallback to the upstream ID anywhere in the codebase.

## Verification

`test/test.mjs` (Node ≥ 18, no dependencies) checks, against reference
vectors generated by importing the Python reference client (solders):

- Anchor instruction + account discriminators re-derived from names;
- ed25519 keygen/sign/verify against a solders-produced signature;
- PDA derivations (program config, multisig, vault, transaction,
  proposal) equal to solders;
- **byte-equality of every instruction builder** (accounts, order,
  signer/writable flags, and data) and of the compiled transfer message;
- account parsers round-trip synthetic IDL-layout accounts, including
  transfer decoding and execute remaining-accounts derivation;
- legacy transaction compilation with a partial create-key signature
  that verifies over the compiled message.

Run it with `npm test`.

## Run locally

No build step. Serve the directory statically:

```sh
npm run serve          # http://localhost:8370 (node serve.mjs [port])
# or: python3 -m http.server -d . 8370
```

Then open the page, install a wallet-standard Solana wallet
(Phantom / Solflare / Backpack), point it at Clawd Chain if it asks for
a network, and connect. Creating and using bunkers requires the program
deploy to have landed (see "Current status") and the connected wallet to
hold a little CLAWD for transaction fees and account rent.

## Claim ceiling

- Clawd Chain is a development/test network. **CLAWD on Clawd Chain has
  no mainnet value**, and nothing in this app is a financial product.
- Bunker Mode is unaudited software talking to an unaudited deployment.
  Verify every address (program, multisig, vault, recipient) before
  signing.
- "Working" claims in this README are limited to what the test suite and
  the on-load program check actually prove; while the deploy is pending,
  live create/propose/execute flows are implemented and
  protocol-verified but not yet exercised on-chain.
