// Security rules for the private Collector data, its photographs and nominations made from it.
// Runs with the Firestore and Storage emulators together, because the photo rules use both.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before, beforeEach } from "node:test";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collection, deleteDoc, doc, getDoc, getDocs, query, serverTimestamp, setDoc, setLogLevel, updateDoc, where, writeBatch
} from "firebase/firestore";
import { deleteObject, getBytes, getDownloadURL, listAll, ref, uploadBytes } from "firebase/storage";
import { getCollectorNominationId } from "../heritage-engine/collector-records.js";

const ADMIN = "VT3I9KMktMXsdJeyYBye54Sgnqu2";
const OWNER = "collector-owner";
const OTHER = "another-user";
const DEVICE = "11111111-1111-4111-8111-111111111111";
const RECORD = "22222222-2222-4222-8222-222222222222";
const FOREIGN = "33333333-3333-4333-8333-333333333333";
const PHOTO = "a".repeat(64);
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
let env;

const as = (uid, claims = {}) => env.authenticatedContext(uid, { email: `${uid}@example.org`, ...claims });
const db = (uid, claims) => as(uid, claims).firestore();
const service = () => db("collector-service", { collectorService: true });
const anyone = () => env.unauthenticatedContext().firestore();
const files = (uid) => as(uid).storage("gs://collector-rules-test.appspot.com");

const device = (extra = {}) => ({
  ownerUid: OWNER, publicKey: "k", pairedKey: "k", pairingId: "p", fingerprint: "F", status: "active",
  createdAt: 1, keyCreatedAt: 1, lastSeenAt: 1, uploads: 0, minute: 0, minuteCount: 0, day: 0, dayCount: 0, ...extra
});
const record = (id = RECORD, extra = {}) => ({
  ownerUid: OWNER, installationId: DEVICE, recordUuid: id, latE7: 276200000, lonE7: 1138500000, altitudeCm: 12000,
  gpsUtcMs: 3600000, satellites: 9, hdopCenti: 110, gpsDate: "2026-12-01", payloadSha256: "0".repeat(64),
  receiptId: "44444444-4444-4444-8444-444444444444", committedAt: 1796000000, inboxStatus: "new", schemaVersion: 1, ...extra
});
const photo = (extra = {}) => ({
  state: "saved",
  original: { fileName: "IMG_1.JPG", fileSize: 1000, contentType: "image/jpeg", capturedLocal: "2026-12-01T09:00:00", timeSource: "exif" },
  recordUuid: RECORD, role: "photo", matching: { method: "time", timeDeltaS: 30, reasons: ["30 s after"] },
  history: [{ at: 1, action: "added", recordUuid: RECORD, method: "time" }],
  createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...extra
});
const nomination = (uid = OWNER, extra = {}) => ({
  title: "Old bridge", address: "By the river", description: "A bridge.", localSignificanceSummary: "Valued.",
  heritageCriteria: ["Historic interest"], criteriaExplanation: "Old.", nominatorEmail: `${uid}@example.org`,
  submittedByUid: uid, submitterEmail: `${uid}@example.org`, submissionAuthType: "signedIn", termsAccepted: true,
  privacyAccepted: true, nominationStatus: "submitted", createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
  submittedAt: serverTimestamp(), ...extra
});
const evidence = (uid, count) => ({
  evidenceStoragePath: `nomination-evidence/${uid}/draft/${PHOTO}.jpg`, evidenceFileName: "collector-photo-1.jpg",
  evidenceFileContentType: "image/jpeg", evidenceFileSize: 4, evidenceUploadedAt: serverTimestamp(), evidenceUploadedByUid: uid,
  evidenceVisibility: "nomination-private", evidencePermissionConfirmed: true,
  evidencePhotos: Array.from({ length: count }, (_, i) => `nomination-evidence/${uid}/draft/${String(i).repeat(64)}.jpg`)
});

const nominate = async (uid, recordId, attempt = 1, extra = {}) => setDoc(
  doc(db(uid), "placeNominations", await getCollectorNominationId(recordId, attempt)),
  nomination(uid, { sourceDeviceRecordId: recordId, sourceAttempt: attempt, ...extra }));

