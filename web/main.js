import * as GL from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";
import { generatePrivateKey } from "viem/accounts";

const { createClient, createAccount } = GL;
const $ = (id) => document.getElementById(id);
const KEY_STORE = "fairdeposit.key";
const ADDR_STORE = "fairdeposit.contract";

// ---------- small helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const gen = (wei) => (Number(BigInt(wei)) / 1e18).toString();

function log(msg) {
  const t = new Date().toLocaleTimeString();
  $("log").textContent = `[${t}] ${msg}\n` + $("log").textContent;
}

async function busy(btn, fn) {
  btn.disabled = true;
  try { await fn(); }
  catch (e) { log("ERROR: " + (e?.shortMessage || e?.message || e)); console.error(e); }
  finally { btn.disabled = false; }
}

async function sha256OfUrl(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Could not download the photo (HTTP ${res.status}).`);
  const buf = await res.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

// ---------- account & client ----------
let account;
let client;

function loadAccount() {
  let key = localStorage.getItem(KEY_STORE);
  if (!key) {
    key = generatePrivateKey();
    localStorage.setItem(KEY_STORE, key);
  }
  account = createAccount(key);
  client = createClient({ chain: studionet, account });
  $("address").textContent = account.address;
  showBalance();
}

async function showBalance() {
  try {
    const wei = await client.getBalance({ address: account.address });
    $("balance").textContent = gen(wei) + " GEN";
  } catch (e) {
    $("balance").textContent = "unknown";
    console.warn(e);
  }
}

$("newAccount").onclick = () => {
  if (!confirm("Create a new test account? The current key is replaced in this browser.")) return;
  localStorage.removeItem(KEY_STORE);
  loadAccount();
  log("New account: " + account.address);
};

$("importKey").onclick = () => {
  const key = prompt("Paste a test private key (0x...). Never use a key that holds real funds.");
  if (!key) return;
  localStorage.setItem(KEY_STORE, key.trim());
  loadAccount();
  log("Imported account: " + account.address);
};

$("fund").onclick = (e) => busy(e.target, async () => {
  // StudioNet test faucet: the same call GenLayer Studio makes for its own accounts.
  await client.request({ method: "sim_fundAccount", params: [account.address, 1e19] });
  log("Requested 10 test GEN for " + account.address);
  await showBalance();
});

// ---------- contract calls ----------
const contract = () => {
  const a = $("contract").value.trim();
  localStorage.setItem(ADDR_STORE, a);
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("Enter a valid contract address first.");
  return a;
};

const read = (functionName, args = []) =>
  client.readContract({ address: contract(), functionName, args });

async function write(functionName, args = [], value = 0n) {
  const call = { address: contract(), functionName, args, value };
  log(`Estimating fees for ${functionName}...`);
  // The write simulation also returns allocations for any messages the call emits
  // (deposit payouts are emitted as transfer messages).
  const est = await client.estimateTransactionFeesForWrite(call);
  const fees = { distribution: est.distribution, feeValue: est.feeValue };
  if (est.messageAllocations?.length) fees.messageAllocations = est.messageAllocations;
  log(`Sending ${functionName}(${args.map(String).join(", ")})...`);
  const hash = await client.writeContract({ ...call, fees });
  log(`Tx sent: ${hash} — waiting for consensus (AI judging can take a few minutes)...`);
  const receipt = await client.waitForTransactionReceipt({
    hash, status: TransactionStatus.ACCEPTED, retries: 120, interval: 5000,
  });
  console.log(receipt);
  // ACCEPTED does not mean the contract call succeeded: check the execution result.
  if (typeof GL.isSuccessful === "function" && !GL.isSuccessful(receipt)) {
    throw new Error(`${functionName} was rejected by the contract. Tx ${hash}`);
  }
  log(`${functionName} done. Tx ${hash}`);
  await showBalance();
  return hash;
}

// ---------- setup & create ----------
$("ping").onclick = (e) => busy(e.target, async () => {
  const n = await read("lease_count");
  $("pingOut").textContent = `Connected. Leases in contract: ${n}`;
});

$("create").onclick = (e) => busy(e.target, async () => {
  const tenant = $("tenant").value.trim();
  const terms = $("terms").value.trim();
  const g = $("deposit").value.trim() || "0";
  if (!/^\d+$/.test(g)) throw new Error("Deposit must be a whole number of GEN.");
  await write("create_lease", [tenant, terms, BigInt(g) * 10n ** 18n]);
  const n = await read("lease_count");
  log(`Lease created with id ${n}.`);
  $("viewId").value = String(n);
  await openLease();
});

// ---------- lease view ----------
let lease = null;

function myRoles(l) {
  const me = account.address.toLowerCase();
  const roles = [];
  if (l.tenant === me) roles.push("tenant");
  if (l.landlord === me) roles.push("landlord");
  return roles;
}

function photo(p, label) {
  if (!p) return "";
  return `<figure><a href="${esc(p.url)}" target="_blank" rel="noopener" title="Open full size"><img src="${esc(p.url)}" alt="${esc(label)}" /></a><figcaption>${esc(label)}<br><code>${esc(p.sha256.slice(0, 16))}…</code></figcaption></figure>`;
}

function renderLease(l) {
  if (l.status === "NOT_FOUND") return `<p class="muted">Lease ${esc(l.id)} not found.</p>`;
  const roles = myRoles(l);
  const rows = [
    ["Status", `<span class="status ${esc(l.status)}">${esc(l.status)}</span>`],
    ["You are", roles.length ? roles.join(" + ") : "a viewer (not a party)"],
    ["Landlord", esc(l.landlord)],
    ["Tenant", esc(l.tenant)],
    ["Deposit", `${gen(l.deposit_wei)} GEN ${l.deposit_paid ? "(locked in contract)" : "(not paid yet)"}`],
    ["Terms", esc(l.terms)],
  ];
  if (l.check_code) rows.push(["Check code", `<span class="code">${esc(l.check_code)}</span>`]);
  if (l.assessment) {
    for (const role of ["tenant", "landlord"]) {
      const r = l.assessment[role];
      rows.push([`Verdict (${role} photo)`,
        `<b>${esc(r.level)}</b> · code ${r.code_visible ? "seen" : "NOT seen"} · hash ${r.hash_ok ? "ok" : "MISMATCH"}<br><span class="muted">${esc(r.reason)}</span>`]);
    }
  }
  if (l.dispute_reasons) rows.push(["Dispute", esc(l.dispute_reasons.join("; "))]);
  if (l.split_votes && Object.keys(l.split_votes).length)
    rows.push(["Split votes", esc(Object.entries(l.split_votes).map(([k, v]) => `${k}: ${v}% to tenant`).join(" · "))]);
  if (l.payout) rows.push(["Payout", `tenant ${gen(l.payout.tenant_wei)} GEN · landlord ${gen(l.payout.landlord_wei)} GEN (${l.payout.tenant_pct}% to tenant)`]);

  const photos = [photo(l.move_in, "Move-in"),
    photo(l.move_out?.tenant, "Move-out (tenant)"),
    photo(l.move_out?.landlord, "Move-out (landlord)")].join("");
  return `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>` +
    (photos ? `<div class="photos">${photos}</div>` : "");
}

function photoForm(id, title, hint) {
  return `<div class="action">
    <h3>${title}</h3>
    <p class="muted small">${hint}</p>
    <div class="row"><input id="${id}Url" placeholder="Public photo URL (https://...)" /><button id="${id}Check" class="ghost">Check photo</button></div>
    <div id="${id}Preview" class="muted small"></div>
    <button id="${id}Submit" disabled>Submit photo</button>
  </div>`;
}

function wirePhotoForm(id, submit) {
  let checked = null;
  $(`${id}Check`).onclick = (e) => busy(e.target, async () => {
    const url = $(`${id}Url`).value.trim();
    const hash = await sha256OfUrl(url);
    checked = { url, hash };
    $(`${id}Preview`).innerHTML = `<a href="${esc(url)}" target="_blank" rel="noopener"><img class="preview" src="${esc(url)}" /></a>SHA-256: <code>${hash}</code>`;
    $(`${id}Submit`).disabled = false;
  });
  $(`${id}Submit`).onclick = (e) => busy(e.target, async () => {
    if (!checked || checked.url !== $(`${id}Url`).value.trim()) throw new Error("Check the photo first.");
    await submit(checked.url, checked.hash);
    await openLease();
  });
}

function renderActions(l) {
  const box = $("actions");
  box.innerHTML = "";
  if (!l || l.status === "NOT_FOUND") return;
  const roles = myRoles(l);
  const is = (r) => roles.includes(r);
  const id = l.id;
  const html = [];
  const wires = [];

  if (!roles.length) {
    box.innerHTML = `<p class="muted">You are not a party to this lease, so there is nothing to do here.</p>`;
    return;
  }

  if (l.status === "AWAITING_DEPOSIT" && is("tenant")) {
    html.push(`<div class="action"><h3>Pay the deposit</h3><p class="muted small">${gen(l.deposit_wei)} GEN is locked in the contract until GenLayer settles the lease.</p><button id="payBtn">Pay ${gen(l.deposit_wei)} GEN</button></div>`);
    wires.push(() => $("payBtn").onclick = (e) => busy(e.target, async () => {
      await write("pay_deposit", [id], BigInt(l.deposit_wei));
      await openLease();
    }));
  }

  if (l.status === "AWAITING_MOVE_IN" && is("tenant")) {
    html.push(photoForm("mi", "Move-in photo (tenant)", "Photograph the unit at move-in. Its SHA-256 is committed on-chain, so it cannot be swapped later."));
    wires.push(() => wirePhotoForm("mi", (url, hash) => write("submit_move_in", [id, url, hash])));
  }

  if (l.status === "AWAITING_MOVE_IN_CONFIRM" && is("landlord")) {
    html.push(`<div class="action"><h3>Confirm the move-in photo</h3><p class="muted small">Both parties accept this photo as the baseline for the deposit.</p><button id="confirmBtn">Confirm move-in</button></div>`);
    wires.push(() => $("confirmBtn").onclick = (e) => busy(e.target, async () => {
      await write("confirm_move_in", [id]);
      await openLease();
    }));
  }

  if (l.status === "ACTIVE") {
    html.push(`<div class="action"><h3>Start move-out</h3><p class="muted small">The contract issues a fresh 4-digit code. It must be handwritten and visible in every move-out photo.</p><button id="startBtn">Start move-out</button></div>`);
    wires.push(() => $("startBtn").onclick = (e) => busy(e.target, async () => {
      await write("start_move_out", [id]);
      await openLease();
    }));
  }

  if (l.status === "MOVE_OUT") {
    for (const role of ["tenant", "landlord"]) {
      if (is(role) && !l.move_out?.[role]) {
        const fid = "mo" + role;
        html.push(photoForm(fid, `Move-out photo (${role})`,
          `Write the code <b>${esc(l.check_code)}</b> on paper, place it next to the item, take the photo from the same angle as move-in.`));
        wires.push(() => wirePhotoForm(fid, (url, hash) => write("submit_move_out", [id, role, url, hash])));
      }
    }
    if (l.move_out?.tenant && l.move_out?.landlord) {
      html.push(`<div class="action"><h3>Ask GenLayer to judge</h3><p class="muted small">Validators re-download every photo, check its hash and the code, compare move-in and move-out with vision models, and must reach consensus. This can take a few minutes.</p><button id="assessBtn">Judge with GenLayer</button></div>`);
      wires.push(() => $("assessBtn").onclick = (e) => busy(e.target, async () => {
        await write("assess", [id]);
        await openLease();
      }));
    } else {
      html.push(`<p class="muted">Waiting for move-out photos from: ${["tenant", "landlord"].filter((r) => !l.move_out?.[r]).join(" and ")}.</p>`);
    }
  }

  if (l.status === "DISPUTE") {
    html.push(`<div class="action"><h3>Settle the dispute</h3><p class="muted small">Funds stay locked. They move only when both parties sign the same split.</p>
      <div class="row"><input id="pct" placeholder="Percent of deposit to the tenant (0-100)" /><button id="splitBtn">Sign this split</button></div></div>`);
    wires.push(() => $("splitBtn").onclick = (e) => busy(e.target, async () => {
      const pct = Number($("pct").value);
      if (!Number.isInteger(pct) || pct < 0 || pct > 100) throw new Error("Enter a whole number from 0 to 100.");
      await write("agree_split", [id, pct]);
      await openLease();
    }));
  }

  if (l.status === "SETTLED") {
    html.push(`<p class="done">Settled. ${l.payout ? `${gen(l.payout.tenant_wei)} GEN to the tenant, ${gen(l.payout.landlord_wei)} GEN to the landlord.` : ""}</p>`);
  }

  if (!html.length) html.push(`<p class="muted">Nothing for you to do right now. Waiting for the other party.</p>`);
  box.innerHTML = html.join("");
  wires.forEach((w) => w());
}

async function openLease() {
  const id = $("viewId").value.trim();
  if (!id) throw new Error("Enter a lease id.");
  lease = JSON.parse(await read("get_lease", [id]));
  $("leaseView").innerHTML = renderLease(lease);
  renderActions(lease);
}

$("view").onclick = (e) => busy(e.target, openLease);

// ---------- start ----------
$("contract").value = localStorage.getItem(ADDR_STORE) || "";
loadAccount();
log("Ready. Account " + account.address);
