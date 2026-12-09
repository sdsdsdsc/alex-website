// Security rules for user profiles (HPR #06H): the private profile, the random-key claim, the public
// card, profile photographs, and the author key on comments and replies.

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test, { after, before, beforeEach } from "node:test";
import { assertFails, assertSucceeds, initializeTestEnvironment } from "@firebase/rules-unit-testing";
import {
  collection, deleteDoc, deleteField, doc, getDoc, getDocs, serverTimestamp, setDoc, setLogLevel, updateDoc, writeBatch
} from "firebase/firestore";
import { deleteObject, getBytes, listAll, ref, uploadBytes } from "firebase/storage";

const ADMIN = "VT3I9KMktMXsdJeyYBye54Sgnqu2";
const OWNER = "profile-owner";
const OTHER = "someone-else";
const KEY = "AbCdEfGhIjKlMnOpQrStUv12";
const OTHER_KEY = "ZyXwVuTsRqPoNmLkJiHgFe98";
const BUCKET = "gs://profiles-rules-test.appspot.com";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
const PHOTO_URL = (key) =>
  `https://firebasestorage.googleapis.com/v0/b/profiles-rules-test.appspot.com/o/public-profile-photos%2F${key}%2Fphoto.jpg?alt=media&token=0a1b2c3d-1111-2222-3333-444455556666`;
let env;

const as = (uid, claims = {}) => env.authenticatedContext(uid, { email: `${uid}@example.org`, ...claims });
const db = (uid, claims) => as(uid, claims).firestore();
const anyone = () => env.unauthenticatedContext().firestore();
const files = (context) => context.storage(BUCKET);

const profile = (extra = {}) => ({
  publicKey: KEY, displayName: "Sam Lee", visible: true, hasPhoto: false, updatedAt: serverTimestamp(), ...extra
});
const card = (extra = {}) => ({ displayName: "Sam Lee", updatedAt: serverTimestamp(), ...extra });

/** The first save, as the My Profile page does it: claim the key, save the profile, show the card. */
function createProfile(uid = OWNER, key = KEY, settings = profile(), publicCard = card()) {
  const store = db(uid);
  const batch = writeBatch(store);
  batch.set(doc(store, "profileKeys", key), { uid });
  batch.set(doc(store, "userProfiles", uid), { ...settings, publicKey: key });
  if (publicCard) batch.set(doc(store, "publicProfiles", key), publicCard);
  return batch.commit();
}

const contribution = (extra = {}) => ({
  placeId: "old-hall", submittedByUid: OWNER, contributionStatus: "submitted", contributionText: "A comment.",
  createdAt: serverTimestamp(), updatedAt: serverTimestamp(), ...extra
});
const reply = (extra = {}) => ({
  placeId: "old-hall", contributionId: "approved-1", replyText: "A reply.", replyStatus: "submitted",
  submittedAt: serverTimestamp(), submittedByUid: OWNER, ...extra
});

async function seed(fn) {
  await env.withSecurityRulesDisabled((context) => fn(context.firestore(), context));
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
  await seed((store) => setDoc(doc(store, "placeContributions", "approved-1"), {
    placeId: "old-hall", contributionStatus: "approved", contributionText: "Approved."
  }));
});

test("the owner creates a profile; anyone can read the public card, which holds only a name and photo", async () => {
  await assertSucceeds(createProfile());
  await assertSucceeds(getDoc(doc(anyone(), "publicProfiles", KEY)));
  await assertSucceeds(getDoc(doc(db(OWNER), "userProfiles", OWNER)));
  await assertSucceeds(getDoc(doc(db(OWNER), "profileKeys", KEY)));
  for (const extra of [{ email: "a@b.org" }, { uid: OWNER }, { submittedByUid: OWNER }, { collectorDevice: "x" }]) {
    await assertFails(setDoc(doc(db(OWNER), "publicProfiles", KEY), card(extra)), JSON.stringify(extra));
  }
});

test("private parts stay private: no one else reads the profile or the key claim, and no one lists cards", async () => {
  await assertSucceeds(createProfile());
  for (const store of [db(OTHER), anyone()]) {
    await assertFails(getDoc(doc(store, "userProfiles", OWNER)));
    await assertFails(getDoc(doc(store, "profileKeys", KEY)));
    await assertFails(getDocs(collection(store, "userProfiles")));
    await assertFails(getDocs(collection(store, "profileKeys")));
    await assertFails(getDocs(collection(store, "publicProfiles")));
  }
  await assertSucceeds(getDoc(doc(db(ADMIN), "userProfiles", OWNER)));
  await assertSucceeds(getDocs(collection(db(ADMIN), "publicProfiles")));
});