async function addPhoto(uid, photoId, entry = photo(), count = 1) {
  const store = db(uid);
  const batch = writeBatch(store);
  batch.update(doc(store, "collectorAccounts", uid), { photoCount: count, lastPhotoId: photoId });
  batch.set(doc(store, "collectorAccounts", uid, "photos", photoId), entry);
  return batch.commit();
}

before(async () => {
  setLogLevel("silent");
  env = await initializeTestEnvironment({
    projectId: "alex-photo-board-test",
    firestore: { host: "127.0.0.1", port: 8080, rules: await readFile(new URL("../firestore.rules", import.meta.url), "utf8") },
    storage: { host: "127.0.0.1", port: 9199, rules: await readFile(new URL("../storage.rules", import.meta.url), "utf8") }
  });
});
after(() => env.cleanup());
beforeEach(async () => {
  await env.clearFirestore();
  await env.clearStorage();
  await env.withSecurityRulesDisabled(async (context) => {
    const store = context.firestore();
    for (const uid of [OWNER, OTHER]) await setDoc(doc(store, "collectorAccess", uid), {});
    await setDoc(doc(store, "devices", DEVICE), device());
    await setDoc(doc(store, "deviceRecords", RECORD), record());
    await setDoc(doc(store, "deviceRecords", FOREIGN), record(FOREIGN, { ownerUid: OTHER }));
    await setDoc(doc(store, "collectorAccounts", OWNER), { deviceCount: 1, photoCount: 0, photoLimit: 3 });
    await setDoc(doc(store, "collectorAccounts", OTHER), { deviceCount: 1, photoCount: 0, photoLimit: 3 });
  });
});

test("only the owner reads records and devices; other users, the administrator and visitors cannot", async () => {
  for (const [name, id] of [["deviceRecords", RECORD], ["devices", DEVICE]]) {
    await assertSucceeds(getDoc(doc(db(OWNER), name, id)));
    await assertSucceeds(getDocs(query(collection(db(OWNER), name), where("ownerUid", "==", OWNER))));
    for (const store of [db(OTHER), db(ADMIN), anyone()]) {
      await assertFails(getDoc(doc(store, name, id)));
      await assertFails(getDocs(collection(store, name)));
      await assertFails(getDocs(query(collection(store, name), where("ownerUid", "==", OWNER))));
    }
  }
});

test("without a collectorAccess entry an account can use nothing, not even its own data", async () => {
  await addPhoto(OWNER, PHOTO);
  const path = `collector-photos/${OWNER}/${PHOTO}/thumb.jpg`;
  await assertSucceeds(uploadBytes(ref(files(OWNER), path), JPEG, { contentType: "image/jpeg" }));
  await env.withSecurityRulesDisabled((context) => deleteDoc(doc(context.firestore(), "collectorAccess", OWNER)));
  const store = db(OWNER);
  for (const [name, id] of [["deviceRecords", RECORD], ["devices", DEVICE]]) {
    await assertFails(getDoc(doc(store, name, id)));
    await assertFails(getDocs(query(collection(store, name), where("ownerUid", "==", OWNER))));
  }
  await assertFails(updateDoc(doc(store, "deviceRecords", RECORD), { inboxStatus: "reviewed", updatedAt: serverTimestamp() }));
  await assertFails(getDoc(doc(store, "collectorAccounts", OWNER)));
  await assertFails(getDocs(collection(store, "collectorAccounts", OWNER, "photos")));
  await assertFails(addPhoto(OWNER, "b".repeat(64), photo(), 2));
  await assertFails(getBytes(ref(files(OWNER), path)));
  await assertFails(uploadBytes(ref(files(OWNER), path), JPEG, { contentType: "image/jpeg" }));
  await assertFails(deleteObject(ref(files(OWNER), path)));
  await assertFails(nominate(OWNER, RECORD));
  const id = "55555555-5555-4555-8555-555555555555";
  await assertFails(setDoc(doc(service(), "deviceRecords", id), record(id)));
  await assertFails(setDoc(doc(service(), "devices", id), device()));
  await assertFails(setDoc(doc(service(), "collectorAccounts", "new-user"), { deviceCount: 1, photoLimit: 1, photoCount: 0 }));
  // A nomination without a Collector needs no entry.
  await assertSucceeds(setDoc(doc(store, "placeNominations", "manual"), nomination()));
});

