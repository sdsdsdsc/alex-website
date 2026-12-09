// Place photographs for the administrator (HPR #06H): publish photographs a contributor allowed,
// add photographs of your own, choose the cover, captions and order, and remove public copies.
// The places service does the publishing and checks the contributor's permission itself; the
// buttons here only ask. Private originals are shown as previews and are never changed.

import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-auth.js";
import {
  collection, doc, getDoc, getDocs, query, where
} from "https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js";
import { getBlob, ref, uploadBytes } from "https://www.gstatic.com/firebasejs/11.0.1/firebase-storage.js";
import { auth, callService, db, storage } from "./collector-data.js";
import { orderPublicPhotos } from "./heritage-engine/place-photos.js";
import { PUBLISHABLE_RIGHTS } from "./heritage-engine/photo-permission.js";

const ADMIN_UID = "VT3I9KMktMXsdJeyYBye54Sgnqu2";
const $ = (id) => document.getElementById(id);
const previews = new Map();
let placeId = "";
let busy = false;

function el(tag, attributes = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(attributes).forEach(([key, value]) => {
    if (key === "class") node.className = value;
    else node.setAttribute(key, value);
  });
  children.flat().filter((child) => child !== null && child !== undefined && child !== false)
    .forEach((child) => node.append(child instanceof Node ? child : String(child)));
  return node;
}

function say(message) {
  $("actionStatus").textContent = message;
}

async function act(label, work) {
  if (busy) return;
  busy = true;
  say(`${label}...`);
  try {
    await work();
    say(`${label}: done.`);
    await showPlace(placeId);
  } catch (error) {
    say(`${label}: ${error.message || "refused"}.`);
  } finally {
    busy = false;
  }
}

function action(label, onClick, secondary = false) {
  const node = el("button", { type: "button", class: secondary ? "admin-button admin-button--secondary" : "admin-button" }, label);
  node.addEventListener("click", onClick);
  return node;
}

/** A private preview from the administrator's own Storage access. */
function preview(path) {
  const image = el("img", { alt: "Private preview", class: "admin-photo-list__preview" });
  if (!previews.has(path)) previews.set(path, getBlob(ref(storage, path)).then((blob) => URL.createObjectURL(blob)));
  previews.get(path).then((url) => { image.src = url; }, () => image.replaceWith(el("span", {}, "Preview not available")));
  return image;
}

async function loadPlaces() {
  const snapshot = await getDocs(collection(db, "communityPlaces"));
  const select = $("placeSelect");
  snapshot.docs
    .map((entry) => ({ id: entry.id, title: entry.data().title || entry.id }))
    .sort((a, b) => a.title.localeCompare(b.title))
    .forEach((place) => select.append(new Option(`${place.title} (${place.id})`, place.id)));
  const wanted = new URLSearchParams(window.location.search).get("place");
  if (wanted && [...select.options].some((option) => option.value === wanted)) {
    select.value = wanted;
    await showPlace(wanted);
  }
}

async function showPlace(id) {
  placeId = id;
  $("placePanel").hidden = !id;
  if (!id) return;
  const [placeSnap, photosSnap, nominationsSnap, sourcesSnap] = await Promise.all([
    getDoc(doc(db, "communityPlaces", id)),
    getDocs(collection(db, "communityPlaces", id, "photos")),
    getDocs(query(collection(db, "placeNominations"), where("promotedPlaceId", "==", id))),
    getDocs(query(collection(db, "placePhotoSources"), where("placeId", "==", id)))
  ]);
  const place = placeSnap.data() || {};
  const published = orderPublicPhotos(photosSnap.docs.map((entry) => ({ id: entry.id, ...entry.data() })), place.photoOrder || []);
  const sources = new Map(sourcesSnap.docs
    .map((entry) => ({ id: entry.id, ...entry.data() }))
    .filter((entry) => entry.state === "published" || entry.state === "uploading")
    .map((entry) => [entry.sourcePath, entry]));
  renderPublished(published, place.coverPhoto?.id);
  renderSources(nominationsSnap.docs.map((entry) => ({ id: entry.id, ...entry.data() })), sources);
}

