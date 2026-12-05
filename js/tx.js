// tx.js — legacy Solana transaction message compilation, serialization
// and partial signing (for the ephemeral create key). The connected
// wallet adds its own signature through wallet-standard afterwards.

import { concatBytes, base58Decode, shortvec, u8, ed25519Sign } from "./base.js";

// instructions: [{ programId, accounts: [{pubkey, isSigner, isWritable}], data }]
// Returns { messageBytes, signerPubkeys } with signers ordered as in the
// message header (writable signers first), matching Solana's compile rules.
export function compileTransactionMessage({ feePayer, instructions, recentBlockhash }) {
  const keyFlags = new Map(); // pubkey -> {isSigner, isWritable}
  const addKey = (pubkey, isSigner, isWritable) => {
    const cur = keyFlags.get(pubkey) ?? { isSigner: false, isWritable: false };
    cur.isSigner = cur.isSigner || isSigner;
    cur.isWritable = cur.isWritable || isWritable;
    keyFlags.set(pubkey, cur);
  };
  addKey(feePayer, true, true);
  for (const ix of instructions) {
    for (const a of ix.accounts) addKey(a.pubkey, a.isSigner, a.isWritable);
    addKey(ix.programId, false, false);
  }
  const entries = [...keyFlags.entries()];
  const signersW = entries.filter(([, f]) => f.isSigner && f.isWritable).map(([k]) => k);
  const signersR = entries.filter(([, f]) => f.isSigner && !f.isWritable).map(([k]) => k);
  const nonsW = entries.filter(([, f]) => !f.isSigner && f.isWritable).map(([k]) => k);
  const nonsR = entries.filter(([, f]) => !f.isSigner && !f.isWritable).map(([k]) => k);
  const accountKeys = [...signersW, ...signersR, ...nonsW, ...nonsR];
  const idx = new Map(accountKeys.map((k, i) => [k, i]));
  const header = Uint8Array.of(signersW.length + signersR.length, signersW.length, nonsW.length);
  const compiledIxs = instructions.map((ix) => concatBytes(
    u8(idx.get(ix.programId)),
    shortvec(ix.accounts.length),
    Uint8Array.from(ix.accounts.map((a) => idx.get(a.pubkey))),
    shortvec(ix.data.length),
    ix.data,
  ));
  const messageBytes = concatBytes(
    header,
    shortvec(accountKeys.length),
    ...accountKeys.map((k) => base58Decode(k)),
    base58Decode(recentBlockhash),
    shortvec(compiledIxs.length),
    ...compiledIxs,
  );
  return { messageBytes, signerPubkeys: accountKeys.slice(0, signersW.length + signersR.length), accountKeys };
}

// Serialize a full transaction: signature array (64B each, zero-filled
// for unsigned slots) followed by the message.
export function serializeTransaction(messageBytes, signerPubkeys, signaturesByPubkey) {
  const sigs = signerPubkeys.map((k) => signaturesByPubkey.get(k) ?? new Uint8Array(64));
  return concatBytes(shortvec(sigs.length), ...sigs, messageBytes);
}

export async function signWithSeed(seed32, messageBytes) {
  return ed25519Sign(seed32, messageBytes);
}
