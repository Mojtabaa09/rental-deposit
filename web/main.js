import * as GL from "genlayer-js";
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";
import { generatePrivateKey } from "viem/accounts";

const { createClient, createAccount } = GL;
const $ = (id) => document.getElementById(id);
const KEY_STORE = "fairdeposit.key";
const ADDR_STORE = "fairdeposit.contract";
const LOG_STORE = "fairdeposit.log";

// ---------- checklist templates (the contract itself is generic) ----------
const TEMPLATES = {
  item: [
    { name: "Whole item", weight: 100, hint: "Overall condition: scratches, cracks, stains, missing parts" },
  ],
  bicycle: [
    { name: "Left side", weight: 25, hint: "Frame scratches, dents, paint damage" },
    { name: "Right side", weight: 25, hint: "Frame, chain and gears" },
    { name: "Handlebar and brakes", weight: 25, hint: "Grips, brake levers, cables" },
    { name: "Wheels and tires", weight: 25, hint: "Rims, spokes, tire wear or punctures" },
  ],
  motorcycle: [
    { name: "Front", weight: 20, hint: "Headlight, fairing, front fender" },
    { name: "Rear", weight: 20, hint: "Tail light, rear fender, plate" },
    { name: "Left side", weight: 20, hint: "Tank, body panels, mirrors" },
    { name: "Right side", weight: 20, hint: "Tank, body panels, exhaust" },
    { name: "Dashboard and odometer", weight: 10, hint: "Gauges, warning lights, cracks" },
    { name: "Seat", weight: 10, hint: "Tears, stains" },
  ],
  car: [
    { name: "Front exterior", weight: 15, hint: "Bumper, hood, headlights, windshield: dents, scratches, cracks" },
    { name: "Rear exterior", weight: 15, hint: "Bumper, trunk lid, tail lights" },
    { name: "Left side", weight: 15, hint: "Doors, mirrors, wheels" },
    { name: "Right side", weight: 15, hint: "Doors, mirrors, wheels" },
    { name: "Dashboard and odometer", weight: 10, hint: "Dashboard condition, warning lights, odometer visible" },
    { name: "Front seats", weight: 10, hint: "Upholstery tears, stains, burns" },
    { name: "Rear seats", weight: 10, hint: "Upholstery tears, stains, burns" },
    { name: "Trunk", weight: 10, hint: "Lining, spare wheel area" },
  ],
  home: [
    { name: "Living room walls and floor", weight: 25, hint: "Holes, stains, scratches, broken tiles" },
    { name: "Kitchen and cabinets", weight: 25, hint: "Countertop, cabinet doors, sink, stove" },
    { name: "Bathroom and fixtures", weight: 20, hint: "Sink, toilet, shower, taps, tiles" },
    { name: "Doors and windows", weight: 20, hint: "Broken glass, handles, frames" },
    { name: "Lighting (lights switched on)", weight: 10, hint: "Every light visibly on; broken fixtures" },
  ],
  other: [
    { name: "Part 1", weight: 50, hint: "" },
    { name: "Part 2", weight: 50, hint: "" },
  ],
};

// ---------- small helpers ----------
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) =>
  ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const gen = (wei) => (Number(BigInt(wei)) / 1e18).toString();

