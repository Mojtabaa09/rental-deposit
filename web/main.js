import * as GL from "genlayer-js";
const { createClient, createAccount } = GL;
import { studionet } from "genlayer-js/chains";
import { TransactionStatus } from "genlayer-js/types";
import { generatePrivateKey } from "viem/accounts";

const $ = (id) => document.getElementById(id);
const KEY_STORE = "fairdeposit.key";
const ADDR_STORE = "fairdeposit.contract";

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

// ---------- helpers ----------
const contract = () => {
  const a = $("contract").value.trim();
  localStorage.setItem(ADDR_STORE, a);
  if (!/^0x[0-9a-fA-F]{40}$/.test(a)) throw new Error("Enter a valid contract address first.");
  return a;
};

const json = (v) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);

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

async function read(functionName, args = []) {
  return client.readContract({ address: contract(), functionName, args });
}

async function write(functionName, args = [], value = 0n) {
  const call = { address: contract(), functionName, args, value };
  log(`Estimating fees for ${functionName}...`);
  const est = await client.estimateTransactionFeesForWrite(call);
  log(`Sending ${functionName}(${args.map(String).join(", ")})...`);
  const hash = await client.writeContract({
    ...call,
    fees: { distribution: est.distribution, feeValue: est.feeValue },
  });
  log(`Tx sent: ${hash} — waiting for ACCEPTED...`);
  const receipt = await client.waitForTransactionReceipt({
    hash, status: TransactionStatus.ACCEPTED, retries: 120, interval: 5000,
  });
  console.log(receipt);
  // ACCEPTED does not mean the contract call succeeded: check the execution result.
  if (typeof GL.isSuccessful === "function" && !GL.isSuccessful(receipt)) {
    throw new Error(`${functionName} was rejected by the contract. Tx ${hash}`);
  }
  log(`${functionName} done. Tx ${hash}`);
  return { hash, receipt };
}

async function showBalance() {
  try {
    const wei = await client.getBalance({ address: account.address });
    $("balance").textContent = (Number(wei) / 1e18).toString() + " GEN";
  } catch (e) {
    $("balance").textContent = "unknown";
    console.warn(e);
  }
}

$("fund").onclick = (e) => busy(e.target, async () => {
  // StudioNet test faucet (the same call GenLayer Studio makes for its own accounts).
  await client.request({ method: "sim_fundAccount", params: [account.address, 1e19] });
  log("Requested test GEN for " + account.address);
  await showBalance();
});

// ---------- UI actions ----------
$("ping").onclick = (e) => busy(e.target, async () => {
  const n = await read("lease_count");
  $("pingOut").textContent = `Connected. Leases in contract: ${n}`;
});

function renderLease(l) {
  if (l.status === "NOT_FOUND") return `<p class="muted">Lease ${l.id} not found.</p>`;
  const gen = (wei) => (Number(BigInt(wei)) / 1e18).toString();
  const rows = [
    ["Status", `<span class="status ${l.status}">${l.status}</span>`],
    ["Landlord", l.landlord],
    ["Tenant", l.tenant],
    ["Deposit", `${gen(l.deposit_wei)} GEN ${l.deposit_paid ? "(paid)" : "(not paid)"}`],
    ["Terms", l.terms],
    ["Check code", l.check_code ?? "—"],
  ];
  if (l.assessment) {
    for (const role of ["tenant", "landlord"]) {
      const r = l.assessment[role];
      rows.push([`Verdict (${role})`,
        `${r.level} · code ${r.code_visible ? "seen" : "NOT seen"} · hash ${r.hash_ok ? "ok" : "MISMATCH"}<br><span class="muted">${r.reason}</span>`]);
    }
  }
  if (l.dispute_reasons) rows.push(["Dispute", l.dispute_reasons.join("; ")]);
  if (l.payout) rows.push(["Payout", `tenant ${gen(l.payout.tenant_wei)} GEN · landlord ${gen(l.payout.landlord_wei)} GEN (${l.payout.tenant_pct}% to tenant)`]);
  return `<dl>${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
}

$("view").onclick = (e) => busy(e.target, async () => {
  const id = $("viewId").value.trim();
  const raw = await read("get_lease", [id]);
  $("leaseView").innerHTML = renderLease(JSON.parse(raw));
});

$("create").onclick = (e) => busy(e.target, async () => {
  const tenant = $("tenant").value.trim();
  const terms = $("terms").value.trim();
  const gen = $("deposit").value.trim() || "0";
  if (!/^\d+$/.test(gen)) throw new Error("Deposit must be a whole number of GEN for now.");
  const wei = BigInt(gen) * 10n ** 18n;
  await write("create_lease", [tenant, terms, wei]);
  const n = await read("lease_count");
  log(`Lease created. Its id is probably ${n}.`);
  $("viewId").value = String(n);
});

// ---------- start ----------
$("contract").value = localStorage.getItem(ADDR_STORE) || "";
loadAccount();
log("Ready. Account " + account.address);
