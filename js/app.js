// app.js — Bunker Mode UI.
//
// Flows: connect wallet (wallet-standard) -> create a bunker (Squads
// multisigCreateV2 against OUR program) -> list bunkers the wallet is a
// member of -> bunker detail with vault-transfer proposals:
// propose (vaultTransactionCreate + proposalCreate in one tx) ->
// approve / reject -> execute when the threshold is met.
//
// All signing happens in the user's wallet, except the ephemeral create
// key: a fresh ed25519 keypair generated in-page for each new bunker,
// used to co-sign the single create transaction (Squads requires the
// create key as a signer), then discarded. It is never stored, never
// sent anywhere, and controls nothing after creation (it is only the
// multisig PDA seed).

import {
  base58Encode, base58Decode, hexToBytes, isValidPubkey, randomBytes,
  ed25519PublicKey, ed25519Sign,
} from "./base.js";
import * as sq from "./squads.js";
import { compileTransactionMessage, serializeTransaction } from "./tx.js";
import * as rpc from "./rpc.js";
import { initWalletDiscovery, listWallets, connectWallet } from "./wallet.js";

const $ = (id) => document.getElementById(id);
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-6)}` : a);
const fmtClawd = (lamports) => {
  const v = BigInt(lamports);
  const whole = v / sq.LAMPORTS_PER_CLAWD;
  const frac = (v % sq.LAMPORTS_PER_CLAWD).toString().padStart(9, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : `${whole}`;
};

let session = null;          // connected wallet session
let programState = "loading"; // loading | live | pending | rpc-error
let programConfig = null;     // parsed ProgramConfig, when present
let myBunkers = [];           // [{ address, data: parsedMultisig, vault, vaultLamports }]
let selected = null;          // selected bunker address

function toast(message, isError = false) {
  const el = $("toast");
  el.textContent = message;
  el.className = `toast${isError ? " error" : ""}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add("hidden"), 6000);
}

// ------------------------------------------------------------- signing

// Builds a legacy transaction from instructions, co-signs with any
// ephemeral seed signers, has the wallet sign, sends and confirms.
// Returns the base58 signature.
async function submitTx(instructions, extraSeedSigners = []) {
  if (!session) throw new Error("connect a wallet first");
  const blockhash = await rpc.getLatestBlockhash();
  const { messageBytes, signerPubkeys } = compileTransactionMessage({
    feePayer: session.address, instructions, recentBlockhash: blockhash,
  });
  const signatures = new Map();
  for (const { pubkey, seed } of extraSeedSigners) {
    signatures.set(pubkey, await ed25519Sign(seed, messageBytes));
  }
  const wire = serializeTransaction(messageBytes, signerPubkeys, signatures);
  let signature;
  if (session.signTransaction) {
    const signed = await session.signTransaction(wire);
    signature = await rpc.sendTransaction(signed);
  } else {
    const out = await session.signAndSendTransaction(wire);
    signature = typeof out === "string" ? out : base58Encode(out);
  }
  await rpc.confirmTransaction(signature);
  return signature;
}

// -------------------------------------------------------- program state

async function checkProgram() {
  const banner = $("program-status");
  try {
    const info = await rpc.getAccountInfo(sq.PROGRAM_ID);
    if (!info || !info.executable) {
      programState = "pending";
      banner.className = "status-banner status-pending";
      banner.innerHTML =
        "<strong>Program deployment pending.</strong> Our Squads program " +
        `<code>${sq.PROGRAM_ID}</code> is not on Clawd Chain yet, so bunkers cannot be created ` +
        "until the deploy lands. You can still connect a wallet — everything else stays " +
        "disabled rather than pretending to work.";
      updateCreateButton();
      return;
    }
    const cfgInfo = await rpc.getAccountInfo(await sq.programConfigPda());
    programConfig = cfgInfo ? sq.parseProgramConfig(cfgInfo.data) : null;
    programState = "live";
    banner.className = "status-banner status-live";
    banner.innerHTML = programConfig
      ? "<strong>Program live.</strong> Squads v4 is deployed on Clawd Chain and the program config is initialized — you can create a bunker."
      : "<strong>Program live, config pending.</strong> The program is deployed, but its one-time program config has not been initialized yet, so creation is unavailable until that lands.";
  } catch (e) {
    programState = "rpc-error";
    banner.className = "status-banner status-error";
    banner.innerHTML =
      "<strong>Clawd Chain RPC unreachable.</strong> Could not read " +
      `<code>${sq.RPC_URL}</code> from this browser (${e.message}). ` +
      "Bunker state is unknown — not the same as 'not deployed'.";
  }
  updateCreateButton();
}