test("the public card exists only while visible, and only with the profile's own name", async () => {
  await assertFails(createProfile(OWNER, KEY, profile({ visible: false })));
  await assertFails(createProfile(OWNER, KEY, profile(), card({ displayName: "Someone Else" })));
  await assertSucceeds(createProfile(OWNER, KEY, profile({ visible: false, displayName: "" }), null));
  await assertFails(setDoc(doc(db(OWNER), "publicProfiles", KEY), card()));
  // Turning it on: the profile and the card together.
  const store = db(OWNER);
  const batch = writeBatch(store);
  batch.set(doc(store, "userProfiles", OWNER), profile());
  batch.set(doc(store, "publicProfiles", KEY), card());
  await assertSucceeds(batch.commit());
});

test("display names: 1 to 60 characters, trimmed, and never an email address", async () => {
  for (const name of ["", " Sam", "Sam ", "x".repeat(61), "sam@example.org"]) {
    await assertFails(createProfile(OWNER, KEY, profile({ displayName: name }), card({ displayName: name })), name);
  }
  await assertSucceeds(createProfile(OWNER, KEY, profile({ displayName: "李 小明" }), card({ displayName: "李 小明" })));
});

test("no one can take over another person's key or card", async () => {
  await assertSucceeds(createProfile());
  // Claim the same key, point a profile at it, or write the card.
  await assertFails(setDoc(doc(db(OTHER), "profileKeys", KEY), { uid: OTHER }));
  await assertFails(setDoc(doc(db(OTHER), "userProfiles", OTHER), profile()));
  await assertFails(createProfile(OTHER, KEY));
  await assertFails(setDoc(doc(db(OTHER), "publicProfiles", KEY), card({ displayName: "Fake" })));
  await assertFails(deleteDoc(doc(db(OTHER), "publicProfiles", KEY)));
  await assertFails(setDoc(doc(db(OTHER), "profileKeys", OTHER_KEY), { uid: OWNER }));
  // The key never changes and the claim is never released.
  await assertSucceeds(setDoc(doc(db(OTHER), "profileKeys", OTHER_KEY), { uid: OTHER }));
  await assertFails(updateDoc(doc(db(OWNER), "userProfiles", OWNER), { publicKey: OTHER_KEY, updatedAt: serverTimestamp() }));
  await assertFails(deleteDoc(doc(db(OWNER), "profileKeys", KEY)));
  await assertFails(updateDoc(doc(db(OWNER), "profileKeys", KEY), { uid: OTHER }));
  await assertFails(setDoc(doc(db(OWNER), "profileKeys", "short"), { uid: OWNER }));
});

test("the photograph address must be this key's own public photograph", async () => {
  await assertFails(createProfile(OWNER, KEY, profile(), card({ photoUrl: "https://evil.example/x.jpg" })));
  await assertFails(createProfile(OWNER, KEY, profile(), card({ photoUrl: PHOTO_URL(OTHER_KEY) })));
  await assertSucceeds(createProfile(OWNER, KEY, profile({ hasPhoto: true }), card({ photoUrl: PHOTO_URL(KEY) })));
});

test("service accounts cannot make profiles", async () => {
  for (const claims of [{ collectorService: true }, { placesService: true }]) {
    const store = db("service", claims);
    const batch = writeBatch(store);
    batch.set(doc(store, "profileKeys", KEY), { uid: "service" });
    batch.set(doc(store, "userProfiles", "service"), profile());
    await assertFails(batch.commit());
  }
});

test("the owner hides or removes the profile; the administrator can take down a card", async () => {
  await assertSucceeds(createProfile());
  const store = db(OWNER);
  // Hiding or removing without taking the card down is refused.
  await assertFails(setDoc(doc(store, "userProfiles", OWNER), profile({ visible: false })));
  await assertFails(deleteDoc(doc(store, "userProfiles", OWNER)));
  const hide = writeBatch(store);
  hide.set(doc(store, "userProfiles", OWNER), profile({ visible: false }));
  hide.delete(doc(store, "publicProfiles", KEY));
  await assertSucceeds(hide.commit());
  await assertSucceeds(deleteDoc(doc(store, "userProfiles", OWNER)));
  assert.equal((await getDoc(doc(anyone(), "publicProfiles", KEY))).exists(), false);
  // A new key next time; the old key stays claimed, so old comments can never show someone else.
  await assertSucceeds(createProfile(OWNER, OTHER_KEY));
  await assertFails(createProfile(OTHER, KEY));
  await assertSucceeds(deleteDoc(doc(db(ADMIN), "publicProfiles", OTHER_KEY)));
});

