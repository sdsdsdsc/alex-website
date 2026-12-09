// Collector accounts for the administrator (HPR #06H): requests, accounts, devices, suspension,
// revocation and the protected activity history. Every change goes through the Collector service,
// which checks the administrator again and writes the history entry in the same transaction.
// Private points, positions, notes and photographs are never requested here.

import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import {
  collection, getDocs, limit, orderBy, query
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";
import { auth, callService, db } from "./collector-data.js";

const ADMIN_UID = "VT3I9KMktMXsdJeyYBye54Sgnqu2";
const $ = (id) => document.getElementById(id);

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(attributes).forEach(([key, value]) => {
    if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  });
  children.flat().filter((child) => child !== null && child !== undefined && child !== false)
    .forEach((child) => node.append(child instanceof Node ? child : String(child)));
  return node;
}

function when(seconds) {
  if (!seconds) return "never";
  return new Date(seconds * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function setStatus(message) {
  $("adminStatus").textContent = message;
}

function button(label, onClick, { confirmText, secondary } = {}) {
  const node = el("button", { type: "button", class: secondary ? "admin-button admin-button--secondary" : "admin-button" }, label);
  node.addEventListener("click", async () => {
    if (confirmText && !window.confirm(confirmText)) return;
    const note = onClick.length > 0 ? window.prompt("Optional note for the activity history:") ?? null : "";
    if (note === null) return;
    node.disabled = true;
    try {
      await onClick(note);
      setStatus("Saved.");
      await refresh();
    } catch (error) {
      setStatus(error.message || "The change was refused.");
      node.disabled = false;
    }
  });
  return node;
}

function renderRequests(requests) {
  const list = $("requestsList");
  list.textContent = "";
  if (!requests.length) {
    list.append(el("p", {}, "No requests are waiting."));
    return;
  }
  requests.forEach((request) => {
    list.append(el("article", { class: "admin-list__item" },
      el("p", {}, el("strong", {}, request.email || "No email"), ` asked on ${when(request.requestedAt)}`),
      request.note ? el("p", { class: "admin-help-note" }, `Note: ${request.note}`) : null,
      el("div", { class: "admin-actions" },
        button("Approve", (note) => callService("/v1/admin/access:approve", { uid: request.uid, note }),
          { confirmText: `Allow ${request.email} to pair and use a Collector?` }),
        button("Decline", (note) => callService("/v1/admin/access:decline", { uid: request.uid, note }), { secondary: true }))));
  });
}

function renderDevice(device) {
  const revoke = device.status === "active"
    ? button("Revoke this Collector", () => callService("/v1/devices:revoke", { installationId: device.id }), {
      secondary: true,
      confirmText: "Revoke this Collector? It stops uploading at once. The owner's points and photographs are kept."
    })
    : null;
  return el("li", {},
    el("strong", {}, `Collector ${device.id.slice(0, 8)}`), ` · ${device.status}`,
    el("br"), `Paired ${when(device.pairedAt)} · last sync ${when(device.lastSyncAt)} · ${device.uploads} uploads`,
    device.revokedAt ? ` · revoked ${when(device.revokedAt)}` : "",
    revoke ? el("div", { class: "admin-actions" }, revoke) : null);
}

function renderAccounts(accounts, orphans) {
  const list = $("accountsList");
  list.textContent = "";
  $("orphanNote").hidden = !orphans;
  $("orphanNote").textContent = orphans
    ? `${orphans} Collector(s) belong to accounts without an access entry. They cannot upload.` : "";
  if (!accounts.length) {
    list.append(el("p", {}, "No Collector accounts yet."));
    return;
  }
  accounts.forEach((account) => {
    const change = account.status === "active"
      ? button("Suspend access", (note) => callService("/v1/admin/access:suspend", { uid: account.uid, note }), {
        secondary: true,
        confirmText: "Suspend this account? Pairing, uploads and changes stop. The owner can still read their data, and nothing is deleted."
      })
      : button("Restore access", (note) => callService("/v1/admin/access:restore", { uid: account.uid, note }));
    list.append(el("article", { class: "admin-list__item" },
      el("p", {}, el("strong", {}, account.email || account.uid), ` · ${account.status}`,
        account.approvedAt ? ` · approved ${when(account.approvedAt)}` : ""),
      account.note ? el("p", { class: "admin-help-note" }, `Note: ${account.note}`) : null,
      account.devices.length
        ? el("ul", { class: "admin-device-list" }, account.devices.map(renderDevice))
        : el("p", { class: "admin-help-note" }, "No Collector paired."),
      el("div", { class: "admin-actions" }, change)));
  });
}

async function renderActivity() {
  const list = $("activityList");
  list.textContent = "";
  const snapshot = await getDocs(query(collection(db, "adminActivity"), orderBy("at", "desc"), limit(100)));
  if (snapshot.empty) list.append(el("li", {}, "No activity yet."));
  snapshot.docs.forEach((entry) => {
    const item = entry.data();
    const at = item.at?.toDate ? item.at.toDate().toLocaleString() : "";
    list.append(el("li", {}, el("time", {}, at), " ", el("strong", {}, item.action), ` · ${item.target} · ${item.summary}`));
  });
}

async function refresh() {
  const { accounts, requests, devicesWithoutAccess } = await callService("/v1/admin/collectors:list", {});
  renderRequests(requests);
  renderAccounts(accounts, devicesWithoutAccess);
  await renderActivity();
}

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "admin-login.html?next=admin-collectors.html";
    return;
  }
  if (user.uid !== ADMIN_UID) {
    setStatus("This page is for the administrator only.");
    return;
  }
  try {
    await refresh();
    $("adminContent").hidden = false;
    setStatus("");
  } catch (error) {
    setStatus(error.message || "Collector accounts could not be loaded.");
  }
});

$("refreshButton")?.addEventListener("click", () => refresh().catch((error) => setStatus(error.message)));
