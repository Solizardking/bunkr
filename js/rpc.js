// rpc.js — minimal JSON-RPC client for Clawd Chain.

import { RPC_URL } from "./squads.js";

let nextId = 1;

export async function rpc(method, params, rpcUrl = RPC_URL) {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
  });
  if (!res.ok) throw new Error(`RPC HTTP ${res.status} for ${method}`);
  const json = await res.json();
  if (json.error) throw new Error(`RPC ${method} error: ${JSON.stringify(json.error)}`);
  return json.result;
}

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function bytesToB64(bytes) {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

// Returns null when the account does not exist.
export async function getAccountInfo(pubkey) {
  const result = await rpc("getAccountInfo", [pubkey, { encoding: "base64", commitment: "confirmed" }]);
  if (!result || !result.value) return null;
  return {
    lamports: result.value.lamports,
    owner: result.value.owner,
    executable: result.value.executable,
    data: b64ToBytes(result.value.data[0]),
  };
}

export async function getBalance(pubkey) {
  const result = await rpc("getBalance", [pubkey, { commitment: "confirmed" }]);
  return BigInt(result.value);
}

export async function getProgramAccounts(programId, filters) {
  const result = await rpc("getProgramAccounts", [
    programId,
    { encoding: "base64", commitment: "confirmed", filters },
  ]);
  return result.map((entry) => ({
    pubkey: entry.pubkey,
    lamports: entry.account.lamports,
    owner: entry.account.owner,
    data: b64ToBytes(entry.account.data[0]),
  }));
}

export async function getLatestBlockhash() {
  const result = await rpc("getLatestBlockhash", [{ commitment: "finalized" }]);
  return result.value.blockhash;
}

export async function sendTransaction(txBytes) {
  return rpc("sendTransaction", [bytesToB64(txBytes), { encoding: "base64", maxRetries: 3 }]);
}

export async function confirmTransaction(signature, timeoutMs = 90_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const result = await rpc("getSignatureStatuses", [[signature], { searchTransactionHistory: false }]);
    const status = result.value[0];
    if (status) {
      if (status.err) throw new Error(`transaction failed on-chain: ${JSON.stringify(status.err)}`);
      if (status.confirmationStatus === "confirmed" || status.confirmationStatus === "finalized") {
        return status;
      }
    }
    await new Promise((r) => setTimeout(r, 2500));
  }
  throw new Error("transaction not confirmed within timeout (check the explorer)");
}
