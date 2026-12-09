// My Profile (HPR #06H): the signed-in person sets a display name, an optional photograph and
// whether the profile is shown. It is hidden until they turn it on.

import {
  loadMyPhotoPreview,
  loadMyProfile,
  removeMyProfile,
  sanitizeProfilePhoto,
  saveMyProfile,
  watchProfileUser
} from "./profile-data.js";
import { buildUserAvatar } from "./user-avatar.js";
import { validateProfileName } from "./heritage-engine/profiles.js";

const $ = (id) => document.getElementById(id);
const els = {
  signedOut: $("myProfileSignedOut"),
  editor: $("myProfileEditor"),
  remove: $("myProfileRemove"),
  signIn: $("myProfileSignInLink"),
  preview: $("myProfilePreview"),
  form: $("myProfileForm"),
  name: $("profileDisplayName"),
  photo: $("profilePhoto"),
  removePhoto: $("profileRemovePhoto"),
  visible: $("profileVisible"),
  save: $("profileSave"),
  status: $("myProfileStatus"),
  removeAll: $("profileRemoveAll")
};

// What the form shows now: the saved profile plus any change not saved yet.
const state = { profile: null, previewUrl: "", newPhoto: null, removePhoto: false };

function setStatus(message, kind = "") {
  els.status.textContent = message;
  els.status.className = `profile-form__status${kind ? ` profile-form__status--${kind}` : ""}`;
}

function setPreviewUrl(url) {
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  state.previewUrl = url;
}

function renderPreview() {
  const name = els.name.value.replace(/\s+/g, " ").trim();
  const visible = els.visible.checked;
  const card = document.createElement("div");
  card.className = "profile-preview__card";
  card.appendChild(buildUserAvatar({ displayName: name, previewUrl: state.previewUrl, size: "large" }));
  const text = document.createElement("div");
  const shown = document.createElement("p");
  shown.className = "profile-preview__name";
  shown.textContent = visible && name ? name : "Approved community contributor";
  const note = document.createElement("p");
  note.className = "profile-preview__note";
  note.textContent = visible
    ? "Your profile is shown on comments and replies you choose to sign."
    : "Your profile is private. Comments show a neutral avatar and no name.";
  text.append(shown, note);
  card.appendChild(text);
  els.preview.replaceChildren(card);
  els.removePhoto.hidden = !state.previewUrl;
}

async function showProfile() {
  state.profile = await loadMyProfile();
  state.newPhoto = null;
  state.removePhoto = false;
  els.name.value = state.profile?.displayName || "";
  els.visible.checked = Boolean(state.profile?.visible);
  els.photo.value = "";
  setPreviewUrl(state.profile?.hasPhoto ? await loadMyPhotoPreview() : "");
  els.remove.hidden = !state.profile;
  renderPreview();
}

els.photo.addEventListener("change", async () => {
  const file = els.photo.files[0];
  if (!file) return;
  setStatus("Preparing photograph...");
  try {
    state.newPhoto = await sanitizeProfilePhoto(file);
    state.removePhoto = false;
    setPreviewUrl(URL.createObjectURL(state.newPhoto));
    setStatus("Photograph ready. Save to keep it.");
  } catch (error) {
    els.photo.value = "";
    setStatus(error.message, "error");
  }
  renderPreview();
});

els.removePhoto.addEventListener("click", () => {
  state.newPhoto = null;
  state.removePhoto = true;
  els.photo.value = "";
  setPreviewUrl("");
  renderPreview();
  setStatus("Photograph will be removed when you save.");
});

els.name.addEventListener("input", renderPreview);
els.visible.addEventListener("change", renderPreview);

els.form.addEventListener("submit", async (event) => {
  event.preventDefault();
  const displayName = els.name.value;
  const visible = els.visible.checked;
  const problem = (visible || displayName.trim()) ? validateProfileName(displayName) : "";
  if (problem) {
    setStatus(visible && !displayName.trim() ? "Enter a display name to show your profile." : problem, "error");
    els.name.focus();
    return;
  }
  els.save.disabled = true;
  setStatus("Saving...");
  try {
    await saveMyProfile({ displayName, visible, photo: state.newPhoto, removePhoto: state.removePhoto });
    await showProfile();
    setStatus(visible ? "Saved. Your profile is public." : "Saved. Your profile is private.", "success");
  } catch (error) {
    console.warn("Profile not saved", error?.code || "");
    setStatus(error?.message && !error.code ? error.message : "Your profile could not be saved. Please try again.", "error");
  } finally {
    els.save.disabled = false;
  }
});

els.removeAll.addEventListener("click", async () => {
  if (!window.confirm("Remove your profile and photographs? Comments will show a neutral avatar instead.")) return;
  els.removeAll.disabled = true;
  setStatus("Removing...");
  try {
    await removeMyProfile();
    await showProfile();
    setStatus("Your profile was removed.", "success");
  } catch (error) {
    console.warn("Profile not removed", error?.code || "");
    setStatus("Your profile could not be removed. Please try again.", "error");
  } finally {
    els.removeAll.disabled = false;
  }
});

watchProfileUser(async (user) => {
  els.signedOut.hidden = Boolean(user);
  els.editor.hidden = !user;
  els.signIn.hidden = Boolean(user);
  els.signIn.style.display = user ? "none" : "";   // the button style would otherwise override hidden
  if (!user) {
    els.remove.hidden = true;
    return;
  }
  try {
    await showProfile();
  } catch (error) {
    console.warn("Profile not loaded", error?.code || "");
    setStatus("Your profile could not be loaded. Please try again later.", "error");
  }
});
