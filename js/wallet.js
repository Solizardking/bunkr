// wallet.js — wallet-standard discovery with legacy injected-provider
// fallbacks (Phantom / Solflare / Backpack). Bunker Mode never holds
// keys: all signing happens inside the user's wallet. The one exception
// is the ephemeral multisig create key, generated in-page per bunker,
// used to co-sign exactly one create transaction, and never persisted
// (see app.js / tx.js).

import { bytesToB64 } from "./rpc.js";

const discovered = new Map(); // name -> wallet-standard wallet object

function registerWallet(wallet) {
  try {
    if (wallet && wallet.name && !discovered.has(wallet.name)) {
      discovered.set(wallet.name, wallet);
    }
  } catch { /* ignore malformed registrations */ }
}

const appApi = Object.freeze({
  register: (...wallets) => { wallets.forEach(registerWallet); },
});

// Ask already-loaded wallet extensions to register, and listen for any
// that load later.
export function initWalletDiscovery() {
  window.addEventListener("wallet-standard:register-wallet", (event) => {
    const detail = event.detail;
    try {
      if (typeof detail === "function") detail(appApi);
      else if (detail && typeof detail.register === "function") detail.register(appApi);
    } catch { /* ignore */ }
  });
  window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: appApi }));
}

function standardWallets() {
  return [...discovered.values()].filter((w) =>
    (w.features?.["standard:connect"] || w.features?.["solana:connect"]) &&
    (w.features?.["solana:signTransaction"] || w.features?.["solana:signAndSendTransaction"]));
}

function legacyProviders() {
  const out = [];
  const candidates = [
    ["Phantom", window.phantom?.solana],
    ["Solflare", window.solflare],
    ["Backpack", window.backpack],
  ];
  for (const [name, provider] of candidates) {
    if (provider && (provider.isPhantom || provider.isSolflare || provider.isBackpack || name)) {
      if (typeof provider.connect === "function") out.push({ name, provider });
    }
  }
  return out;
}

export function listWallets() {
  const std = standardWallets().map((w) => ({ kind: "standard", name: w.name, icon: w.icon, ref: w }));
  const stdNames = new Set(std.map((w) => w.name.toLowerCase()));
  const legacy = legacyProviders()
    .filter((l) => !stdNames.has(l.name.toLowerCase()))
    .map((l) => ({ kind: "legacy", name: l.name, icon: null, ref: l.provider }));
  return [...std, ...legacy];
}

// Connects and returns a session:
// { name, address, signTransaction(txBytes)->txBytes, signAndSendTransaction(txBytes)->signatureBytes }
export async function connectWallet(entry) {
  if (entry.kind === "standard") {
    const wallet = entry.ref;
    const feature = wallet.features["standard:connect"] ?? wallet.features["solana:connect"];
    const { accounts } = await feature.connect();
    const account = accounts.find((a) => a.features?.includes("solana:signTransaction") || true) ?? accounts[0];
    if (!account) throw new Error("wallet returned no account");
    const address = account.address;
    const signTxFeature = wallet.features["solana:signTransaction"];
    const signAndSendFeature = wallet.features["solana:signAndSendTransaction"];
    return {
      name: wallet.name,
      address,
      async signTransaction(txBytes) {
        if (!signTxFeature) throw new Error(`${wallet.name} does not support signTransaction`);
        const outputs = await signTxFeature.signTransaction({ account, transaction: txBytes });
        const out = Array.isArray(outputs) ? outputs[0] : outputs;
        return out.signedTransaction;
      },
      async signAndSendTransaction(txBytes) {
        if (signAndSendFeature) {
          const outputs = await signAndSendFeature.signAndSendTransaction({ account, transaction: txBytes });
          const out = Array.isArray(outputs) ? outputs[0] : outputs;
          return out.signature; // Uint8Array; caller base58-encodes if needed
        }
        const signed = await this.signTransaction(txBytes);
        const { sendTransaction } = await import("./rpc.js");
        return sendTransaction(signed);
      },
    };
  }
  // Legacy injected provider (Phantom-style interface). Current Phantom,
  // Solflare and Backpack builds all register via wallet-standard, so
  // this branch only fires for older builds. Those expect web3.js
  // Transaction objects rather than the raw bytes this build-free app
  // produces, so signing is reported as unsupported instead of being
  // faked — connect still works so the user can see their address.
  const provider = entry.ref;
  const resp = await provider.connect();
  const address = (resp?.publicKey ?? provider.publicKey).toString();
  const unsupported = () => {
    throw new Error(
      `${entry.name} connected via its legacy interface, which this build-free app cannot sign through. ` +
      "Update the wallet extension (current builds register via wallet-standard) and reconnect.");
  };
  return {
    name: entry.name,
    address,
    async signTransaction() { unsupported(); },
    async signAndSendTransaction() { unsupported(); },
  };
}

export { bytesToB64 };
