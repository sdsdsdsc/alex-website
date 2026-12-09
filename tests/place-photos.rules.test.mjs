// Security rules for public place photographs, the contributor's permission and the administrator's
// activity history (HPR #06H). The permission is checked by the rules themselves, so not even the
// places service can publish a photograph that its contributor has not allowed.

import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test, { after, before, beforeEach } from "node:test";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collection, deleteDoc, doc, getDoc, getDocs, serverTimestamp, setDoc, setLogLevel, updateDoc, writeBatch
} from "firebase/firestore";
import { deleteObject, getBytes, listAll, ref, uploadBytes } from "firebase/storage";

const ADMIN = "VT3I9KMktMXsdJeyYBye54Sgnqu2";
const OWNER = "contributor";
const OTHER = "someone-else";
const BUCKET = "gs://place-photos-rules-test.appspot.com";
const PHOTO = "11111111-2222-4333-8444-555555555555";
const EVIDENCE = `nomination-evidence/${OWNER}/draft/${"a".repeat(64)}.jpg`;
const KEY = createHash("sha256").update(`old-hall|${EVIDENCE}`).digest("hex");
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const URL_OF = (placeId, id) =>
  `https://firebasestorage.googleapis.com/v0/b/place-photos-rules-test.appspot.com/o/place-photos%2F${placeId}%2F${id}.jpg?alt=media`;
let env;

const as = (uid, claims = {}) => env.authenticatedContext(uid, { email: `${uid}@example.org`, ...claims });
const db = (uid, claims) => as(uid, claims).firestore();
const places = () => db("places-service", { placesService: true });
const collector = () => db("collector-service", { collectorService: true });
const anyone = () => env.unauthenticatedContext().firestore();
const files = (context) => context.storage(BUCKET);

const nomination = (extra = {}) => ({
  title: "Old hall", submittedByUid: OWNER, nominationStatus: "promoted", promotedPlaceId: "old-hall",
  evidenceStoragePath: EVIDENCE, evidenceVisibility: "nomination-private", evidenceRightsStatus: "own-work",
  photoPublication: "allowed", photoCredit: "A. Person", ...extra
});
const source = (extra = {}) => ({
  placeId: "old-hall", kind: "nomination", nominationId: "nom-1", sourcePath: EVIDENCE, sourceKey: KEY, state: "uploading",
  cover: false, caption: "", credit: "A. Person", rightsStatus: "own-work", actorUid: ADMIN, createdAt: serverTimestamp(), ...extra
});
const publicPhoto = (extra = {}) => ({
  url: URL_OF("old-hall", PHOTO), width: 1200, height: 900, caption: "Front", credit: "A. Person", rightsStatus: "own-work",
  publishedAt: serverTimestamp(), ...extra
});

async function seed(fn) {
  await env.withSecurityRulesDisabled((context) => fn(context.firestore(), context));
}

/** Reserve: the key and the source entry together, as the service does. */
function reserve(store = places(), entry = source()) {
  const batch = writeBatch(store);
  batch.set(doc(store, "placePhotoKeys", KEY), { photoId: PHOTO });
  batch.set(doc(store, "placePhotoSources", PHOTO), entry);
  return batch.commit();
}

/** Commit: the source becomes published, the photograph and the place's photo fields appear. */
function commit(store = places(), photo = publicPhoto()) {
  const batch = writeBatch(store);
  batch.update(doc(store, "placePhotoSources", PHOTO), { state: "published", publishedAt: serverTimestamp() });
  batch.set(doc(store, "communityPlaces", "old-hall", "photos", PHOTO), photo);
  batch.update(doc(store, "communityPlaces", "old-hall"), {
    photoOrder: [PHOTO], photosUpdatedAt: serverTimestamp(),
    coverPhoto: { id: PHOTO, url: photo.url, width: photo.width, height: photo.height, caption: photo.caption, credit: photo.credit, rightsStatus: photo.rightsStatus }
  });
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
  await seed(async (store, context) => {
    await setDoc(doc(store, "communityPlaces", "old-hall"), { title: "Old hall", recordStatus: "published" });
    await setDoc(doc(store, "placeNominations", "nom-1"), nomination());
    await uploadBytes(ref(files(context), EVIDENCE), JPEG, { contentType: "image/jpeg" });
  });
});