test("only the service changes the access list; people read only their own entry", async () => {
  for (const store of [db(OWNER), db(OTHER), db(ADMIN), anyone()]) {
    for (const uid of [OWNER, ADMIN, "new-user"]) {
      await assertFails(setDoc(doc(store, "collectorAccess", uid), { status: "active", updatedAt: serverTimestamp() }));
      await assertFails(deleteDoc(doc(store, "collectorAccess", uid)));
    }
    await assertFails(getDocs(collection(store, "collectorAccess")));
  }
  await assertSucceeds(getDoc(doc(db(OWNER), "collectorAccess", OWNER)));
  await assertFails(getDoc(doc(db(OTHER), "collectorAccess", OWNER)));
  await assertFails(getDoc(doc(anyone(), "collectorAccess", OWNER)));
  await assertSucceeds(getDoc(doc(db(ADMIN), "collectorAccess", OWNER)));
  await assertSucceeds(getDocs(collection(service(), "collectorAccess")));
  await assertSucceeds(setDoc(doc(service(), "collectorAccess", "new-user"), { status: "active", updatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(service(), "collectorAccess", "new-user"), { status: "owner", updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(service(), "collectorAccess", "new-user")));
  // The places service has nothing to do with Collector accounts.
  const places = db("places-service", { placesService: true });
  await assertFails(getDoc(doc(places, "collectorAccess", OWNER)));
  await assertFails(setDoc(doc(places, "collectorAccess", "x"), { status: "active", updatedAt: serverTimestamp() }));
});

test("a suspended account keeps reading its own data but cannot change it", async () => {
  await env.withSecurityRulesDisabled((context) => setDoc(doc(context.firestore(), "collectorAccess", OWNER), { status: "suspended" }));
  await assertSucceeds(getDoc(doc(db(OWNER), "deviceRecords", RECORD)));
  await assertSucceeds(getDoc(doc(db(OWNER), "devices", DEVICE)));
  await assertSucceeds(getDoc(doc(db(OWNER), "collectorAccounts", OWNER)));
  await assertFails(updateDoc(doc(db(OWNER), "deviceRecords", RECORD), { ownerNote: "x", updatedAt: serverTimestamp() }));
  await assertFails(addPhoto(OWNER, PHOTO));
  await assertFails(uploadBytes(ref(files(OWNER), `collector-photos/${OWNER}/${PHOTO}/thumb.jpg`), JPEG, { contentType: "image/jpeg" }));
  await assertFails(nominate(OWNER, RECORD));
  // The upload service cannot add records for a suspended owner either.
  const id = "66666666-6666-4666-8666-666666666666";
  await assertFails(setDoc(doc(service(), "deviceRecords", id), record(id)));
});

test("a signed-in person may ask once for access, in their own name only", async () => {
  const ask = (uid, extra = {}) => setDoc(doc(db(uid), "collectorAccessRequests", uid),
    { email: `${uid}@example.org`, state: "waiting", requestedAt: serverTimestamp(), note: "Field club", ...extra });
  await assertSucceeds(ask("new-user"));
  await assertFails(ask(OWNER), "already has access");
  await assertFails(setDoc(doc(db("new-user-2"), "collectorAccessRequests", "someone-else"),
    { email: "new-user-2@example.org", state: "waiting", requestedAt: serverTimestamp() }));
  await assertFails(ask("new-user-3", { email: "boss@example.org" }), "own email only");
  await assertFails(ask("new-user-4", { state: "approved" }));
  await assertFails(ask("new-user-5", { note: "x".repeat(301) }));
  await assertFails(updateDoc(doc(db("new-user"), "collectorAccessRequests", "new-user"), { state: "approved" }));
  await assertFails(updateDoc(doc(db(ADMIN), "collectorAccessRequests", "new-user"), { state: "approved", decidedAt: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(db("new-user"), "collectorAccessRequests", "new-user")));
  await assertFails(getDoc(doc(db(OTHER), "collectorAccessRequests", "new-user")));
  await assertFails(getDocs(collection(db(ADMIN), "collectorAccessRequests")), "the administrator lists them through the service");
  await assertSucceeds(updateDoc(doc(service(), "collectorAccessRequests", "new-user"), { state: "approved", decidedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(service(), "collectorAccessRequests", "new-user"), { state: "declined", decidedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(db("new-user"), "collectorAccessRequests", "new-user")), "an approved request stays");
  await assertFails(setDoc(doc(db("places-service", { placesService: true }), "collectorAccessRequests", "places-service"),
    { email: "places-service@example.org", state: "waiting", requestedAt: serverTimestamp() }));
});

test("the measurement is immutable, and only the owner edits the private name and note", async () => {
  const edit = { inboxStatus: "reviewed", ownerNote: "private", ownerPlaceName: "Old gate", updatedAt: serverTimestamp() };
  await assertSucceeds(updateDoc(doc(db(OWNER), "deviceRecords", RECORD), edit));
  for (const change of [{ latE7: 1 }, { lonE7: 1 }, { altitudeCm: 1 }, { gpsDate: "2020-01-01" }, { ownerUid: OTHER }, { satellites: 30 }]) {
    await assertFails(updateDoc(doc(db(OWNER), "deviceRecords", RECORD), { ...edit, ...change }));
  }
  for (const name of ["x".repeat(121), 5, ["x"]]) await assertFails(updateDoc(doc(db(OWNER), "deviceRecords", RECORD), { ...edit, ownerPlaceName: name }));
  await assertSucceeds(updateDoc(doc(db(OWNER), "deviceRecords", RECORD), { ...edit, ownerPlaceName: "x".repeat(120) }));
  for (const store of [db(OTHER), db(ADMIN), service()]) await assertFails(updateDoc(doc(store, "deviceRecords", RECORD), edit));
  await assertFails(setDoc(doc(service(), "deviceRecords", "66666666-6666-4666-8666-666666666666"), record("66666666-6666-4666-8666-666666666666", { ownerPlaceName: "x" })));
  await assertFails(setDoc(doc(db(OWNER), "deviceRecords", "55555555-5555-4555-8555-555555555555"), record("55555555-5555-4555-8555-555555555555")));
});

test("the upload service adds records only for the device's owner and cannot replace or list them", async () => {
  const id = "55555555-5555-4555-8555-555555555555";
  await assertFails(setDoc(doc(service(), "deviceRecords", id), record(id, { ownerUid: OTHER })));
  await assertFails(setDoc(doc(service(), "deviceRecords", id), record(id, { title: "public" })));
  await assertSucceeds(setDoc(doc(service(), "deviceRecords", id), record(id)));
  await assertFails(setDoc(doc(service(), "deviceRecords", id), record(id, { latE7: 5 })));
  await assertFails(getDocs(collection(service(), "deviceRecords")));
});

test("the upload service cannot move a device, revive it, or touch public, admin or photo data", async () => {
  const target = () => doc(service(), "devices", DEVICE);
  await assertFails(updateDoc(target(), { ownerUid: OTHER }));
  await assertSucceeds(updateDoc(target(), { status: "revoked", revokedAt: 5 }));
  await assertFails(updateDoc(target(), { status: "active" }));
  await assertFails(setDoc(doc(service(), "communityPlaces", "x"), { title: "x" }));
  await assertFails(setDoc(doc(service(), "placeNominations", "x"), nomination("collector-service")));
  await assertFails(getDocs(collection(service(), "placeNominations")));
  await assertFails(getDocs(collection(service(), "collectorAccounts", OWNER, "photos")));
  await assertFails(setDoc(doc(service(), "articles", "x"), { title: "x" }));
});

test("a user cannot pretend to be the service or read pairing data", async () => {
  for (const uid of [OWNER, ADMIN]) {
    for (const name of ["devicePairings", "devicePairingCodes", "devicePairingSlots", "collectorLimits"]) {
      await assertFails(getDoc(doc(db(uid), name, "x")));
      await assertFails(setDoc(doc(db(uid), name, "x"), { ownerUid: uid }));
    }
    await assertFails(updateDoc(doc(db(uid), "devices", DEVICE), { status: "revoked" }));
    await assertFails(updateDoc(doc(db(uid), "collectorAccounts", OWNER), { photoLimit: 99999 }));
  }
});

test("photo entries: owner only, own records only, counted, and limited", async () => {
  await assertFails(setDoc(doc(db(OWNER), "collectorAccounts", OWNER, "photos", PHOTO), photo()));
  await assertFails(addPhoto(OWNER, PHOTO, photo({ recordUuid: FOREIGN })));
  await assertFails(addPhoto(OWNER, PHOTO, photo({ extra: 1 })));
  await assertFails(addPhoto(OWNER, PHOTO, photo(), 2));
  await assertSucceeds(addPhoto(OWNER, PHOTO));
  await assertFails(addPhoto(OWNER, PHOTO, photo(), 2));
  await assertSucceeds(addPhoto(OWNER, "b".repeat(64), photo({ recordUuid: null, matching: { method: "none" } }), 2));
  await assertSucceeds(addPhoto(OWNER, "c".repeat(64), photo(), 3));
  await assertFails(addPhoto(OWNER, "d".repeat(64), photo(), 4));
  for (const store of [db(OTHER), db(ADMIN), anyone()]) {
    await assertFails(getDoc(doc(store, "collectorAccounts", OWNER, "photos", PHOTO)));
    await assertFails(getDocs(collection(store, "collectorAccounts", OWNER, "photos")));
  }
});

test("original photo metadata and history cannot be rewritten; a new link is always recorded", async () => {
  await addPhoto(OWNER, PHOTO);
  const target = doc(db(OWNER), "collectorAccounts", OWNER, "photos", PHOTO);
  const { history, original } = (await getDoc(target)).data();
  const moved = {
    recordUuid: null, matching: { method: "none" }, updatedAt: serverTimestamp(),
    history: [...history, { at: 2, action: "unassigned", recordUuid: null, method: "manual" }]
  };
  await assertFails(updateDoc(target, { original: { ...original, capturedLocal: "2020-01-01T00:00:00" }, updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(target, { ...moved, history }));
  await assertFails(updateDoc(target, { ...moved, history: [moved.history[1]] }));
  await assertFails(updateDoc(target, { ...moved, history: [{ ...history[0], at: 9 }, moved.history[1]] }));
  await assertFails(updateDoc(target, { ...moved, recordUuid: FOREIGN }));
  await assertSucceeds(updateDoc(target, { note: "private", updatedAt: serverTimestamp() }));
  await assertSucceeds(updateDoc(target, moved));
  await assertSucceeds(setDoc(target, { state: "removed", updatedAt: serverTimestamp() }));
  await assertSucceeds(setDoc(target, photo()));
});

test("photo files: owner only, no listing, limited, and only for a saved entry", async () => {
  const path = `collector-photos/${OWNER}/${PHOTO}/thumb.jpg`;
  const jpeg = { contentType: "image/jpeg" };
  await assertFails(uploadBytes(ref(files(OWNER), path), JPEG, jpeg));
  await addPhoto(OWNER, PHOTO);
  await assertFails(uploadBytes(ref(files(OWNER), path), new Uint8Array(150 * 1024 + 1), jpeg));
  await assertFails(uploadBytes(ref(files(OWNER), path), JPEG, { contentType: "image/svg+xml" }));
  await assertFails(uploadBytes(ref(files(OWNER), path.replace("thumb", "other")), JPEG, jpeg));
  await assertFails(uploadBytes(ref(files(OTHER), path), JPEG, jpeg));
  await assertSucceeds(uploadBytes(ref(files(OWNER), path), JPEG, jpeg));
  await assertSucceeds(getBytes(ref(files(OWNER), path)));
  await assertFails(listAll(ref(files(OWNER), `collector-photos/${OWNER}`)));
  for (const uid of [OTHER, ADMIN]) {
    await assertFails(getBytes(ref(files(uid), path)));
    await assertFails(getDownloadURL(ref(files(uid), path)));
    await assertFails(deleteObject(ref(files(uid), path)));
  }
  await assertFails(getBytes(ref(env.unauthenticatedContext().storage("gs://collector-rules-test.appspot.com"), path)));
  await assertSucceeds(deleteObject(ref(files(OWNER), path)));
});

test("a nomination from a record needs ownership and the one matching document ID", async () => {
  await assertFails(nominate(OTHER, RECORD));
  await assertFails(nominate(OWNER, FOREIGN));
  await assertFails(nominate(OWNER, "66666666-6666-4666-8666-666666666666"));
  await assertFails(setDoc(doc(db(OWNER), "placeNominations", "any-id"), nomination(OWNER, { sourceDeviceRecordId: RECORD, sourceAttempt: 1 })));
  await assertFails(setDoc(doc(db(OWNER), "placeNominations", "any-id"), nomination(OWNER, { sourceAttempt: 1 })));
  await assertFails(nominate(OWNER, RECORD, 2));
  await assertSucceeds(nominate(OWNER, RECORD, 1, evidence(OWNER, 5)));
  await assertFails(nominate(OWNER, RECORD));
  await assertFails(nominate(OWNER, RECORD, 2));
});

test("another attempt is possible only after a rejection", async () => {
  await nominate(OWNER, RECORD);
  const first = await getCollectorNominationId(RECORD, 1);
  await env.withSecurityRulesDisabled((context) => updateDoc(doc(context.firestore(), "placeNominations", first), { nominationStatus: "rejected" }));
  await assertFails(nominate(OWNER, RECORD, 3));
  // Every optional field at once: the largest request must stay within the rules' expression limit.
  await assertSucceeds(nominate(OWNER, RECORD, 2, {
    ...evidence(OWNER, 5), assetType: "Building", period: "c. 1900", area: "Centre", lat: 27.6, lng: 113.8, condition: "Good",
    communityUse: "Meetings", sourceReference: "Archive", evidenceImageUrl: "https://example.org/a.jpg", evidenceImageCaption: "Front",
    evidenceSourceCredit: "Me", evidenceRightsStatus: "own-work", nominatorDisplayName: "Owner", organisationName: "Group",
    submittedOnBehalfOf: "organisation", submitterDisplayName: "Owner"
  }));
  await assertFails(nominate(OWNER, RECORD, 3));
});

test("further photographs must be the nominator's own JPEG uploads, five at most", async () => {
  const bad = (path) => {
    const fields = evidence(OWNER, 2);
    fields.evidencePhotos[1] = path;
    return fields;
  };
  await assertFails(nominate(OWNER, RECORD, 1, evidence(OWNER, 6)));
  await assertFails(nominate(OWNER, RECORD, 1, { evidencePhotos: evidence(OWNER, 1).evidencePhotos }));
  await assertFails(nominate(OWNER, RECORD, 1, bad(`nomination-evidence/${OTHER}/draft/${PHOTO}.jpg`)));
  await assertFails(nominate(OWNER, RECORD, 1, bad(`collector-photos/${OWNER}/${PHOTO}/web.jpg`)));
  await assertFails(nominate(OWNER, RECORD, 1, bad(`nomination-evidence/${OWNER}/draft/page.html`)));
  await assertFails(nominate(OWNER, RECORD, 1, bad({ lat: 27.6 })));
  await assertFails(setDoc(doc(db(OWNER), "placeNominations", "manual"), nomination(OWNER, evidence(OWNER, 1))));
  await assertSucceeds(nominate(OWNER, RECORD, 1, evidence(OWNER, 4)));
});

test("a manual nomination still works without a Collector", async () => {
  await assertSucceeds(setDoc(doc(db("no-collector"), "placeNominations", "manual"), nomination("no-collector", { period: "c. 1900", lat: 27.6, lng: 113.8 })));
});

test("the administrator reviews a nomination but cannot change its private source", async () => {
  await nominate(OWNER, RECORD);
  const target = doc(db(ADMIN), "placeNominations", await getCollectorNominationId(RECORD, 1));
  assert.equal((await getDoc(target)).data().sourceDeviceRecordId, RECORD);
  await assertFails(updateDoc(target, { sourceDeviceRecordId: FOREIGN }));
});

test("private Collector fields can never be written to a public place", async () => {
  const place = { title: "Old bridge", recordStatus: "published", lat: 27.6, lng: 113.8, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
  await assertSucceeds(setDoc(doc(db(ADMIN), "communityPlaces", "old-bridge"), place));
  for (const field of ["sourceDeviceRecordId", "evidencePhotos", "ownerUid", "ownerNote", "ownerPlaceName", "installationId", "receiptId", "latE7"]) {
    await assertFails(setDoc(doc(db(ADMIN), "communityPlaces", `bad-${field}`), { ...place, [field]: "x" }));
  }
});
