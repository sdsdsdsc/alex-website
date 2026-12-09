// The site's one avatar for a person (HPR #06H): always a circle of the same size, showing the
// person's public profile photograph, else their initials, else a neutral figure. System notices use
// their own square icons, so they are never mistaken for a person.

import { isPublicProfilePhotoUrl, profileInitials } from "./heritage-engine/profiles.js";

const NEUTRAL_FIGURE = '<svg viewBox="0 0 24 24" width="60%" height="60%" fill="currentColor" aria-hidden="true">'
  + '<circle cx="12" cy="8" r="4.2"/><path d="M3.5 21c.8-4.4 4.2-7 8.5-7s7.7 2.6 8.5 7z"/></svg>';

/**
 * @param {{ displayName?: string, photoUrl?: string, key?: string, previewUrl?: string, size?: "small" | "large" }} person
 *   photoUrl is shown only when it is the public photograph of this key. previewUrl is a local blob:
 *   address, used only by My Profile to show the owner their own photograph before it is public.
 */
function buildUserAvatar({ displayName = "", photoUrl = "", key = "", previewUrl = "", size = "" } = {}) {
  const avatar = document.createElement("span");
  avatar.className = size ? `user-avatar user-avatar--${size}` : "user-avatar";
  avatar.setAttribute("aria-hidden", "true");
  const initials = profileInitials(displayName);

  const showFallback = () => {
    avatar.replaceChildren();
    avatar.classList.toggle("user-avatar--anonymous", !initials);
    if (initials) avatar.textContent = initials;
    else avatar.innerHTML = NEUTRAL_FIGURE;
  };

  const source = (typeof previewUrl === "string" && previewUrl.startsWith("blob:")) ? previewUrl
    : (isPublicProfilePhotoUrl(photoUrl, key) ? photoUrl : "");
  if (source) {
    const image = document.createElement("img");
    image.src = source;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", showFallback, { once: true });
    avatar.appendChild(image);
  } else {
    showFallback();
  }
  return avatar;
}

export { buildUserAvatar };