test("profile photographs: private copy for the owner, public copy only for the key's owner, small JPEGs only", async () => {
  await assertSucceeds(createProfile());
  const owner = files(as(OWNER));
  await assertSucceeds(uploadBytes(ref(owner, `profile-photos/${OWNER}/photo.jpg`), JPEG, { contentType: "image/jpeg" }));
  await assertSucceeds(uploadBytes(ref(owner, `public-profile-photos/${KEY}/photo.jpg`), JPEG, { contentType: "image/jpeg" }));
  await assertSucceeds(getBytes(ref(files(env.unauthenticatedContext()), `public-profile-photos/${KEY}/photo.jpg`)));
  await assertFails(getBytes(ref(files(env.unauthenticatedContext()), `profile-photos/${OWNER}/photo.jpg`)));
  await assertFails(getBytes(ref(files(as(OTHER)), `profile-photos/${OWNER}/photo.jpg`)));
  await assertFails(listAll(ref(files(env.unauthenticatedContext()), "public-profile-photos")));
  await assertFails(listAll(ref(files(as(OTHER)), "profile-photos")));
  // Someone else, a wrong type, a large file, another name in the folder.
  await assertFails(uploadBytes(ref(files(as(OTHER)), `public-profile-photos/${KEY}/photo.jpg`), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(files(as(OTHER)), `profile-photos/${OWNER}/photo.jpg`), JPEG, { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(owner, `public-profile-photos/${KEY}/photo.jpg`), JPEG, { contentType: "image/png" }));
  await assertFails(uploadBytes(ref(owner, `public-profile-photos/${KEY}/photo.jpg`), new Uint8Array(200 * 1024 + 1), { contentType: "image/jpeg" }));
  await assertFails(uploadBytes(ref(owner, `public-profile-photos/${KEY}/other.jpg`), JPEG, { contentType: "image/jpeg" }));
  await assertFails(deleteObject(ref(files(as(OTHER)), `public-profile-photos/${KEY}/photo.jpg`)));
  await assertSucceeds(deleteObject(ref(owner, `public-profile-photos/${KEY}/photo.jpg`)));
  await assertSucceeds(deleteObject(ref(owner, `profile-photos/${OWNER}/photo.jpg`)));
});

test("comments and replies carry only the author's own key", async () => {
  await assertSucceeds(createProfile());
  await assertSucceeds(createProfile(OTHER, OTHER_KEY));
  await assertSucceeds(setDoc(doc(db(OWNER), "placeContributions", "c-own"), contribution({ publicAuthorKey: KEY })));
  await assertFails(setDoc(doc(db(OWNER), "placeContributions", "c-other"), contribution({ publicAuthorKey: OTHER_KEY })));
  await assertFails(setDoc(doc(db(OWNER), "placeContributions", "c-bad"), contribution({ publicAuthorKey: "not-a-key" })));
  await assertSucceeds(setDoc(doc(db(OWNER), "placeContributions", "c-none"), contribution()));
  await assertSucceeds(setDoc(doc(db(OWNER), "placeContributionReplies", "r-own"), reply({ publicAuthorKey: KEY })));
  await assertFails(setDoc(doc(db(OWNER), "placeContributionReplies", "r-other"), reply({ publicAuthorKey: OTHER_KEY })));
});

test("approval keeps the author key, and the approved comment shows it without private fields", async () => {
  await assertSucceeds(createProfile());
  await assertSucceeds(setDoc(doc(db(OWNER), "placeContributions", "c-own"), contribution({ publicAuthorKey: KEY, submitterEmail: "x@example.org" })));
  await assertFails(getDoc(doc(anyone(), "placeContributions", "c-own")));
  // The admin page removes the private fields when approving.
  await assertSucceeds(updateDoc(doc(db(ADMIN), "placeContributions", "c-own"), {
    contributionStatus: "approved", reviewedAt: serverTimestamp(), updatedAt: serverTimestamp(),
    submittedByUid: deleteField(), submitterEmail: deleteField()
  }));
  await assertSucceeds(getDoc(doc(anyone(), "placeContributions", "c-own")));
  // The administrator cannot swap in a different key when approving a reply.
  await assertSucceeds(setDoc(doc(db(OWNER), "placeContributionReplies", "r-own"), reply({ publicAuthorKey: KEY })));
  const approved = (key) => ({
    placeId: "old-hall", contributionId: "approved-1", replyText: "A reply.", replyStatus: "approved",
    approvedAt: serverTimestamp(), publicSafe: true, ...(key ? { publicAuthorKey: key } : {})
  });
  let submittedAt;
  await seed(async (store) => { submittedAt = (await getDoc(doc(store, "placeContributionReplies", "r-own"))).data().submittedAt; });
  await assertFails(setDoc(doc(db(ADMIN), "placeContributionReplies", "r-own"), { ...approved(OTHER_KEY), submittedAt }));
  await assertSucceeds(setDoc(doc(db(ADMIN), "placeContributionReplies", "r-own"), { ...approved(KEY), submittedAt }));
  await assertSucceeds(getDoc(doc(anyone(), "placeContributionReplies", "r-own")));
});