// -------------------------------------------------------------- wallet

function renderWalletList() {
  const list = $("wallet-list");
  const wallets = listWallets();
  list.innerHTML = "";
  if (wallets.length === 0) {
    const div = document.createElement("div");
    div.className = "none";
    div.textContent = "No Solana wallet detected. Install Phantom, Solflare or Backpack and reload.";
    list.appendChild(div);
    return;
  }
  for (const w of wallets) {
    const btn = document.createElement("button");
    if (w.icon) { const img = document.createElement("img"); img.src = w.icon; img.alt = ""; btn.appendChild(img); }
    const span = document.createElement("span");
    span.textContent = w.name;
    btn.appendChild(span);
    btn.onclick = async () => {
      list.classList.add("hidden");
      try {
        session = await connectWallet(w);
        $("connect-btn").classList.add("hidden");
        $("wallet-connected").classList.remove("hidden");
        $("wallet-name").textContent = session.name;
        $("wallet-address").textContent = short(session.address);
        $("wallet-address").title = session.address;
        prefillFirstMember();
        updateCreateButton();
        await loadMyBunkers();
      } catch (e) {
        toast(`Connect failed: ${e.message}`, true);
      }
    };
    list.appendChild(btn);
  }
}

// -------------------------------------------------------------- create

function memberInputs() { return [...document.querySelectorAll("#member-rows input")]; }

function addMemberRow(value = "") {
  const row = document.createElement("div");
  row.className = "member-row";
  const input = document.createElement("input");
  input.type = "text";
  input.placeholder = "Member pubkey (base58)";
  input.value = value;
  input.spellcheck = false;
  input.addEventListener("input", validateCreateForm);
  const del = document.createElement("button");
  del.type = "button";
  del.className = "btn btn-ghost btn-danger";
  del.textContent = "Remove";
  del.onclick = () => { row.remove(); validateCreateForm(); };
  row.append(input, del);
  $("member-rows").appendChild(row);
  validateCreateForm();
}

function prefillFirstMember() {
  const inputs = memberInputs();
  if (session && inputs.length > 0 && !inputs[0].value) {
    inputs[0].value = session.address;
    validateCreateForm();
  }
}

function validateCreateForm() {
  const inputs = memberInputs();
  const values = inputs.map((i) => i.value.trim());
  let valid = values.length > 0;
  const seen = new Set();
  inputs.forEach((input, i) => {
    const v = values[i];
    const bad = !isValidPubkey(v) || seen.has(v);
    if (v) seen.add(v);
    input.classList.toggle("invalid", v !== "" && bad);
    if (bad || v === "") valid = false;
  });
  const th = $("threshold");
  th.max = String(Math.max(values.length, 1));
  const thVal = Number(th.value);
  const thValid = Number.isInteger(thVal) && thVal >= 1 && thVal <= values.length;
  th.classList.toggle("invalid", !thValid);
  $("threshold-hint").textContent = values.length
    ? `of ${values.length} member${values.length === 1 ? "" : "s"}`
    : "";
  updateCreateButton(valid && thValid);
  return valid && thValid;
}

function updateCreateButton(formValid = null) {
  const btn = $("create-btn");
  const ok = session && programState === "live" && programConfig &&
    (formValid ?? validateCreateFormSafe());
  btn.disabled = !ok;
}
function validateCreateFormSafe() {
  // Avoid recursive update loops: validateCreateForm calls updateCreateButton.
  const inputs = memberInputs();
  const values = inputs.map((i) => i.value.trim()).filter(Boolean);
  const thVal = Number($("threshold").value);
  return values.length > 0 && values.every(isValidPubkey) &&
    new Set(values).size === values.length &&
    Number.isInteger(thVal) && thVal >= 1 && thVal <= values.length;
}

