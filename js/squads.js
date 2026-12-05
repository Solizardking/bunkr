// squads.js — Squads v4 instruction builders + account parsers for OUR
// deployment of the Squads multisig program on Clawd Chain.
//
// Every layout here mirrors the staged, verified Python client
// (~/workspace/squads-clawdchain/client/squads_client.py), which was
// hand-rolled against the Squads v4 IDL in refs/v4/sdk/multisig/idl/.
// The Node test suite (test/test.mjs) asserts byte-equality between
// these builders and that Python client for fixed inputs.
//
// The @sqds/multisig TS SDK's helper layer does accept a `programId`
// override, but it is a TypeScript/npm package that cannot be consumed
// by a build-free static page without a bundler, and its defaults point
// at the upstream program. Bunker Mode therefore hand-rolls against the
// IDL — and PROGRAM_ID below is OURS, everywhere, with no fallback.

import {
  concatBytes, base58Encode, base58Decode, u8, u16, u32, u64, vecOf,
  optPubkey, optString, Reader, findProgramAddress, sha256, utf8,
} from "./base.js";

export const PROGRAM_ID = "7mTZGnBiUvSDRXnELXmMUKH77Jx4Mhxwo7w4VRbZ2hGy";
export const PROGRAM_ID_BYTES = base58Decode(PROGRAM_ID);
export const SYSTEM_PROGRAM_ID = "11111111111111111111111111111111";
export const RPC_URL = "https://rpc.clawdchain.trade";
export const PERM_ALL = 0b111; // Initiate | Vote | Execute
export const LAMPORTS_PER_CLAWD = 1_000_000_000n;

// Anchor instruction discriminators: sha256("global:<name>")[0..8].
// Hardcoded from the verified Python client; test/test.mjs re-derives
// them from the names so a typo here fails the suite.
export const DISC = {
  multisig_create_v2: Uint8Array.from([0x32, 0xdd, 0xc7, 0x5d, 0x28, 0xf5, 0x8b, 0xe9]),
  vault_transaction_create: Uint8Array.from([0x30, 0xfa, 0x4e, 0xa8, 0xd0, 0xe2, 0xda, 0xd3]),
  proposal_create: Uint8Array.from([0xdc, 0x3c, 0x49, 0xe0, 0x1e, 0x6c, 0x4f, 0x9f]),
  proposal_approve: Uint8Array.from([0x90, 0x25, 0xa4, 0x88, 0xbc, 0xd8, 0x2a, 0xf8]),
  proposal_reject: Uint8Array.from([0xf3, 0x3e, 0x86, 0x9c, 0xe6, 0x6a, 0xf6, 0x87]),
  vault_transaction_execute: Uint8Array.from([0xc2, 0x08, 0xa1, 0x57, 0x99, 0xa4, 0x19, 0xab]),
};

// Anchor account discriminators: sha256("account:<Name>")[0..8].
export const ACCOUNT_DISC = {
  Multisig: "e07479ba44a14fec",
  Proposal: "1a5ebdbb74883521",
  VaultTransaction: "a8faa264510ea2cf",
  ProgramConfig: "c4d25ae790958c3f",
};

const pk = (base58) => base58Decode(base58);
const meta = (pubkey, isSigner, isWritable) => ({ pubkey, isSigner, isWritable });

// ------------------------------------------------------------- PDA math

export async function programConfigPda() {
  const { address } = await findProgramAddress([utf8("multisig"), utf8("program_config")], PROGRAM_ID_BYTES);
  return base58Encode(address);
}

export async function multisigPda(createKeyBase58) {
  const { address } = await findProgramAddress(
    [utf8("multisig"), utf8("multisig"), pk(createKeyBase58)], PROGRAM_ID_BYTES);
  return base58Encode(address);
}

export async function vaultPda(multisigBase58, index = 0) {
  const { address } = await findProgramAddress(
    [utf8("multisig"), pk(multisigBase58), utf8("vault"), Uint8Array.of(index)], PROGRAM_ID_BYTES);
  return base58Encode(address);
}

export async function transactionPda(multisigBase58, index) {
  const { address } = await findProgramAddress(
    [utf8("multisig"), pk(multisigBase58), utf8("transaction"), u64(index)], PROGRAM_ID_BYTES);
  return base58Encode(address);
}

export async function proposalPda(multisigBase58, index) {
  const { address } = await findProgramAddress(
    [utf8("multisig"), pk(multisigBase58), utf8("transaction"), u64(index), utf8("proposal")], PROGRAM_ID_BYTES);
  return base58Encode(address);
}

// ------------------------------------------------- instruction builders
// Account order and arg encoding follow squads_client.py exactly.

