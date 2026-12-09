// The contributor's permission to publish their uploaded nomination photographs (HPR #06H).
// firestore.rules accepts exactly these changes from the nomination's owner, and the places
// service checks the permission again before and while it publishes anything.

export const PUBLISHABLE_RIGHTS = Object.freeze(["own-work", "permission-granted", "public-domain-or-open-license"]);
export const PHOTO_CREDIT_MAX = 100;

export function hasPrivatePhotographs(nomination = {}) {
  return typeof nomination.evidenceStoragePath === "string" && nomination.evidenceStoragePath.length > 0;
}

/** "allowed", "withdrawn", "not-allowed", or "not-asked" for nominations made before HPR #06H. */
export function photoPublicationState(nomination = {}) {
  const value = nomination.photoPublication;
  return ["allowed", "withdrawn", "not-allowed"].includes(value) ? value : "not-asked";
}

export function photoPublicationLabel(nomination = {}) {
  return {
    allowed: "You allowed these photographs to be published.",
    withdrawn: "You withdrew permission. Your photographs are private.",
    "not-allowed": "Your photographs are private.",
    "not-asked": "Your photographs are private."
  }[photoPublicationState(nomination)];
}

/**
 * The update for allowing publication. rightsStatus is needed only when the nomination's own is
 * not publishable. Returns {update} or {error}. time: serverTimestamp().
 */
export function buildAllowUpdate(nomination, { rightsStatus, credit }, time) {
  if (!hasPrivatePhotographs(nomination)) return { error: "This nomination has no uploaded photographs." };
  const rights = PUBLISHABLE_RIGHTS.includes(nomination.evidenceRightsStatus) ? nomination.evidenceRightsStatus : rightsStatus;
  if (!PUBLISHABLE_RIGHTS.includes(rights)) {
    return { error: "Choose whether you took the photographs, have permission, or they are openly licensed." };
  }
  const cleanCredit = String(credit ?? "").trim();
  if (cleanCredit.length > PHOTO_CREDIT_MAX || /[<>]/.test(cleanCredit)) {
    return { error: `The credit must be at most ${PHOTO_CREDIT_MAX} characters, without < or >.` };
  }
  const update = { photoPublication: "allowed", photoCredit: cleanCredit || null, photoPublicationUpdatedAt: time };
  if (rights !== nomination.evidenceRightsStatus) update.evidenceRightsStatus = rights;
  return { update };
}

export function buildWithdrawUpdate(time) {
  return { photoPublication: "withdrawn", photoPublicationUpdatedAt: time };
}
