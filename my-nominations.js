import { initializeApp, getApp, getApps } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js";
import {
  collection,
  getDocs,
  doc,
  getFirestore,
  query,
  serverTimestamp,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";
import {
  getAuth,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import { getShortRecordId } from "./heritage-engine/collector-records.js";
import { callService } from "./collector-data.js";
import {
  PHOTO_CREDIT_MAX,
  PUBLISHABLE_RIGHTS,
  buildAllowUpdate,
  buildWithdrawUpdate,
  hasPrivatePhotographs,
  photoPublicationLabel,
  photoPublicationState
} from "./heritage-engine/photo-permission.js";

const RIGHTS_LABELS = {
  "own-work": "I took these photographs myself",
  "permission-granted": "I have permission to share them",
  "public-domain-or-open-license": "They are public domain or openly licensed"
};

const firebaseConfig = {
  apiKey: "AIzaSyDr8hSSoad4Ut1v5J1r2f0eSau0msrB6V4",
  authDomain: "alexs-community-efcd8.firebaseapp.com",
  projectId: "alexs-community-efcd8",
  storageBucket: "alexs-community-efcd8.firebasestorage.app",
  messagingSenderId: "214395622099",
  appId: "1:214395622099:web:44f99a181741caf3117a26"
};

const app = getApps().length ? getApp() : initializeApp(firebaseConfig);
const auth = getAuth(app);
const db = getFirestore(app);
let authResolved = false;

function cleanText(value) {
  return String(value || "").trim();
}

function buildSignInHref() {
  return "public-auth.html?next=my-nominations.html";
}

function setStatus(message, type = "") {
  const status = document.getElementById("myNominationsStatus");
  if (!status) return;
  status.textContent = message;
  status.className = type === "error"
    ? "admin-error"
    : type === "success"
      ? "admin-success"
      : "admin-status";
}

function normalizeNominationStatus(status) {
  return cleanText(status).toLowerCase();
}

function getPublicStatusLabel(status) {
  switch (normalizeNominationStatus(status)) {
    case "submitted":
      return "Submitted for review";
    case "under review":
    case "underreview":
      return "Under review";
    case "approved":
      return "Approved";
    case "rejected":
      return "Not accepted";
    case "needs more information":
    case "needsmoreinfo":
      return "More information may be needed";
    case "promoted":
      return "Published as a community place";
    default:
      return "Submitted for review";
  }
}

function formatTimestamp(value) {
  if (!value) return "Pending";

  const date = typeof value?.toDate === "function"
    ? value.toDate()
    : value?.seconds
      ? new Date(value.seconds * 1000)
      : value instanceof Date
        ? value
        : null;

  if (!date || !Number.isFinite(date.getTime())) {
    return "Pending";
  }

  return date.toLocaleString();
}

function getSortTimestamp(record) {
  const source = record.submittedAt || record.createdAt || null;
  if (!source) return 0;
  if (typeof source?.toMillis === "function") return source.toMillis();
  if (source?.seconds) return source.seconds * 1000;
  if (source instanceof Date) return source.getTime();
  return 0;
}

function createDetailRow(label, value) {
  const text = cleanText(value);
  if (!text) return null;

  const wrapper = document.createElement("div");
  wrapper.className = "manage-nominations-card__detail";

  const dt = document.createElement("dt");
  dt.textContent = label;

  const dd = document.createElement("dd");
  dd.textContent = text;

  wrapper.append(dt, dd);
  return wrapper;
}

function renderNominations(records) {
  const container = document.getElementById("myNominationsList");
  if (!container) return;
  container.textContent = "";

  if (records.length === 0) {
    const empty = document.createElement("p");
    empty.className = "my-nominations-empty";
    empty.textContent = "You have not submitted any nominations yet.";
    container.appendChild(empty);
    return;
  }

  records.forEach((record) => {
    const article = document.createElement("article");
    article.className = "manage-nominations-card";
    article.id = `nomination-${record.id}`;

    const summary = document.createElement("div");
    summary.className = "manage-nominations-card__summary";

    const heading = document.createElement("div");
    heading.className = "manage-nominations-card__heading";

    const title = document.createElement("h3");
    title.textContent = cleanText(record.title) || "Untitled nomination";

    const chips = document.createElement("div");
    chips.className = "manage-nominations-card__chips";

    const statusChip = document.createElement("span");
    statusChip.className = "manage-nominations-card__chip manage-nominations-card__chip--status";
    statusChip.textContent = getPublicStatusLabel(record.nominationStatus);
    chips.appendChild(statusChip);

    heading.append(title, chips);

    const details = document.createElement("dl");
    details.className = "manage-nominations-card__detail-grid";
    [
      createDetailRow("Area", record.area),
      createDetailRow("Location", record.address),
      createDetailRow("Submitted", formatTimestamp(record.submittedAt || record.createdAt)),
      createDetailRow("Submission type", cleanText(record.submissionAuthType) === "signedIn" ? "Signed in account" : "")
    ].filter(Boolean).forEach((row) => details.appendChild(row));

    const description = cleanText(record.localSignificanceSummary || record.description);
    if (description) {
      const summaryText = document.createElement("p");
      summaryText.className = "my-nominations-summary";
      summaryText.textContent = description;
      summary.append(heading, details, summaryText);
    } else {
      summary.append(heading, details);
    }

    const links = document.createElement("div");
    links.className = "admin-actions";
    const addLink = (href, label) => {
      const link = document.createElement("a");
      link.href = href;
      link.textContent = label;
      links.appendChild(link);
    };
    const shortRecordId = getShortRecordId(record.sourceDeviceRecordId);
    if (shortRecordId) addLink(`collector.html#records/${record.sourceDeviceRecordId}`, `Collector record ${shortRecordId}`);
    if (cleanText(record.promotedPlaceId)) addLink(`place.html?id=${encodeURIComponent(record.promotedPlaceId)}`, "Open the published place");
    if (links.childElementCount) summary.appendChild(links);
    if (hasPrivatePhotographs(record)) summary.appendChild(buildPhotoPermission(record));

    article.appendChild(summary);
    container.appendChild(article);
  });
}

/** Asks the service to remove every public copy of this nomination's photographs. true when done. */
async function removePublicCopies(record) {
  try {
    await callService("/v1/places:withdraw", { nominationId: record.id });
    return true;
  } catch (error) {
    console.warn("Public copies were not removed yet", error?.status || "");
    return false;
  }
}

// Lets the contributor allow publication later, or withdraw it. Saving changes only the permission.
function buildPhotoPermission(record) {
  const box = document.createElement("section");
  box.className = "my-nominations-photos";
  box.setAttribute("aria-label", "Photograph publication");
  const title = document.createElement("h4");
  title.textContent = "Your photographs";
  const state = document.createElement("p");
  state.className = "my-nominations-photos__state";
  state.textContent = photoPublicationLabel(record);
  const status = document.createElement("p");
  status.className = "my-nominations-photos__status";
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  box.append(title, state);

  // Permission is withdrawn, but removing the public copies did not finish: say so and offer a retry.
  if (record.removalPending && photoPublicationState(record) === "withdrawn") {
    const warning = document.createElement("p");
    warning.className = "admin-warning-note";
    warning.textContent = "Permission is withdrawn, but any public copies could not be removed yet. Please try again.";
    const retry = document.createElement("button");
    retry.type = "button";
    retry.className = "admin-button";
    retry.textContent = "Remove public copies now";
    retry.addEventListener("click", async () => {
      retry.disabled = true;
      record.removalPending = !(await removePublicCopies(record));
      box.replaceWith(buildPhotoPermission(record));
    });
    box.append(warning, retry);
  }

  const save = async (update, done) => {
    status.textContent = "Saving...";
    box.querySelectorAll("button").forEach((button) => { button.disabled = true; });
    try {
      await updateDoc(doc(db, "placeNominations", record.id), update);
      Object.assign(record, update, { photoPublicationUpdatedAt: new Date() });
      if (update.photoPublication === "withdrawn") record.removalPending = !(await removePublicCopies(record));
      status.textContent = done;
      box.replaceWith(buildPhotoPermission(record));
    } catch (error) {
      console.warn("Photo permission was not saved", error?.code || "");
      status.textContent = "This could not be saved. Please try again.";
      box.querySelectorAll("button").forEach((button) => { button.disabled = false; });
    }
  };

  if (photoPublicationState(record) === "allowed") {
    const credit = document.createElement("p");
    credit.textContent = `Public credit: ${cleanText(record.photoCredit) || "Contributor"}`;
    const withdraw = document.createElement("button");
    withdraw.type = "button";
    withdraw.className = "admin-button admin-button--secondary";
    withdraw.textContent = "Withdraw permission";
    withdraw.addEventListener("click", () => {
      if (!window.confirm("Withdraw permission? Any public copies of your photographs will be removed. Your private photographs are kept.")) return;
      save(buildWithdrawUpdate(serverTimestamp()), "Permission withdrawn. Public copies were removed.");
    });
    box.append(credit, withdraw, status);
    return box;
  }

  const form = document.createElement("form");
  form.className = "my-nominations-photos__form";
  const label = document.createElement("label");
  label.className = "public-auth-checkbox";
  const tick = document.createElement("input");
  tick.type = "checkbox";
  tick.name = "allow";
  const text = document.createElement("span");
  text.textContent = "I allow my uploaded photographs to be shown on the public page for this place.";
  label.append(tick, text);
  const help = document.createElement("p");
  help.className = "nomination-field__help";
  help.textContent = "The administrator chooses which ones to show. The public copy is smaller and has no location, camera or time details. You can withdraw permission at any time.";
  form.append(label, help);

  let rights = null;
  if (!PUBLISHABLE_RIGHTS.includes(record.evidenceRightsStatus)) {
    const rightsLabel = document.createElement("label");
    rightsLabel.textContent = "About these photographs";
    rights = document.createElement("select");
    rights.name = "rights";
    rights.append(new Option("Choose one", ""));
    PUBLISHABLE_RIGHTS.forEach((value) => rights.append(new Option(RIGHTS_LABELS[value], value)));
    rightsLabel.appendChild(rights);
    form.appendChild(rightsLabel);
  }
  const creditLabel = document.createElement("label");
  creditLabel.textContent = "Public photo credit";
  const credit = document.createElement("input");
  credit.type = "text";
  credit.name = "credit";
  credit.maxLength = PHOTO_CREDIT_MAX;
  credit.placeholder = "Your name, or Anonymous contributor";
  credit.value = cleanText(record.photoCredit);
  creditLabel.appendChild(credit);
  const submit = document.createElement("button");
  submit.type = "submit";
  submit.className = "admin-button";
  submit.textContent = "Save permission";
  form.append(creditLabel, submit, status);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!tick.checked) {
      status.textContent = "Tick the box to allow publication, or leave it unticked to keep your photographs private.";
      return;
    }
    const built = buildAllowUpdate(record, { rightsStatus: rights?.value, credit: credit.value }, serverTimestamp());
    if (built.error) {
      status.textContent = built.error;
      return;
    }
    save(built.update, "Permission saved. The administrator can now publish your photographs.");
  });
  box.appendChild(form);
  return box;
}