async function createBunker() {
  const result = $("create-result");
  result.className = "result hidden";
  const members = memberInputs().map((i) => i.value.trim());
  const threshold = Number($("threshold").value);
  const btn = $("create-btn");
  btn.disabled = true;
  btn.textContent = "Creating… check your wallet";
  try {
    // Fresh ephemeral create key: seed -> pubkey, co-signs the create tx,
    // then is dropped. Only its pubkey (the PDA seed) is ever shown.
    const seed = randomBytes(32);
    const createKey = base58Encode(await ed25519PublicKey(seed));
    const ix = await sq.ixMultisigCreate({
      creator: session.address,
      createKey,
      treasury: programConfig.treasury,
      members,
      threshold,
    });
    const signature = await submitTx([ix], [{ pubkey: createKey, seed }]);
    seed.fill(0);
    const multisig = await sq.multisigPda(createKey);
    const vault = await sq.vaultPda(multisig, 0);
    result.className = "result";
    result.innerHTML =
      `<strong>Bunker created.</strong><br>` +
      `Multisig: <code>${multisig}</code><br>` +
      `Vault (fund this address): <code>${vault}</code><br>` +
      `Transaction: <code>${signature}</code>`;
    toast("Bunker created");
    await loadMyBunkers();
    selectBunker(multisig);
  } catch (e) {
    result.className = "result error";
    result.textContent = `Create failed: ${e.message}`;
  } finally {
    btn.textContent = "Create bunker";
    updateCreateButton();
  }
}

// ------------------------------------------------------------ my bunkers

async function loadMyBunkers() {
  const list = $("bunker-list");
  if (!session) { list.innerHTML = '<p class="muted">Connect a wallet to see the bunkers it belongs to.</p>'; return; }
  if (programState === "pending") { list.innerHTML = '<p class="muted">Program deployment pending — no bunkers can exist yet.</p>'; return; }
  list.innerHTML = '<p class="muted">Scanning the program for your bunkers…</p>';
  try {
    const discBytes = hexToBytes(sq.ACCOUNT_DISC.Multisig);
    const accounts = await rpc.getProgramAccounts(sq.PROGRAM_ID, [
      { memcmp: { offset: 0, bytes: base58Encode(discBytes) } },
    ]);
    const mine = [];
    for (const acc of accounts) {
      let parsed;
      try { parsed = sq.parseMultisig(acc.data); } catch { continue; }
      if (!parsed.members.some((m) => m.key === session.address)) continue;
      const vault = await sq.vaultPda(acc.pubkey, 0);
      let vaultLamports = 0n;
      try { vaultLamports = await rpc.getBalance(vault); } catch { /* leave 0 */ }
      mine.push({ address: acc.pubkey, data: parsed, vault, vaultLamports });
    }
    myBunkers = mine;
    if (mine.length === 0) {
      list.innerHTML = '<p class="muted">This wallet is not a member of any bunker yet. Create the first one.</p>';
      return;
    }
    list.innerHTML = "";
    for (const b of mine) {
      const btn = document.createElement("button");
      btn.className = "bunker-item";
      btn.innerHTML =
        `<span class="row"><span class="addr">${b.address}</span>` +
        `<span class="meta">vault ${fmtClawd(b.vaultLamports)} CLAWD</span></span>` +
        `<span class="row"><span class="meta">threshold ${b.data.threshold} of ${b.data.members.length} members</span>` +
        `<span class="meta">${b.data.transactionIndex} transaction(s)</span></span>`;
      btn.onclick = () => selectBunker(b.address);
      list.appendChild(btn);
    }
  } catch (e) {
    list.innerHTML = `<p class="muted">Scan failed: ${e.message}</p>`;
  }
}

// --------------------------------------------------------------- detail

const PERM_NAMES = [[1, "Initiate"], [2, "Vote"], [4, "Execute"]];
const permLabel = (mask) => PERM_NAMES.filter(([bit]) => mask & bit).map(([, n]) => n).join(", ") || "none";

