// User profiles for every page of Alex's Photo Board (HPR #06H).
// Private part: userProfiles/{uid} and the photograph at profile-photos/{uid}/photo.jpg (owner only).
// Public part, only while the owner chooses to show it: publicProfiles/{key} and
// public-profile-photos/{key}/photo.jpg, under a random key that says nothing about the account.
// Security rules check every step again; nothing here is trusted on its own.

import { initializeApp, getApp, getApps } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js";
import { getAuth, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import {
  deleteDoc,
  doc,
  getDoc,
  getFirestore,
  serverTimestamp,
  writeBatch
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";
import {
  deleteObject,
  getBlob,
  getDownloadURL,
  getStorage,
  ref as storageRef,
  uploadBytes
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-storage.js";
import {
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_SIZE,
  buildPublicProfile,
  buildUserProfile,
  createProfileKey,
  isProfileKey,
  privateProfilePhotoPath,
  publicProfilePhotoPath,
  readPublicProfile,
  validateProfileName,
  validateProfilePhotoFile
} from "./heritage-engine/profiles.js";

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
const JPEG = { contentType: "image/jpeg", cacheControl: "public, max-age=3600" };

function watchProfileUser(callback) {
  return onAuthStateChanged(auth, callback);
}

function requireUser() {
  const user = auth.currentUser;
  if (!user) throw new Error("Please sign in first.");
  return user;
}

/** The signed-in person's own profile, or null when they have none yet. */
async function loadMyProfile() {
  const user = requireUser();
  const snapshot = await getDoc(doc(db, "userProfiles", user.uid));
  return snapshot.exists() ? snapshot.data() : null;
}

/** The owner's private photograph as a local address for previews, or "" when there is none. */
async function loadMyPhotoPreview() {
  const user = requireUser();
  try {
    return URL.createObjectURL(await getBlob(storageRef(storage, privateProfilePhotoPath(user.uid))));
  } catch {
    return "";
  }
}

/** Public cards for these keys. Hidden or removed profiles are simply missing. */
async function loadPublicProfiles(keys) {
  const unique = [...new Set(keys.filter(isProfileKey))];
  const entries = await Promise.all(unique.map(async (key) => {
    try {
      const snapshot = await getDoc(doc(db, "publicProfiles", key));
      return [key, snapshot.exists() ? readPublicProfile(snapshot.data(), key) : null];
    } catch {
      return [key, null];
    }
  }));
  return new Map(entries.filter(([, card]) => card));
}

/**
 * Re-draws a picked photograph as a small square JPEG: centred, at most 256 by 256 pixels, under
 * 200 KB. Drawing it again on a canvas leaves out all camera, date and location data.
 */
async function sanitizeProfilePhoto(file) {
  const problem = validateProfilePhotoFile(file);
  if (problem) throw new Error(problem);
  let bitmap;
  try {
    bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new Error("This file could not be read as a photograph.");
  }
  const side = Math.min(bitmap.width, bitmap.height);
  if (side < 32) throw new Error("This photograph is too small.");
  const size = Math.min(PROFILE_PHOTO_SIZE, side);
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, size, size);
  context.drawImage(bitmap, (bitmap.width - side) / 2, (bitmap.height - side) / 2, side, side, 0, 0, size, size);
  bitmap.close?.();
  for (const quality of [0.86, 0.75, 0.6, 0.45]) {
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", quality));
    if (blob && blob.size <= PROFILE_PHOTO_MAX_BYTES) return blob;
  }
  throw new Error("This photograph could not be made small enough.");
}

async function removeFile(path) {
  try {
    await deleteObject(storageRef(storage, path));
  } catch (error) {
    if (error?.code !== "storage/object-not-found") throw error;
  }
}

/** Claims a new random key and creates the private profile, hidden. */
async function createProfile(uid) {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const publicKey = createProfileKey();
    const batch = writeBatch(db);
    batch.set(doc(db, "profileKeys", publicKey), { uid });
    batch.set(doc(db, "userProfiles", uid), buildUserProfile({ publicKey }, serverTimestamp()));
    try {
      await batch.commit();
      return { publicKey, displayName: "", visible: false, hasPhoto: false };
    } catch (error) {
      if (attempt === 2) throw error;   // a key already taken: try another one
    }
  }
  throw new Error("Could not create a profile.");
}

/**
 * Saves the profile.
 * @param {{ displayName: string, visible: boolean, photo?: Blob | null, removePhoto?: boolean }} changes
 *   photo is a sanitized JPEG from sanitizeProfilePhoto.
 */
async function saveMyProfile({ displayName, visible, photo = null, removePhoto = false }) {
  const user = requireUser();
  const name = typeof displayName === "string" ? displayName.replace(/\s+/g, " ").trim() : "";
  if (visible || name) {
    const problem = validateProfileName(name);
    if (problem) throw new Error(problem);
  }
  const current = (await loadMyProfile()) || (await createProfile(user.uid));
  const key = current.publicKey;
  let hasPhoto = Boolean(current.hasPhoto);

  if (photo) {
    if (!(photo instanceof Blob) || photo.type !== "image/jpeg" || photo.size > PROFILE_PHOTO_MAX_BYTES) {
      throw new Error("Please choose the photograph again.");
    }
    await uploadBytes(storageRef(storage, privateProfilePhotoPath(user.uid)), photo, { contentType: "image/jpeg" });
    hasPhoto = true;
  } else if (removePhoto) {
    await removeFile(privateProfilePhotoPath(user.uid));
    hasPhoto = false;
  }

  // The public photograph exists only while the profile is shown.
  let photoUrl = "";
  if (visible && hasPhoto) {
    const bytes = photo || await getBlob(storageRef(storage, privateProfilePhotoPath(user.uid)));
    const publicRef = storageRef(storage, publicProfilePhotoPath(key));
    await uploadBytes(publicRef, bytes, JPEG);
    // Always the standard public address (the same address in production; a test emulator's otherwise).
    const download = new URL(await getDownloadURL(publicRef));
    photoUrl = `https://firebasestorage.googleapis.com${download.pathname}${download.search}`;
  }

  // Hiding the profile or removing its photograph: delete the public photograph first. If that
  // fails, nothing is saved and the page says so, so a hidden profile never leaves a public copy.
  if (!visible || !hasPhoto) await removeFile(publicProfilePhotoPath(key));

  const batch = writeBatch(db);
  batch.set(doc(db, "userProfiles", user.uid),
    buildUserProfile({ publicKey: key, displayName: name, visible, hasPhoto }, serverTimestamp()));
  if (visible) {
    batch.set(doc(db, "publicProfiles", key), buildPublicProfile({ displayName: name, photoUrl }, key, serverTimestamp()));
  } else {
    batch.delete(doc(db, "publicProfiles", key));
  }
  await batch.commit();
  return { publicKey: key, displayName: name, visible, hasPhoto, photoUrl };
}

/**
 * Removes the whole profile: the public card, both photographs and the private settings.
 * Comments that showed it go back to the neutral avatar. The old key stays reserved for this
 * account, so no one else can ever appear on those comments.
 */
async function removeMyProfile() {
  const user = requireUser();
  const current = await loadMyProfile();
  if (current?.publicKey) {
    await removeFile(publicProfilePhotoPath(current.publicKey));
    await deleteDoc(doc(db, "publicProfiles", current.publicKey));
  }
  await removeFile(privateProfilePhotoPath(user.uid));
  await deleteDoc(doc(db, "userProfiles", user.uid));
}

export {
  loadMyPhotoPreview,
  loadMyProfile,
  loadPublicProfiles,
  removeMyProfile,
  sanitizeProfilePhoto,
  saveMyProfile,
  watchProfileUser
};
