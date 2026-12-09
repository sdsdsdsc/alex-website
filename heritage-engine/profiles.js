// User profiles (HPR #06H): one reusable profile for the whole site.
// A profile has a private part (userProfiles/{uid}) and, only while the owner chooses to show it,
// a public card (publicProfiles/{key}) under a random key. The public card holds a display name and
// an optional photograph: never an email address, an account ID or any Collector data.

const PROFILE_KEY_PATTERN = /^[A-Za-z0-9_-]{24}$/;
const PROFILE_NAME_MAX = 60;
const PROFILE_PHOTO_MAX_BYTES = 200 * 1024;          // the stored JPEG (Storage rules enforce it too)
const PROFILE_PHOTO_INPUT_MAX_BYTES = 10 * 1024 * 1024; // the file the person picks
const PROFILE_PHOTO_SIZE = 256;                       // square, in pixels
const PROFILE_PHOTO_INPUT_TYPES = Object.freeze(["image/jpeg", "image/png", "image/webp"]);
const PUBLIC_PROFILE_FIELDS = Object.freeze(["displayName", "photoUrl"]);
const NEUTRAL_PUBLIC_NAME = "Approved community contributor";

function cleanName(value) {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** A new random public key: 24 URL-safe characters, unrelated to the account. */
function createProfileKey(random = globalThis.crypto) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes = random.getRandomValues(new Uint8Array(24));
  return Array.from(bytes, (byte) => alphabet[byte & 63]).join("");
}

function isProfileKey(value) {
  return typeof value === "string" && PROFILE_KEY_PATTERN.test(value);
}

/** Returns an error message, or "" when the display name may be shown publicly. */
function validateProfileName(value) {
  const name = cleanName(value);
  if (!name) return "Enter a display name.";
  if (name.length > PROFILE_NAME_MAX) return `Use at most ${PROFILE_NAME_MAX} characters.`;
  if (/@/.test(name)) return "Please don't use an email address as your display name.";
  return "";
}

/** Returns an error message, or "" when the picked file may be turned into a profile photograph. */
function validateProfilePhotoFile(file) {
  if (!file) return "Choose a photograph.";
  if (!PROFILE_PHOTO_INPUT_TYPES.includes(file.type)) return "Use a JPEG, PNG or WebP photograph.";
  if (file.size > PROFILE_PHOTO_INPUT_MAX_BYTES) return "That photograph is larger than 10 MB.";
  return "";
}

function publicProfilePhotoPath(key) {
  if (!isProfileKey(key)) throw new Error("Invalid profile key.");
  return `public-profile-photos/${key}/photo.jpg`;
}

function privateProfilePhotoPath(uid) {
  if (typeof uid !== "string" || !uid) throw new Error("Sign in first.");
  return `profile-photos/${uid}/photo.jpg`;
}

/** Only a download address of this key's own public photograph is accepted. */
function isPublicProfilePhotoUrl(url, key) {
  if (typeof url !== "string" || url.length > 400 || !isProfileKey(key)) return false;
  const pattern = new RegExp(
    `^https://firebasestorage\\.googleapis\\.com/v0/b/[a-z0-9.-]+/o/public-profile-photos%2F${key}%2Fphoto\\.jpg\\?alt=media&token=[A-Za-z0-9-]+$`
  );
  return pattern.test(url);
}

/** The private settings document. */
function buildUserProfile({ publicKey, displayName = "", visible = false, hasPhoto = false }, updatedAt) {
  if (!isProfileKey(publicKey)) throw new Error("Invalid profile key.");
  const name = cleanName(displayName);
  if (visible && validateProfileName(name)) throw new Error(validateProfileName(name));
  if (name && validateProfileName(name)) throw new Error(validateProfileName(name));
  return { publicKey, displayName: name, visible: Boolean(visible), hasPhoto: Boolean(hasPhoto), updatedAt };
}

/** The public card: a name and, if there is one, the photograph's public address. Nothing else. */
function buildPublicProfile({ displayName, photoUrl = "" }, key, updatedAt) {
  const name = cleanName(displayName);
  const error = validateProfileName(name);
  if (error) throw new Error(error);
  const card = { displayName: name, updatedAt };
  if (photoUrl) {
    if (!isPublicProfilePhotoUrl(photoUrl, key)) throw new Error("Invalid profile photograph address.");
    card.photoUrl = photoUrl;
  }
  return card;
}

/** What a page may show for an author: only the fields of the public card, checked again. */
function readPublicProfile(record, key) {
  if (!record || !isProfileKey(key)) return null;
  const name = cleanName(record.displayName);
  if (validateProfileName(name)) return null;
  const photoUrl = isPublicProfilePhotoUrl(record.photoUrl, key) ? record.photoUrl : "";
  return { displayName: name, photoUrl };
}

/** Up to two initials from a display name, for the avatar fallback. */
function profileInitials(name) {
  return cleanName(name).split(" ").filter(Boolean).slice(0, 2)
    .map((word) => Array.from(word)[0].toUpperCase()).join("");
}

export {
  NEUTRAL_PUBLIC_NAME,
  PROFILE_NAME_MAX,
  PROFILE_PHOTO_INPUT_MAX_BYTES,
  PROFILE_PHOTO_INPUT_TYPES,
  PROFILE_PHOTO_MAX_BYTES,
  PROFILE_PHOTO_SIZE,
  PUBLIC_PROFILE_FIELDS,
  buildPublicProfile,
  buildUserProfile,
  createProfileKey,
  isProfileKey,
  isPublicProfilePhotoUrl,
  privateProfilePhotoPath,
  profileInitials,
  publicProfilePhotoPath,
  readPublicProfile,
  validateProfileName,
  validateProfilePhotoFile
};