async function selectBunker(address) {
  selected = address;
  const detail = $("bunker-detail");
  detail.classList.remove("hidden");
  detail.innerHTML = '<p class="muted">Loading bunker…</p>';
  detail.scrollIntoView({ behavior: "smooth", block: "start" });
  try {
    const info = await rpc.getAccountInfo(address);
    if (!info) { detail.innerHTML = '<p class="muted">Bunker account not found on-chain.</p>'; return; }
    const ms = sq.parseMultisig(info.data);
    const vault = await sq.vaultPda(address, 0);
    const vaultLamports = await rpc.getBalance(vault).catch(() => 0n);
    const isMember = session && ms.members.some((m) => m.key === session.address);
    const myPerms = isMember ? ms.members.find((m) => m.key === session.address).permissions : 0;

    detail.innerHTML = "";
    const head = document.createElement("div");
    head.innerHTML =
      `<h2>Bunker</h2>` +
      `<div class="kv">` +
      `<div><span>Multisig</span><code>${address}</code></div>` +
      `<div><span>Vault (index 0)</span><code>${vault}</code></div>` +
      `<div><span>Vault balance</span>${fmtClawd(vaultLamports)} CLAWD</div>` +
      `<div><span>Threshold</span>${ms.threshold} of ${ms.members.length}</div>` +
      `<div><span>Config authority</span><code>${ms.configAuthority === "11111111111111111111111111111111" ? "none (autonomous)" : ms.configAuthority}</code></div>` +
      `<div><span>Transactions</span>${ms.transactionIndex}</div>` +
      `</div>` +
      `<h3>Members</h3>`;
    detail.appendChild(head);
    const table = document.createElement("table");
    table.className = "members";
    table.innerHTML = "<tr><th>Member</th><th>Permissions</th></tr>" +
      ms.members.map((m) =>
        `<tr><td><code>${m.key}</code>${session && m.key === session.address ? " (you)" : ""}</td><td>${permLabel(m.permissions)}</td></tr>`).join("");
    detail.appendChild(table);

    // Propose a vault transfer.
    if (isMember && (myPerms & 1)) {
      const formTitle = document.createElement("h3");
      formTitle.textContent = "Propose a vault transfer";
      detail.appendChild(formTitle);
      const form = document.createElement("div");
      form.className = "propose-form";
      form.innerHTML =
        `<input class="recipient" placeholder="Recipient pubkey" spellcheck="false">` +
        `<input class="amount" placeholder="Amount (CLAWD)" inputmode="decimal">` +
        `<button class="btn btn-primary" type="button">Propose</button>`;
      const [recipInput, amountInput, proposeBtn] = form.children;
      proposeBtn.onclick = async () => {
        const recipient = recipInput.value.trim();
        const lamports = parseClawdAmount(amountInput.value.trim());
        if (!isValidPubkey(recipient)) return toast("Recipient is not a valid pubkey", true);
        if (lamports === null || lamports <= 0n) return toast("Enter a valid amount", true);
        if (lamports > vaultLamports) return toast("Amount exceeds the vault balance", true);
        proposeBtn.disabled = true;
        try {
          const index = ms.transactionIndex + 1n;
          const messageBytes = sq.transferMessageBytes({ vault, recipient, lamports });
          const ix1 = await sq.ixVaultTransactionCreate({ creator: session.address, multisig: address, index, messageBytes });
          const ix2 = await sq.ixProposalCreate({ creator: session.address, multisig: address, index });
          const sig = await submitTx([ix1, ix2]);
          toast(`Proposal #${index} created (${short(sig)})`);
          await selectBunker(address);
        } catch (e) {
          toast(`Propose failed: ${e.message}`, true);
        } finally { proposeBtn.disabled = false; }
      };
      detail.appendChild(form);
    } else if (session && !isMember) {
      const note = document.createElement("p");
      note.className = "muted";
      note.textContent = "Your connected wallet is not a member of this bunker, so you can view but not act.";
      detail.appendChild(note);
    }

    const propTitle = document.createElement("h3");
    propTitle.textContent = "Proposals";
    detail.appendChild(propTitle);
    const propContainer = document.createElement("div");
    detail.appendChild(propContainer);
    await renderProposals(propContainer, address, ms, vault, isMember, myPerms);
  } catch (e) {
    detail.innerHTML = `<p class="muted">Failed to load bunker: ${e.message}</p>`;
  }
}