function renderPublished(photos, coverId) {
  const list = $("publishedList");
  list.textContent = "";
  if (!photos.length) list.append(el("li", {}, "No published photographs yet."));
  photos.forEach((photo, index) => {
    const ids = { placeId, photoId: photo.id };
    list.append(el("li", { class: "admin-photo-list__item" },
      el("img", { src: photo.url, alt: photo.caption || "Published photograph", class: "admin-photo-list__preview" }),
      el("p", {}, photo.id === coverId ? el("strong", {}, "Cover · ") : "", `${photo.caption || "No caption"} · ${photo.credit}`),
      el("div", { class: "admin-actions" },
        photo.id === coverId ? null : action("Make cover", () => act("Cover", () => callService("/v1/admin/places:cover", ids))),
        action("Caption", () => {
          const caption = window.prompt("Caption (at most 300 characters):", photo.caption);
          if (caption !== null) act("Caption", () => callService("/v1/admin/places:caption", { ...ids, caption }));
        }, true),
        index > 0 ? action("Earlier", () => act("Order", () => callService("/v1/admin/places:move", { ...ids, direction: -1 })), true) : null,
        index < photos.length - 1 ? action("Later", () => act("Order", () => callService("/v1/admin/places:move", { ...ids, direction: 1 })), true) : null,
        action("Remove public copy", () => {
          if (window.confirm("Remove this public copy? The private original is kept, and it can be published again later.")) {
            act("Remove", () => callService("/v1/admin/places:remove", ids));
          }
        }, true))));
  });
}

function renderSources(nominations, sources) {
  const list = $("sourcesList");
  list.textContent = "";
  const withPhotos = nominations.filter((nomination) => nomination.evidenceStoragePath);
  if (!withPhotos.length) list.append(el("p", {}, "No promoted nomination with uploaded photographs."));
  withPhotos.forEach((nomination) => {
    const allowed = nomination.photoPublication === "allowed" && PUBLISHABLE_RIGHTS.includes(nomination.evidenceRightsStatus);
    const files = [nomination.evidenceStoragePath, ...(nomination.evidencePhotos || [])].filter(Boolean);
    const permission = allowed
      ? `The contributor allowed publication. Credit: ${nomination.photoCredit || "Contributor"}.`
      : "The contributor has not allowed publication. These photographs stay private.";
    list.append(el("article", { class: "admin-list__item" },
      el("p", {}, el("strong", {}, nomination.title || "Nomination"), ` · ${permission}`),
      el("ul", { class: "admin-photo-list" }, files.map((path) => {
        const done = sources.get(path);
        return el("li", { class: "admin-photo-list__item" }, preview(path),
          done
            ? el("p", {}, done.state === "published" ? "Published." : "Publication was interrupted. Publish again to finish it.")
            : null,
          allowed && done?.state !== "published"
            ? el("div", { class: "admin-actions" },
              action("Publish", () => act("Publish", () => callService("/v1/admin/places:publish",
                { placeId, nominationId: nomination.id, sourcePath: path, caption: nomination.evidenceImageCaption || "" }))),
              action("Publish as cover", () => act("Publish", () => callService("/v1/admin/places:publish",
                { placeId, nominationId: nomination.id, sourcePath: path, caption: nomination.evidenceImageCaption || "", cover: true })), true))
            : null);
      }))));
  });
}

$("uploadForm")?.addEventListener("submit", (event) => {
  event.preventDefault();
  const file = $("uploadFile").files[0];
  const target = placeId;   // the place chosen now, even if the selector changes during the upload
  if (!file || !target) return;
  if (file.size > 10 * 1024 * 1024) {
    say("The photograph must be at most 10 MB.");
    return;
  }
  act("Upload and publish", async () => {
    const uploadId = crypto.randomUUID();
    await uploadBytes(ref(storage, `place-photo-uploads/${auth.currentUser.uid}/${uploadId}`), file, { contentType: file.type });
    await callService("/v1/admin/places:publish", {
      placeId: target, uploadId, credit: $("uploadCredit").value, rightsStatus: $("uploadRights").value, caption: $("uploadCaption").value
    });
    event.target.reset();
  });
});

$("placeSelect")?.addEventListener("change", (event) => showPlace(event.target.value).catch((error) => say(error.message)));
$("reconcileButton")?.addEventListener("click", () => act("Check", async () => {
  const result = await callService("/v1/admin/places:reconcile", {});
  say(`Finished ${result.finished}, removed ${result.removed + result.withdrawn}, deleted ${result.filesDeleted} leftover files, failed ${result.failed}.`);
}));

onAuthStateChanged(auth, async (user) => {
  if (!user) {
    window.location.href = "admin-login.html?next=admin-place-photos.html";
    return;
  }
  if (user.uid !== ADMIN_UID) {
    $("adminStatus").textContent = "This page is for the administrator only.";
    return;
  }
  try {
    await loadPlaces();
    $("adminContent").hidden = false;
    $("adminStatus").textContent = "";
  } catch (error) {
    $("adminStatus").textContent = error.message || "Places could not be loaded.";
  }
});