test("the places service publishes a photograph the contributor allowed", async () => {
  await assertSucceeds(reserve());
  await assertSucceeds(uploadBytes(ref(files(as("places-service", { placesService: true })), `place-photos/old-hall/${PHOTO}.jpg`),
    JPEG, { contentType: "image/jpeg" }));
  await assertSucceeds(commit());
  await assertSucceeds(getDoc(doc(anyone(), "communityPlaces", "old-hall", "photos", PHOTO)));
  await assertSucceeds(getDocs(collection(anyone(), "communityPlaces", "old-hall", "photos")));
  await assertSucceeds(getBytes(ref(files(env.unauthenticatedContext()), `place-photos/old-hall/${PHOTO}.jpg`)));
  await assertFails(listAll(ref(files(env.unauthenticatedContext()), "place-photos/old-hall")));
  await assertFails(listAll(ref(files(as(ADMIN)), "place-photos")));
});

test("without permission even the places service cannot reserve or publish", async () => {
  for (const change of [{ photoPublication: "withdrawn" }, { photoPublication: "not-allowed" }, { photoPublication: null },
    { evidenceRightsStatus: "public-web-reference" }, { promotedPlaceId: "other" }, { nominationStatus: "approved" }]) {
    await seed((store) => setDoc(doc(store, "placeNominations", "nom-1"), nomination(change)));
    await assertFails(reserve(), JSON.stringify(change));
  }
  await seed((store) => setDoc(doc(store, "placeNominations", "nom-1"), nomination()));
  await assertFails(reserve(places(), source({ sourcePath: `nomination-evidence/${OWNER}/draft/other.jpg` })), "not the nomination's file");
  await assertFails(reserve(places(), source({ sourceKey: "0".repeat(64) })), "the key must be the hash");
  await assertFails(reserve(places(), source({ state: "published" })));
  // Reserved while allowed, then withdrawn before the commit: the commit is refused.
  await assertSucceeds(reserve());
  await seed((store) => updateDoc(doc(store, "placeNominations", "nom-1"), { photoPublication: "withdrawn" }));
  await assertFails(commit());
});

test("the same file cannot be reserved twice", async () => {
  await assertSucceeds(reserve());
  const store = places();
  const batch = writeBatch(store);
  batch.set(doc(store, "placePhotoKeys", KEY), { photoId: "99999999-2222-4333-8444-555555555555" });
  await assertFails(batch.commit());
  await assertFails(updateDoc(doc(places(), "placePhotoKeys", KEY), { photoId: "99999999-2222-4333-8444-555555555555" }));
});