function parseClawdAmount(s) {
  if (!/^\d+(\.\d{1,9})?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  return BigInt(whole) * sq.LAMPORTS_PER_CLAWD + BigInt(frac.padEnd(9, "0") || "0");
}

async function renderProposals(container, multisigAddr, ms, vault, isMember, myPerms) {
  container.innerHTML = '<p class="muted">Loading proposals…</p>';
  try {
    const proposals = await rpc.getProgramAccounts(sq.PROGRAM_ID, [
      { memcmp: { offset: 0, bytes: base58Encode(hexToBytes(sq.ACCOUNT_DISC.Proposal)) } },
      { memcmp: { offset: 8, bytes: multisigAddr } },
    ]);
    if (proposals.length === 0) { container.innerHTML = '<p class="muted">No proposals yet.</p>'; return; }
    const parsed = proposals
      .map((p) => { try { return sq.parseProposal(p.data); } catch { return null; } })
      .filter(Boolean)
      .sort((a, b) => Number(b.transactionIndex - a.transactionIndex));
    container.innerHTML = "";
    for (const prop of parsed) {
      const el = document.createElement("div");
      el.className = "proposal";
      let transfer = null;
      try {
        const txAddr = await sq.transactionPda(multisigAddr, prop.transactionIndex);
        const txInfo = await rpc.getAccountInfo(txAddr);
        if (txInfo) transfer = sq.decodeTransfer(sq.parseVaultTransaction(txInfo.data));
      } catch { /* display without decoded transfer */ }
      const approvedCount = prop.approved.length;
      const statusClass = prop.status.toLowerCase();
      el.innerHTML =
        `<div class="row"><strong>Proposal #${prop.transactionIndex}</strong>` +
        `<span class="pill ${statusClass}">${prop.status}</span></div>` +
        (transfer
          ? `<p>Transfer <strong>${fmtClawd(transfer.lamports)} CLAWD</strong> from the vault to <code>${transfer.to}</code></p>`
          : `<p class="muted">Transaction contents could not be decoded as a simple transfer — inspect the transaction account before voting.</p>`) +
        `<p class="muted">Approvals: ${approvedCount} of ${ms.threshold} needed` +
        (prop.approved.length ? ` · approved by ${prop.approved.map(short).join(", ")}` : "") +
        (prop.rejected.length ? ` · rejected by ${prop.rejected.map(short).join(", ")}` : "") + `</p>`;
      if (isMember && session) {
        const actions = document.createElement("div");
        actions.className = "actions";
        const alreadyApproved = prop.approved.includes(session.address);
        const alreadyRejected = prop.rejected.includes(session.address);
        if (prop.status === "Active" && (myPerms & 2)) {
          if (!alreadyApproved) actions.appendChild(actionBtn("Approve", async () => {
            const ix = await sq.ixProposalApprove({ member: session.address, multisig: multisigAddr, index: prop.transactionIndex });
            await submitTx([ix]);
            toast(`Approved proposal #${prop.transactionIndex}`);
            await selectBunker(multisigAddr);
          }));
          if (!alreadyRejected) actions.appendChild(actionBtn("Reject", async () => {
            const ix = await sq.ixProposalReject({ member: session.address, multisig: multisigAddr, index: prop.transactionIndex });
            await submitTx([ix]);
            toast(`Rejected proposal #${prop.transactionIndex}`);
            await selectBunker(multisigAddr);
          }, "btn-danger"));
        }
        if (prop.status === "Approved" && (myPerms & 4)) {
          actions.appendChild(actionBtn("Execute", async () => {
            const txAddr = await sq.transactionPda(multisigAddr, prop.transactionIndex);
            const txInfo = await rpc.getAccountInfo(txAddr);
            if (!txInfo) throw new Error("transaction account not found");
            const parsedTx = sq.parseVaultTransaction(txInfo.data);
            const messageAccounts = sq.executeRemainingAccounts(parsedTx, vault);
            const ix = await sq.ixVaultTransactionExecute({
              member: session.address, multisig: multisigAddr, index: prop.transactionIndex, messageAccounts,
            });
            await submitTx([ix]);
            toast(`Executed proposal #${prop.transactionIndex}`);
            await selectBunker(multisigAddr);
          }));
        }
        if (actions.children.length) el.appendChild(actions);
      }
      container.appendChild(el);
    }
  } catch (e) {
    container.innerHTML = `<p class="muted">Failed to load proposals: ${e.message}</p>`;
  }
}

function actionBtn(label, fn, extraClass = "") {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = `btn btn-small ${extraClass}`;
  btn.textContent = label;
  btn.onclick = async () => {
    btn.disabled = true;
    try { await fn(); }
    catch (e) { toast(`${label} failed: ${e.message}`, true); btn.disabled = false; }
  };
  return btn;
}

// ----------------------------------------------------------------- init

initWalletDiscovery();
$("connect-btn").onclick = () => {
  renderWalletList();
  $("wallet-list").classList.toggle("hidden");
};
document.addEventListener("click", (e) => {
  if (!$("wallet-area").contains(e.target)) $("wallet-list").classList.add("hidden");
});
$("add-member").onclick = () => addMemberRow();
$("threshold").addEventListener("input", () => validateCreateForm());
$("create-btn").onclick = createBunker;
$("refresh-bunkers").onclick = loadMyBunkers;
addMemberRow();
checkProgram();
