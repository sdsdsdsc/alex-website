// Firebase and Collector service access for the private Collector pages.
// Reads go straight to Firestore and Storage under the owner-only security rules.

import { initializeApp, getApp, getApps } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";
import {
  deleteObject,
  getBlob,
  getMetadata,
  getStorage,
  ref as storageRef,
  uploadBytes
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-storage.js";
import { toCollectorRecord } from "./heritage-engine/collector-records.js";

// The Cloud Run address of the Collector service. Also listed in my-devices.html's connect-src.
const COLLECTOR_SERVICE_URL = "https://collector-214395622099.us-central1.run.app";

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
const storage = getStorage(app);
const imageUrls = new Map();

const photoRef = (uid, photoId) => doc(db, "collectorAccounts", uid, "photos", photoId);
const imageRef = (uid, photoId, name) => storageRef(storage, `collector-photos/${uid}/${photoId}/${name}.jpg`);

function watchUser(callback) {
  return onAuthStateChanged(auth, callback);
}

async function loadOwned(name, field, uid) {
  const snapshot = await getDocs(query(collection(db, name), where(field, "==", uid)));
  return snapshot.docs.map((entry) => ({ id: entry.id, data: entry.data() }));
}

async function loadRecords(uid) {
  return (await loadOwned("deviceRecords", "ownerUid", uid)).map(({ id, data }) => toCollectorRecord(id, data));
}

async function loadRecord(uid, recordId) {
  const snapshot = await getDoc(doc(db, "deviceRecords", recordId));
  return snapshot.exists() && snapshot.data().ownerUid === uid ? toCollectorRecord(snapshot.id, snapshot.data()) : null;
}

async function loadDevices(uid) {
  return (await loadOwned("devices", "ownerUid", uid)).map(({ id, data }) => ({
    id, fingerprint: data.fingerprint, status: data.status, createdAt: data.createdAt, keyCreatedAt: data.keyCreatedAt,
    lastSeenAt: data.lastSeenAt, uploads: data.uploads, revokedAt: data.revokedAt || null
  }));
}

async function loadNominations(uid) {
  return (await loadOwned("placeNominations", "submittedByUid", uid)).map(({ id, data }) => ({ ...data, id }));
}

/** False when the rules refuse this account. Only a message: the rules and the service decide. */
async function hasAccess(uid) {
  return getDoc(doc(db, "collectorAccounts", uid)).then(() => true, (error) => error?.code !== "permission-denied");
}

/** "active", "suspended" or "none". An entry without a status predates suspension and is active. */
async function loadAccessStatus(uid) {
  const snapshot = await getDoc(doc(db, "collectorAccess", uid));
  return snapshot.exists() ? snapshot.data().status || "active" : "none";
}

/** This account's own request to use a Collector, or null. */
async function loadAccessRequest(uid) {
  const snapshot = await getDoc(doc(db, "collectorAccessRequests", uid));
  return snapshot.exists() ? snapshot.data() : null;
}

async function requestAccess(user, note) {
  const clean = String(note || "").trim().slice(0, 300);
  await setDoc(doc(db, "collectorAccessRequests", user.uid), {
    email: user.email, state: "waiting", requestedAt: serverTimestamp(), ...(clean && { note: clean })
  });
}

/** Photo space for this account, or null before the first Collector is paired. */
async function loadAccount(uid) {
  const snapshot = await getDoc(doc(db, "collectorAccounts", uid));
  return snapshot.exists() ? snapshot.data() : null;
}

async function loadPhotos(uid) {
  const snapshot = await getDocs(collection(db, "collectorAccounts", uid, "photos"));
  return snapshot.docs.map((entry) => ({ ...entry.data(), id: entry.id })).filter((photo) => photo.state === "saved");
}

/** Changes only the private place name, the private note or the list status. The rules refuse any change to the measurement. */
async function updateRecord(record, changes) {
  await updateDoc(doc(db, "deviceRecords", record.id), {
    inboxStatus: changes.inboxStatus ?? record.inboxStatus,
    ownerNote: changes.note ?? record.note,
    ownerPlaceName: changes.placeName ?? record.placeName,
    updatedAt: serverTimestamp()
  });
}

/**
 * Saves one confirmed photograph: its private entry first, then a thumbnail and a web copy,
 * both without metadata. The original file never leaves the computer.
 * Returns "saved" or "duplicate" when this exact file was saved before.
 */
async function savePhoto(uid, photoId, entry, images) {
  const account = doc(db, "collectorAccounts", uid);
  const outcome = await runTransaction(db, async (transaction) => {
    const [accountNow, photoNow] = [await transaction.get(account), await transaction.get(photoRef(uid, photoId))];
    if (!accountNow.exists()) throw new Error("Pair a Collector before saving photographs.");
    if (photoNow.exists() && photoNow.data().state === "saved") return "duplicate";
    const { photoCount, photoLimit } = accountNow.data();
    if (!photoNow.exists()) {
      if (photoCount >= photoLimit) throw new Error(`This account's limit of ${photoLimit} photographs is used up.`);
      transaction.update(account, { photoCount: photoCount + 1, lastPhotoId: photoId });
    }
    transaction.set(photoRef(uid, photoId), { ...entry, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
    return "saved";
  });
  if (outcome === "saved") await uploadPhotoImages(uid, photoId, images);
  return outcome;
}

async function uploadPhotoImages(uid, photoId, images) {
  for (const [name, blob] of Object.entries(images)) {
    if (blob) await uploadBytes(imageRef(uid, photoId, name), blob, { contentType: "image/jpeg" });
  }
}

/** Stores the copies of a saved photograph that are missing because an upload failed. Returns how many. */
async function restorePhotoImages(uid, photoId, images) {
  const missing = {};
  for (const [name, blob] of Object.entries(images)) {
    if (!blob) continue;
    await getMetadata(imageRef(uid, photoId, name)).catch((error) => {
      if (error?.code !== "storage/object-not-found") throw error;
      missing[name] = blob;
    });
  }
  await uploadPhotoImages(uid, photoId, missing);
  return Object.keys(missing).length;
}

async function updatePhoto(uid, photoId, changes) {
  await updateDoc(photoRef(uid, photoId), { ...changes, updatedAt: serverTimestamp() });
}

/** Deletes the image copies and erases the private details. */
async function removePhoto(uid, photoId) {
  for (const name of ["thumb", "web"]) {
    await deleteObject(imageRef(uid, photoId, name)).catch((error) => {
      if (error?.code !== "storage/object-not-found") throw error;
    });
    imageUrls.delete(`${photoId}/${name}`);
  }
  await setDoc(photoRef(uid, photoId), { state: "removed", updatedAt: serverTimestamp() });
}

const loadPhotoBlob = (uid, photoId, name) => getBlob(imageRef(uid, photoId, name));

/** A blob: address that works only in this tab. No shareable download link is made. */
function loadPhotoUrl(uid, photoId, name = "thumb") {
  const key = `${photoId}/${name}`;
  if (!imageUrls.has(key)) {
    const pending = loadPhotoBlob(uid, photoId, name).then((blob) => URL.createObjectURL(blob));
    pending.catch(() => imageUrls.delete(key));
    imageUrls.set(key, pending);
  }
  return imageUrls.get(key);
}

/** Calls the Collector service as the signed-in user. */
async function callService(path, body) {
  const token = await auth.currentUser.getIdToken();
  let response;
  try {
    response = await fetch(`${COLLECTOR_SERVICE_URL}${path}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
  } catch {
    throw Object.assign(new Error("The Collector service cannot be reached."), { status: 0 });
  }
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(result.error || `Request refused (${response.status}).`), { status: response.status });
  return result;
}

export {
  auth,
  db,
  storage,
  requestAccess,
  COLLECTOR_SERVICE_URL,
  callService,
  hasAccess,
  loadAccessRequest,
  loadAccessStatus,
  loadAccount,
  loadDevices,
  loadNominations,
  loadPhotoBlob,
  loadPhotoUrl,
  loadPhotos,
  loadRecord,
  loadRecords,
  removePhoto,
  restorePhotoImages,
  savePhoto,
  updatePhoto,
  updateRecord,
  uploadPhotoImages,
  watchUser
};