test("public photographs: only the service writes them, with a safe address and no private fields", async () => {
  await assertSucceeds(reserve());
  for (const bad of [{ url: "https://evil.example/x.jpg" }, { url: URL_OF("other-place", PHOTO) }, { width: 4000 },
    { credit: "" }, { rightsStatus: "unknown" }, { sourcePath: EVIDENCE }, { submittedByUid: OWNER }, { caption: "x".repeat(301) }]) {
    await assertFails(commit(places(), publicPhoto(bad)), JSON.stringify(bad));
  }
  for (const store of [db(ADMIN), db(OWNER), anyone(), collector()]) {
    await assertFails(setDoc(doc(store, "communityPlaces", "old-hall", "photos", PHOTO), publicPhoto()));
    await assertFails(commit(store));
  }
  await assertSucceeds(commit());
  await assertFails(updateDoc(doc(db(ADMIN), "communityPlaces", "old-hall", "photos", PHOTO), { caption: "x" }));
  await assertFails(deleteDoc(doc(db(ADMIN), "communityPlaces", "old-hall", "photos", PHOTO)));
  await assertSucceeds(updateDoc(doc(places(), "communityPlaces", "old-hall", "photos", PHOTO), { caption: "New", updatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(places(), "communityPlaces", "old-hall", "photos", PHOTO), { credit: "Other", updatedAt: serverTimestamp() }));
});

test("the administrator edits places but not their photo fields; the service changes nothing else", async () => {
  await assertSucceeds(updateDoc(doc(db(ADMIN), "communityPlaces", "old-hall"), { title: "Old hall (restored)" }));
  for (const change of [{ photoOrder: [] }, { coverPhoto: null }, { photosUpdatedAt: serverTimestamp() }]) {
    await assertFails(updateDoc(doc(db(ADMIN), "communityPlaces", "old-hall"), change));
  }
  await assertFails(setDoc(doc(db(ADMIN), "communityPlaces", "new-place"), { title: "New", photoOrder: [] }));
  await assertFails(updateDoc(doc(places(), "communityPlaces", "old-hall"), { title: "x", photoOrder: [], photosUpdatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(places(), "communityPlaces", "old-hall"),
    { photoOrder: [], photosUpdatedAt: serverTimestamp(), coverPhoto: { id: PHOTO, url: URL_OF("old-hall", PHOTO) } }), "cover must exist");
  await assertSucceeds(updateDoc(doc(places(), "communityPlaces", "old-hall"), { photoOrder: [], coverPhoto: null, photosUpdatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(places(), "communityPlaces", "old-hall"),
    { photoOrder: Array.from({ length: 13 }, () => PHOTO), coverPhoto: null, photosUpdatedAt: serverTimestamp() }));
  await assertFails(setDoc(doc(places(), "communityPlaces", "made-up"), { title: "x" }));
  await assertFails(deleteDoc(doc(places(), "communityPlaces", "old-hall")));
});

test("a place with public photographs cannot be deleted until they are removed", async () => {
  await reserve();
  await commit();
  await assertFails(deleteDoc(doc(db(ADMIN), "communityPlaces", "old-hall")));
  await assertSucceeds(updateDoc(doc(places(), "communityPlaces", "old-hall"), { photoOrder: [], coverPhoto: null, photosUpdatedAt: serverTimestamp() }));
  await assertSucceeds(deleteDoc(doc(db(ADMIN), "communityPlaces", "old-hall")));
});

test("source entries and keys are private to the administrator and the service", async () => {
  await reserve();
  for (const store of [anyone(), db(OWNER), db(OTHER), collector()]) {
    await assertFails(getDoc(doc(store, "placePhotoSources", PHOTO)));
    await assertFails(getDocs(collection(store, "placePhotoSources")));
    await assertFails(getDoc(doc(store, "placePhotoKeys", KEY)));
  }
  await assertSucceeds(getDoc(doc(db(ADMIN), "placePhotoSources", PHOTO)));
  await assertFails(updateDoc(doc(db(ADMIN), "placePhotoSources", PHOTO), { state: "published" }));
  await assertFails(deleteDoc(doc(places(), "placePhotoSources", PHOTO)), "kept as a record");
  await assertSucceeds(updateDoc(doc(places(), "placePhotoSources", PHOTO), { state: "removed", removedAt: serverTimestamp(), removedReason: "x", fileDeleted: false }));
  await assertFails(updateDoc(doc(places(), "placePhotoSources", PHOTO), { state: "published" }), "a removed entry stays removed");
  await assertFails(updateDoc(doc(places(), "placePhotoSources", PHOTO), { state: "removed", sourcePath: "x" }));
});

test("public files: written only by the service, only JPEG, only while a source is uploading", async () => {
  const path = `place-photos/old-hall/${PHOTO}.jpg`;
  const service = files(as("places-service", { placesService: true }));
  await assertFails(uploadBytes(ref(service, path), JPEG, { contentType: "image/jpeg" }), "no source entry yet");
  await reserve();
  await assertFails(uploadBytes(ref(files(as(ADMIN)), path), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(service, path), JPEG, { contentType: "image/png" }));
  await assertFails(uploadBytes(ref(service, path), new Uint8Array(1024 * 1024 + 1), { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(service, `place-photos/other-place/${PHOTO}.jpg`), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(service, "place-photos/old-hall/photo.jpg"), JPEG, { contentType: "image/jpeg" }));
  await assertSucceeds(uploadBytes(ref(service, path), JPEG, { contentType: "image/jpeg" }));
  await assertFails(deleteObject(ref(files(as(ADMIN)), path)));
  await assertSucceeds(deleteObject(ref(service, path)));
});

test("the places service may read nomination evidence but never change it; visitors cannot read it", async () => {
  const service = files(as("places-service", { placesService: true }));
  await assertSucceeds(getBytes(ref(service, EVIDENCE)));
  await assertFails(uploadBytes(ref(service, EVIDENCE), JPEG, { contentType: "image/jpeg" }));
  await assertFails(deleteObject(ref(service, EVIDENCE)));
  await assertFails(getBytes(ref(files(env.unauthenticatedContext()), EVIDENCE)));
  await assertFails(getBytes(ref(files(as(OTHER)), EVIDENCE)));
  await assertFails(getBytes(ref(files(as("collector-service", { collectorService: true })), EVIDENCE)));
});

test("the administrator's own uploads are private until published", async () => {
  const path = `place-photo-uploads/${ADMIN}/upload-1`;
  await assertSucceeds(uploadBytes(ref(files(as(ADMIN)), path), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(files(as(OWNER)), `place-photo-uploads/${OWNER}/upload-1`), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(files(as(ADMIN)), `place-photo-uploads/${ADMIN}/x`), JPEG, { contentType: "text/html" }));
  await assertFails(getBytes(ref(files(env.unauthenticatedContext()), path)));
  await assertSucceeds(getBytes(ref(files(as("places-service", { placesService: true })), path)));
});

test("contributors allow, change and withdraw permission on their own nominations only", async () => {
  await seed((store) => setDoc(doc(store, "placeNominations", "nom-1"), nomination({ photoPublication: "not-allowed", photoCredit: null })));
  const allow = (uid, extra = {}) => updateDoc(doc(db(uid), "placeNominations", "nom-1"),
    { photoPublication: "allowed", photoCredit: "A. Person", photoPublicationUpdatedAt: serverTimestamp(), ...extra });
  await assertFails(allow(OTHER));
  await assertFails(allow(ADMIN), "the administrator cannot give permission for the contributor");
  await assertFails(allow("places-service"));
  await assertFails(allow(OWNER, { evidenceRightsStatus: "unknown" }));
  await assertFails(allow(OWNER, { photoCredit: "<script>" }));
  await assertFails(allow(OWNER, { photoCredit: "x".repeat(101) }));
  await assertFails(allow(OWNER, { title: "Changed" }), "nothing else may change");
  await assertSucceeds(allow(OWNER));
  await assertSucceeds(updateDoc(doc(db(OWNER), "placeNominations", "nom-1"),
    { photoPublication: "withdrawn", photoPublicationUpdatedAt: serverTimestamp() }));
  await assertFails(updateDoc(doc(db(OWNER), "placeNominations", "nom-1"),
    { photoPublication: "not-allowed", photoPublicationUpdatedAt: serverTimestamp() }), "withdrawn, not undone silently");
  await assertSucceeds(allow(OWNER), "permission can be given again");
  // A nomination without a photograph has nothing to allow.
  await seed((store) => setDoc(doc(store, "placeNominations", "nom-2"), nomination({ evidenceStoragePath: null, photoPublication: null })));
  await assertFails(updateDoc(doc(db(OWNER), "placeNominations", "nom-2"),
    { photoPublication: "allowed", photoPublicationUpdatedAt: serverTimestamp() }));
  await assertSucceeds(getDoc(doc(places(), "placeNominations", "nom-1")));
  await assertFails(getDocs(collection(places(), "placeNominations")), "the service reads one nomination at a time");
});

test("the activity history: only the administrator reads it, nobody changes it", async () => {
  const entry = (actorUid, extra = {}) => ({ at: serverTimestamp(), actorUid, action: "photo.publish", target: "old-hall", summary: "Published.", ...extra });
  await assertSucceeds(setDoc(doc(places(), "adminActivity", "e1"), entry(ADMIN)));
  await assertSucceeds(setDoc(doc(collector(), "adminActivity", "e2"), entry(ADMIN, { action: "access.approve" })));
  await assertSucceeds(setDoc(doc(db(ADMIN), "adminActivity", "e3"), entry(ADMIN, { action: "place.edit" })));
  await assertFails(setDoc(doc(db(ADMIN), "adminActivity", "e4"), entry("someone")), "the administrator writes in their own name");
  await assertFails(setDoc(doc(db(OWNER), "adminActivity", "e5"), entry(OWNER)));
  await assertFails(setDoc(doc(places(), "adminActivity", "e6"), entry(ADMIN, { at: new Date(0) })), "the time is the server's");
  await assertFails(setDoc(doc(places(), "adminActivity", "e7"), entry(ADMIN, { latE7: 1 })));
  await assertSucceeds(getDocs(collection(db(ADMIN), "adminActivity")));
  for (const store of [db(OWNER), anyone(), places(), collector()]) {
    await assertFails(getDocs(collection(store, "adminActivity")));
    await assertFails(getDoc(doc(store, "adminActivity", "e1")));
  }
  for (const store of [db(ADMIN), places(), collector()]) {
    await assertFails(updateDoc(doc(store, "adminActivity", "e1"), { summary: "Changed." }));
    await assertFails(deleteDoc(doc(store, "adminActivity", "e1")));
  }
});

test("existing public places and their reading are unchanged", async () => {
  await assertSucceeds(getDoc(doc(anyone(), "communityPlaces", "old-hall")));
  await assertSucceeds(getDocs(collection(anyone(), "communityPlaces")));
  assert.ok(true);
});