export async function ixMultisigCreate({ creator, createKey, treasury, members, threshold }) {
  const memberBytes = vecOf(members.map((m) => concatBytes(pk(m), u8(PERM_ALL))));
  const args = concatBytes(
    optPubkey(null),            // config_authority: None -> autonomous multisig
    u16(threshold),
    memberBytes,
    u32(0),                     // time_lock
    optPubkey(null),            // rent_collector
    optString(null),            // memo
  );
  const multisig = await multisigPda(createKey);
  return {
    programId: PROGRAM_ID,
    accounts: [
      meta(await programConfigPda(), false, false),
      meta(treasury, false, true),
      meta(multisig, false, true),
      meta(createKey, true, false),
      meta(creator, true, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: concatBytes(DISC.multisig_create_v2, args),
  };
}

// Compile a Squads TransactionMessage (borsh) for a single instruction
// whose signer is the vault PDA — mirrors compile_message() in the
// Python client.
export function compileMessage({ programId, accounts, data }) {
  const signersW = accounts.filter((a) => a.isSigner && a.isWritable);
  const signersR = accounts.filter((a) => a.isSigner && !a.isWritable);
  const nonsW = accounts.filter((a) => !a.isSigner && a.isWritable);
  const nonsR = accounts.filter((a) => !a.isSigner && !a.isWritable);
  const ordered = [...signersW, ...signersR, ...nonsW, ...nonsR];
  const accountKeys = [...ordered.map((a) => a.pubkey), programId];
  const idx = new Map(accountKeys.map((k, i) => [k, i]));
  const compiled = concatBytes(
    u8(idx.get(programId)),
    vecOf(accounts.map((a) => u8(idx.get(a.pubkey)))),
    vecOf([...data].map((b) => u8(b))),
  );
  return concatBytes(
    u8(signersW.length + signersR.length),
    u8(signersW.length),
    u8(nonsW.length),
    vecOf(accountKeys.map((k) => pk(k))),
    vecOf([compiled]),
    vecOf([]), // address table lookups
  );
}

// A plain system-program transfer out of the vault (vault is the signer
// inside the message; the multisig program signs for it at execution).
export function transferMessageBytes({ vault, recipient, lamports }) {
  const data = concatBytes(u32(2), u64(lamports)); // SystemInstruction::Transfer
  return compileMessage({
    programId: SYSTEM_PROGRAM_ID,
    accounts: [meta(vault, true, true), meta(recipient, false, true)],
    data,
  });
}

export async function ixVaultTransactionCreate({ creator, multisig, index, messageBytes }) {
  const args = concatBytes(
    u8(0),                      // vault_index
    u8(0),                      // ephemeral_signers
    vecOf([...messageBytes].map((b) => u8(b))),
    optString(null),            // memo
  );
  return {
    programId: PROGRAM_ID,
    accounts: [
      meta(multisig, false, true),
      meta(await transactionPda(multisig, index), false, true),
      meta(creator, true, false),
      meta(creator, true, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: concatBytes(DISC.vault_transaction_create, args),
  };
}

export async function ixProposalCreate({ creator, multisig, index }) {
  const args = concatBytes(u64(index), u8(0)); // draft = false -> Active
  return {
    programId: PROGRAM_ID,
    accounts: [
      meta(multisig, false, false),
      meta(await proposalPda(multisig, index), false, true),
      meta(creator, true, false),
      meta(creator, true, true),
      meta(SYSTEM_PROGRAM_ID, false, false),
    ],
    data: concatBytes(DISC.proposal_create, args),
  };
}

export async function ixProposalApprove({ member, multisig, index }) {
  return {
    programId: PROGRAM_ID,
    accounts: [
      meta(multisig, false, false),
      meta(member, true, true),
      meta(await proposalPda(multisig, index), false, true),
    ],
    data: concatBytes(DISC.proposal_approve, optString(null)),
  };
}

export async function ixProposalReject({ member, multisig, index }) {
  return {
    programId: PROGRAM_ID,
    accounts: [
      meta(multisig, false, false),
      meta(member, true, true),
      meta(await proposalPda(multisig, index), false, true),
    ],
    data: concatBytes(DISC.proposal_reject, optString(null)),
  };
}

// messageAccounts: remaining accounts derived from the stored
// VaultTransaction message (see executeRemainingAccounts).
export async function ixVaultTransactionExecute({ member, multisig, index, messageAccounts }) {
  return {
    programId: PROGRAM_ID,
    accounts: [
      meta(multisig, false, false),
      meta(await proposalPda(multisig, index), false, true),
      meta(await transactionPda(multisig, index), false, false),
      meta(member, true, false),
      ...messageAccounts,
    ],
    data: DISC.vault_transaction_execute,
  };
}

// Derive the remaining accounts for vault_transaction_execute from a
// parsed VaultTransaction message. The vault PDA (account_keys[0] by
// construction) is forced non-signer — the program signs for it.
export function executeRemainingAccounts(parsedTx, vaultBase58) {
  const { numSigners, numWritableSigners, numWritableNonSigners, accountKeys } = parsedTx.message;
  return accountKeys.map((key, i) => {
    const isSigner = i < numSigners && key !== vaultBase58;
    let isWritable;
    if (i < numSigners) isWritable = i < numWritableSigners;
    else isWritable = i - numSigners < numWritableNonSigners;
    return meta(key, isSigner, isWritable);
  });
}

// ------------------------------------------------------ account parsers
// Layouts from the v4 IDL account types (see test for round-trip proof).

export function parseProgramConfig(data) {
  const r = new Reader(data);
  r.take(8);
  const authority = base58Encode(r.pubkey());
  const fee = r.u64();
  const treasury = base58Encode(r.pubkey());
  return { authority, multisigCreationFee: fee, treasury };
}

export function parseMultisig(data) {
  const r = new Reader(data);
  r.take(8);
  const createKey = base58Encode(r.pubkey());
  const configAuthority = base58Encode(r.pubkey());
  const threshold = r.u16();
  const timeLock = r.u32();
  const transactionIndex = r.u64();
  const staleTransactionIndex = r.u64();
  const rentCollector = r.optPubkey();
  const bump = r.u8();
  const members = r.vec((rr) => ({ key: base58Encode(rr.pubkey()), permissions: rr.u8() }));
  return {
    createKey, configAuthority, threshold, timeLock, transactionIndex,
    staleTransactionIndex,
    rentCollector: rentCollector ? base58Encode(rentCollector) : null,
    bump, members,
  };
}

const PROPOSAL_STATUS = ["Draft", "Active", "Rejected", "Approved", "Executing", "Executed", "Cancelled"];

export function parseProposal(data) {
  const r = new Reader(data);
  r.take(8);
  const multisig = base58Encode(r.pubkey());
  const transactionIndex = r.u64();
  const statusOrd = r.u8();
  const status = PROPOSAL_STATUS[statusOrd] ?? `Unknown(${statusOrd})`;
  let statusTimestamp = null;
  if (status !== "Executing") statusTimestamp = r.i64();
  const bump = r.u8();
  const approved = r.vec((rr) => base58Encode(rr.pubkey()));
  const rejected = r.vec((rr) => base58Encode(rr.pubkey()));
  const cancelled = r.vec((rr) => base58Encode(rr.pubkey()));
  return { multisig, transactionIndex, status, statusTimestamp, bump, approved, rejected, cancelled };
}

export function parseVaultTransaction(data) {
  const r = new Reader(data);
  r.take(8);
  const multisig = base58Encode(r.pubkey());
  const creator = base58Encode(r.pubkey());
  const index = r.u64();
  const bump = r.u8();
  const vaultIndex = r.u8();
  const vaultBump = r.u8();
  const ephemeralSignerBumps = r.bytesVec();
  const numSigners = r.u8();
  const numWritableSigners = r.u8();
  const numWritableNonSigners = r.u8();
  const accountKeys = r.vec((rr) => base58Encode(rr.pubkey()));
  const instructions = r.vec((rr) => {
    const programIdIndex = rr.u8();
    const accountIndexes = [...rr.bytesVec()];
    const ixData = rr.bytesVec();
    return { programIdIndex, accountIndexes, data: ixData };
  });
  const lookups = r.vec((rr) => {
    const accountKey = base58Encode(rr.pubkey());
    const writableIndexes = [...rr.bytesVec()];
    const readonlyIndexes = [...rr.bytesVec()];
    return { accountKey, writableIndexes, readonlyIndexes };
  });
  return {
    multisig, creator, index, bump, vaultIndex, vaultBump, ephemeralSignerBumps,
    message: { numSigners, numWritableSigners, numWritableNonSigners, accountKeys, instructions, addressTableLookups: lookups },
  };
}

// If the stored message is a single system-program transfer, decode it
// for display. Returns null for anything else (shown as raw in the UI).
export function decodeTransfer(parsedTx) {
  const m = parsedTx.message;
  if (m.instructions.length !== 1) return null;
  const ix = m.instructions[0];
  const programId = m.accountKeys[ix.programIdIndex];
  if (programId !== SYSTEM_PROGRAM_ID) return null;
  if (ix.data.length !== 12) return null;
  const dv = new DataView(ix.data.buffer, ix.data.byteOffset, 12);
  if (dv.getUint32(0, true) !== 2) return null;
  const lamports = dv.getBigUint64(4, true);
  // transfer accounts: [from (vault), to]
  if (ix.accountIndexes.length < 2) return null;
  return {
    from: m.accountKeys[ix.accountIndexes[0]],
    to: m.accountKeys[ix.accountIndexes[1]],
    lamports,
  };
}

export async function accountDiscriminator(name) {
  const h = await sha256(utf8(`account:${name}`));
  return h.slice(0, 8);
}

export async function instructionDiscriminator(name) {
  const h = await sha256(utf8(`global:${name}`));
  return h.slice(0, 8);
}