function log(msg) {
  const t = new Date().toLocaleTimeString();
  const text = `[${t}] ${msg}\n` + $("log").textContent;
  $("log").textContent = text;
  try { localStorage.setItem(LOG_STORE, text.slice(0, 20000)); } catch {}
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

$("clearLog").onclick = () => {
  $("log").textContent = "";
  localStorage.removeItem(LOG_STORE);
};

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
  log(`Sending ${functionName}(${args.map(String).join(", ").slice(0, 300)})...`);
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

// ---------- setup ----------
$("ping").onclick = (e) => busy(e.target, async () => {
  const n = await read("lease_count");
  $("pingOut").textContent = `Connected. Leases in contract: ${n}`;
});

// ---------- create lease: category + checklist editor ----------
let draftItems = [];

function totalHtml() {
  const total = draftItems.reduce((s, it) => s + (Number(it.weight) || 0), 0);
  return `<span class="${total === 100 ? "ok" : "bad"}">Shares total: ${total}% ${total === 100 ? "✓" : "(must be 100)"}</span>`;
}

function renderItemsEditor() {
  $("itemsEditor").innerHTML = draftItems.map((it, i) => `
    <div class="itemrow">
      <input data-i="${i}" data-k="name" value="${esc(it.name)}" placeholder="Part name" />
      <input data-i="${i}" data-k="weight" value="${esc(it.weight)}" class="w" title="Share of the deposit (%)" />
      <input data-i="${i}" data-k="hint" value="${esc(it.hint)}" placeholder="What to inspect" class="h" />
      <button class="ghost x" data-del="${i}" title="Remove">×</button>
    </div>`).join("") +
    `<div class="row"><button id="addItem" class="ghost">+ Add part</button>
     <span id="itemsTotal">${totalHtml()}</span></div>`;
  $("itemsEditor").querySelectorAll("input").forEach((inp) => {
    inp.oninput = () => {
      const it = draftItems[Number(inp.dataset.i)];
      it[inp.dataset.k] = inp.dataset.k === "weight" ? inp.value.replace(/\D/g, "") : inp.value;
      if (inp.dataset.k === "weight") {
        inp.value = it.weight;
        $("itemsTotal").innerHTML = totalHtml();
      }
    };
  });
  $("itemsEditor").querySelectorAll("[data-del]").forEach((b) => {
    b.onclick = () => { draftItems.splice(Number(b.dataset.del), 1); renderItemsEditor(); };
  });
  $("addItem").onclick = () => {
    if (draftItems.length >= 12) return log("A lease can have at most 12 parts.");
    draftItems.push({ name: "", weight: 0, hint: "" });
    renderItemsEditor();
  };
}

$("category").onchange = () => {
  draftItems = TEMPLATES[$("category").value].map((it) => ({ ...it }));
  renderItemsEditor();
};

$("create").onclick = (e) => busy(e.target, async () => {
  const tenant = $("tenant").value.trim();
  const terms = $("terms").value.trim();
  const g = $("deposit").value.trim() || "0";
  if (!/^\d+$/.test(g)) throw new Error("Deposit must be a whole number of GEN.");
  const items = draftItems.map((it) => ({
    name: String(it.name).trim(), weight: Number(it.weight), hint: String(it.hint).trim(),
  }));
  const total = items.reduce((s, it) => s + it.weight, 0);
  if (items.some((it) => !it.name)) throw new Error("Every part needs a name.");
  if (total !== 100) throw new Error("Part shares must add up to 100%.");
  await write("create_lease", [tenant, terms, BigInt(g) * 10n ** 18n, $("category").value, JSON.stringify(items)]);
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

function depositLine(l) {
  const amount = `${gen(l.deposit_wei)} GEN`;
  if (BigInt(l.deposit_wei) === 0n) return `${amount} (demo lease, no funds)`;
  if (!l.deposit_paid) return `${amount} (not paid yet)`;
  if (l.status === "SETTLED") return `${amount} (paid out)`;
  return `${amount} (locked in the contract)`;
}

function renderItem(l, it, i) {
  const parts = [`<div class="item"><h3>${i + 1}. ${esc(it.name)} <span class="muted small">· ${it.weight}% of the deposit</span></h3>`];
  if (it.hint) parts.push(`<p class="muted small">Inspect: ${esc(it.hint)}</p>`);
  const photos = [photo(it.move_in, "Move-in"),
    photo(it.move_out?.tenant, "Move-out (tenant)"),
    photo(it.move_out?.landlord, "Move-out (landlord)")].join("");
  if (photos) parts.push(`<div class="photos">${photos}</div>`);
  if (it.assessment) {
    for (const role of ["tenant", "landlord"]) {
      const r = it.assessment[role];
      parts.push(`<p class="small"><b>Verdict on ${role} photo:</b> ${esc(r.level)} · code ${r.code_visible ? "seen" : "NOT seen"} · hash ${r.hash_ok ? "ok" : "MISMATCH"}<br><span class="muted">${esc(r.reason)}</span></p>`);
    }
  }
  if (it.result) {
    parts.push(it.result.status === "OK"
      ? `<p class="okbox small">Result: ${esc(it.result.level)} · ${it.result.kept_bp / 100}% of the deposit kept by the landlord for this part</p>`
      : `<p class="badbox small">Disputed: ${esc(it.result.reasons.join("; "))}</p>`);
  }
  parts.push(`<div id="itemActions${i}"></div></div>`);
  return parts.join("");
}

function renderLease(l) {
  if (l.status === "NOT_FOUND") return `<p class="muted">Lease ${esc(l.id)} not found.</p>`;
  const roles = myRoles(l);
  const rows = [
    ["Status", `<span class="status ${esc(l.status)}">${esc(l.status)}</span>`],
    ["You are", roles.length ? roles.join(" + ") : "a viewer (not a party)"],
    ["Category", esc(l.category)],
    ["Landlord", esc(l.landlord)],
    ["Tenant", esc(l.tenant)],
    ["Deposit", depositLine(l)],
    ["Terms", esc(l.terms)],
  ];
  if (l.check_code) rows.push(["Check code", `<span class="code">${esc(l.check_code)}</span>`]);
  if (l.dispute_reasons) rows.push(["Dispute", esc(l.dispute_reasons.join(" · "))]);
  if (l.split_votes && Object.keys(l.split_votes).length)
    rows.push(["Split votes", esc(Object.entries(l.split_votes).map(([k, v]) => `${k}: ${v}% to tenant`).join(" · "))]);
  if (l.payout) rows.push(["Payout", `tenant ${gen(l.payout.tenant_wei)} GEN · landlord ${gen(l.payout.landlord_wei)} GEN (${l.payout.tenant_pct}% to tenant)`]);
  return `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
    <div id="leaseActions"></div>
    <h3 class="sect">Inspection checklist</h3>
    ${l.items.map((it, i) => renderItem(l, it, i)).join("")}`;
}

function photoForm(id, title, hint) {
  return `<div class="action">
    <h4>${title}</h4>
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
  if (!l || l.status === "NOT_FOUND") return;
  const roles = myRoles(l);
  const is = (r) => roles.includes(r);
  const id = l.id;
  const top = [];
  const wires = [];

  if (!roles.length) {
    $("leaseActions").innerHTML = `<p class="muted">You are not a party to this lease, so there is nothing to do here.</p>`;
    return;
  }

  // ----- lease-level actions -----
  if (l.status === "AWAITING_DEPOSIT" && is("tenant")) {
    top.push(`<div class="action"><h4>Pay the deposit</h4><p class="muted small">${gen(l.deposit_wei)} GEN is locked in the contract until GenLayer settles the lease.</p><button id="payBtn">Pay ${gen(l.deposit_wei)} GEN</button></div>`);
    wires.push(() => $("payBtn").onclick = (e) => busy(e.target, async () => {
      await write("pay_deposit", [id], BigInt(l.deposit_wei));
      await openLease();
    }));
  }
  if (l.status === "AWAITING_MOVE_IN" && is("tenant")) {
    const missing = l.items.filter((it) => !it.move_in).length;
    top.push(`<p class="hintbox">Add a move-in photo for every part below (${missing} left).</p>`);
  }
  if (l.status === "AWAITING_MOVE_IN_CONFIRM" && is("landlord")) {
    top.push(`<div class="action"><h4>Confirm the move-in photos</h4><p class="muted small">Both parties accept these photos as the baseline. The tenant can still replace a photo until you confirm.</p><button id="confirmBtn">Confirm move-in</button></div>`);
    wires.push(() => $("confirmBtn").onclick = (e) => busy(e.target, async () => {
      await write("confirm_move_in", [id]);
      await openLease();
    }));
  }
  if (l.status === "ACTIVE") {
    top.push(`<div class="action"><h4>Start move-out</h4><p class="muted small">The contract issues a fresh 4-digit code. It must be handwritten and visible in every move-out photo.</p><button id="startBtn">Start move-out</button></div>`);
    wires.push(() => $("startBtn").onclick = (e) => busy(e.target, async () => {
      await write("start_move_out", [id]);
      await openLease();
    }));
  }
  if (l.status === "MOVE_OUT") {
    const left = l.items.filter((it) => !it.result).length;
    top.push(`<p class="hintbox">Move-out: write <b>${esc(l.check_code)}</b> on paper, photograph every part with it in frame, then judge each part. ${left} part(s) left to judge.</p>`);
  }
  if (l.status === "DISPUTE") {
    top.push(`<div class="action"><h4>Settle the dispute</h4><p class="muted small">Funds stay locked. They move only when both parties sign the same split.</p>
      <div class="row"><input id="pct" placeholder="Percent of deposit to the tenant (0-100)" /><button id="splitBtn">Sign this split</button></div></div>`);
    wires.push(() => $("splitBtn").onclick = (e) => busy(e.target, async () => {
      const pct = Number($("pct").value);
      if (!Number.isInteger(pct) || pct < 0 || pct > 100) throw new Error("Enter a whole number from 0 to 100.");
      await write("agree_split", [id, pct]);
      await openLease();
    }));
  }
  if (l.status === "SETTLED") {
    top.push(`<p class="done">Settled. ${l.payout ? `${gen(l.payout.tenant_wei)} GEN to the tenant, ${gen(l.payout.landlord_wei)} GEN to the landlord.` : ""}</p>`);
  }
  $("leaseActions").innerHTML = top.join("");

  // ----- per-item actions -----
  l.items.forEach((it, i) => {
    const html = [];
    if (["AWAITING_MOVE_IN", "AWAITING_MOVE_IN_CONFIRM"].includes(l.status) && is("tenant")) {
      const fid = `mi${i}`;
      html.push(photoForm(fid, it.move_in ? "Replace move-in photo" : "Move-in photo",
        "Its SHA-256 is committed on-chain, so it cannot be swapped after the landlord confirms."));
      wires.push(() => wirePhotoForm(fid, (url, hash) => write("submit_move_in", [id, i, url, hash])));
    }
    if (l.status === "MOVE_OUT" && !it.result) {
      for (const role of ["tenant", "landlord"]) {
        if (is(role) && !it.move_out?.[role]) {
          const fid = `mo${i}${role}`;
          html.push(photoForm(fid, `Move-out photo (${role})`,
            `Code <b>${esc(l.check_code)}</b> must be visible. Same angle as move-in.`));
          wires.push(() => wirePhotoForm(fid, (url, hash) => write("submit_move_out", [id, i, role, url, hash])));
        }
      }
      if (it.move_out?.tenant && it.move_out?.landlord) {
        const bid = `judge${i}`;
        html.push(`<div class="action"><button id="${bid}">Judge this part with GenLayer</button><p class="muted small">Validators re-download the photos, check hashes and the code, compare them with vision models and must reach consensus.</p></div>`);
        wires.push(() => $(bid).onclick = (e) => busy(e.target, async () => {
          await write("assess_item", [id, i]);
          await openLease();
        }));
      }
    }
    $(`itemActions${i}`).innerHTML = html.join("");
  });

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
$("log").textContent = localStorage.getItem(LOG_STORE) || "";
draftItems = TEMPLATES.item.map((it) => ({ ...it }));
renderItemsEditor();
loadAccount();
log("Ready. Account " + account.address);
