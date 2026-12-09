// Public place photographs (HPR #06H). The places service writes the cover and the gallery; these
// helpers only read them, and accept nothing but its own public addresses.

const PUBLIC_PHOTO_URL = /^https:\/\/firebasestorage\.googleapis\.com\/v0\/b\/[a-z0-9.-]+\/o\/place-photos%2F[a-z0-9-]+%2F[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg\?alt=media$/;

export const RIGHTS_LABELS = Object.freeze({
  "own-work": "Contributor's own photograph",
  "permission-granted": "Shared with permission",
  "public-domain-or-open-license": "Public domain or open licence"
});

const text = (value) => (typeof value === "string" ? value.trim() : "");

export function isPublicPhotoUrl(value) {
  return typeof value === "string" && PUBLIC_PHOTO_URL.test(value);
}

/** A published photograph's display fields, or null if anything is off. */
export function toPublicPhoto(entry) {
  if (!entry || !isPublicPhotoUrl(entry.url)) return null;
  return {
    id: text(entry.id),
    url: entry.url,
    width: Number.isInteger(entry.width) ? entry.width : null,
    height: Number.isInteger(entry.height) ? entry.height : null,
    caption: text(entry.caption),
    credit: text(entry.credit) || "Contributor",
    rightsLabel: RIGHTS_LABELS[entry.rightsStatus] || ""
  };
}

export function getCoverPhoto(place = {}) {
  return toPublicPhoto(place.coverPhoto);
}

/**
 * The image a card or page shows: the published cover if there is one, otherwise the place's
 * own imageUrl (checked by the caller's toSafeUrl), otherwise null.
 */
export function getPlaceImage(place = {}, toSafeUrl = () => "") {
  const cover = getCoverPhoto(place);
  if (cover) return { ...cover, kind: "cover" };
  const url = toSafeUrl(place.imageUrl);
  return url ? { url, kind: "image", caption: "", credit: "" } : null;
}

/** photos: [{id, ...}] from the photos subcollection; order: the place's photoOrder. */
export function orderPublicPhotos(photos = [], order = []) {
  const position = new Map((Array.isArray(order) ? order : []).map((id, index) => [id, index]));
  return photos
    .filter((photo) => position.has(photo.id))
    .map(toPublicPhoto)
    .filter(Boolean)
    .sort((a, b) => position.get(a.id) - position.get(b.id));
}
