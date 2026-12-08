// Pairing and managing Heritage Collector devices.

import { callService, hasAccess, loadDevices, watchUser } from "./collector-data.js";
import { button, el, facts, formatTime, plural } from "./collector-ui.js";

const $ = (id) => document.getElementById(id);
const WAIT_EVERY_MS = 4000;
let user = null;
let waiting = 0;

function setStatus(id, message, type = "") {
  $(id).textContent = message;
  $(id).className = type === "error" ? "admin-error" : type === "success" ? "admin-success" : "admin-status";
}

function explain(error) {
  if (error.status === 404) return "That code was not found or has run out. Check it, or start again on the Collector.";
  if (error.status === 429) return "Too many wrong codes. Please wait an hour and try again.";
  if (error.status === 403) return "This account cannot pair a Collector yet. Please contact the site admin.";
  if (error.status === 409) return "The Collector started again. Type its new code.";
  return "The Collector service cannot be reached right now. Please try again later.";
}

async function findDevice(event) {
  event.preventDefault();
  const submit = event.target.querySelector("button");
  const code = $("pairCode").value;
  submit.disabled = true;
  setStatus("pairStatus", "Looking for the Collector...");
  try {
    const found = await callService("/v1/pairing:lookup", { code });
    $("pairForm").hidden = true;
    $("pairConfirm").hidden = false;
    $("pairConfirm").replaceChildren(
      el("p", {}, "Is this the key number on the Collector's screen?"),
      el("p", { class: "collector-key" }, found.fingerprint),
      el("div", { class: "admin-actions" }, button("Yes, it is the same", () => confirmDevice(code, found)), button("No, cancel", resetPairing)));
    setStatus("pairStatus", "");
  } catch (error) {
    setStatus("pairStatus", explain(error), "error");
  } finally {
    submit.disabled = false;
  }
}

async function confirmDevice(code, found) {
  $("pairConfirm").querySelectorAll("button").forEach((node) => { node.disabled = true; });
  try {
    await callService("/v1/pairing:confirm", { code, pairingId: found.pairingId, fingerprint: found.fingerprint });
    $("pairConfirm").replaceChildren(el("p", { class: "collector-key" }, "Now press OK on the Collector"), el("div", { class: "admin-actions" }, button("Cancel", resetPairing)));
    setStatus("pairStatus", "Waiting for the Collector...");
    waitForDevice(found.fingerprint, Date.now() + found.expiresIn * 1000);
  } catch (error) {
    resetPairing();
    setStatus("pairStatus", explain(error), "error");
  }
}

function waitForDevice(fingerprint, until) {
  window.clearTimeout(waiting);
  waiting = window.setTimeout(async () => {
    const devices = await loadDevices(user.uid).catch(() => []);
    if (devices.some((device) => device.fingerprint === fingerprint && device.status === "active")) {
      resetPairing();
      setStatus("pairStatus", "Paired. Your Collector can now sync to your private records.", "success");
      renderDevices(devices);
    } else if (Date.now() > until) {
      resetPairing();
      setStatus("pairStatus", "The code ran out before OK was pressed. Start again on the Collector.", "error");
    } else {
      waitForDevice(fingerprint, until);
    }
  }, WAIT_EVERY_MS);
}

function resetPairing() {
  window.clearTimeout(waiting);
  $("pairForm").hidden = false;
  $("pairForm").reset();
  $("pairConfirm").hidden = true;
  $("pairConfirm").replaceChildren();
  setStatus("pairStatus", "");
}

async function revoke(device) {
  if (!window.confirm("Revoke this Collector? It can never upload again with this pairing. Records you already received stay. Points still on the device stay on the device.")) return;
  setStatus("devicesStatus", "Revoking...");
  try {
    await callService("/v1/devices:revoke", { installationId: device.id });
    setStatus("devicesStatus", "Revoked. Uploads from this Collector are refused from now on.", "success");
    await refresh();
  } catch (error) {
    setStatus("devicesStatus", error.status ? "It could not be revoked. Reload the page and try again." : explain(error), "error");
  }
}

const seconds = (value) => (value ? formatTime(value * 1000) : "Never");

function renderDevices(devices) {
  const sorted = [...devices].sort((a, b) => (a.status === b.status ? b.createdAt - a.createdAt : a.status === "active" ? -1 : 1));
  $("deviceList").replaceChildren(...(sorted.length ? sorted.map((device) => {
    const active = device.status === "active";
    return el("article", { class: "manage-nominations-card collector-device" },
      el("div", { class: "collector-row" }, el("h4", {}, `Collector ${device.fingerprint}`),
        el("span", { class: `collector-chip${active ? " collector-chip--good" : ""}` }, active ? "Paired" : "Revoked")),
      facts([
        ["Last sync", seconds(device.lastSeenAt)], ["Records received", plural(device.uploads, "record")], ["Paired", seconds(device.createdAt)],
        ["Key made", device.keyCreatedAt === device.createdAt ? null : seconds(device.keyCreatedAt)], ["Revoked", active ? null : seconds(device.revokedAt)]
      ]),
      active && el("div", { class: "admin-actions" }, button("Revoke this Collector", () => revoke(device))));
  }) : [el("p", { class: "my-nominations-empty" }, "No Collector is paired with this account.")]));
}

async function refresh() {
  try {
    renderDevices(await loadDevices(user.uid));
  } catch (error) {
    console.error("Devices not loaded:", error?.code || error?.name);
    setStatus("devicesStatus", "Your devices could not be loaded. Please try again later.", "error");
  }
}

$("pairForm").addEventListener("submit", findDevice);
watchUser((current) => {
  if (user && user.uid !== current?.uid) {
    window.location.reload();
    return;
  }
  $("devicesSignedOut").hidden = Boolean(current);
  if (current && !user) {
    user = current;
    $("devicesChecking").hidden = false;
    hasAccess(user.uid).then((open) => {
      $("devicesChecking").hidden = true;
      $("pairCard").hidden = !open;
      $("devicesCard").hidden = !open;
      $("devicesRestricted").hidden = open;
      $("devicesRestrictedAccount").textContent = user.email || "another account";
      if (open) refresh();
    });
  }
});