async function loadNominationsForUser(user) {
  const nominationsQuery = query(
    collection(db, "placeNominations"),
    where("submittedByUid", "==", user.uid)
  );
  const snapshot = await getDocs(nominationsQuery);

  return snapshot.docs
    .map((docSnap) => ({
      id: docSnap.id,
      ...docSnap.data()
    }))
    .sort((a, b) => getSortTimestamp(b) - getSortTimestamp(a));
}

async function handleSignedInUser(user) {
  const signedOut = document.getElementById("myNominationsSignedOut");
  const signedIn = document.getElementById("myNominationsSignedIn");
  const email = document.getElementById("myNominationsCurrentEmail");

  if (signedOut) signedOut.hidden = true;
  if (signedIn) signedIn.hidden = false;
  if (email) email.textContent = cleanText(user?.email);

  console.log("Auth state resolved: signed in");
  setStatus("Loading your nominations...");

  try {
    const records = await loadNominationsForUser(user);
    renderNominations(records);
    const linkedId = window.location.hash.slice(1);
    if (linkedId) document.getElementById(linkedId)?.scrollIntoView();
    setStatus(
      records.length === 0
        ? "No nominations are linked to this account yet."
        : `Loaded ${records.length} nomination${records.length === 1 ? "" : "s"}.`,
      records.length === 0 ? "" : "success"
    );
  } catch (error) {
    console.error("Failed to load account nominations:", error);
    renderNominations([]);
    if (error?.code === "permission-denied" || error?.code === "firestore/permission-denied") {
      setStatus(
        "You are signed in, but this page could not access your nominations. Please try again later or contact the site admin.",
        "error"
      );
      return;
    }
    setStatus("Could not load your nominations. Please try again later or contact the site admin.", "error");
  }
}

function handleSignedOutUser() {
  const signedOut = document.getElementById("myNominationsSignedOut");
  const signedIn = document.getElementById("myNominationsSignedIn");
  const container = document.getElementById("myNominationsList");

  if (signedOut) signedOut.hidden = false;
  if (signedIn) signedIn.hidden = true;
  if (container) container.textContent = "";
  console.log("Auth state resolved: signed out");
  setStatus("Please sign in to view your nominations.");
}

window.addEventListener("DOMContentLoaded", () => {
  const signedOut = document.getElementById("myNominationsSignedOut");
  const signedIn = document.getElementById("myNominationsSignedIn");
  if (signedOut) signedOut.hidden = true;
  if (signedIn) signedIn.hidden = true;
  setStatus("Checking sign-in...");

  document.querySelectorAll('#myNominationsSignInLink, #myNominationsPrimarySignInLink').forEach((link) => {
    link.setAttribute("href", buildSignInHref());
  });

  onAuthStateChanged(auth, (user) => {
    authResolved = true;
    if (!user) {
      handleSignedOutUser();
      return;
    }

    handleSignedInUser(user);
  });
});
