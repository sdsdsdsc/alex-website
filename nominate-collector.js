// Prepares the nomination form from one private Collector record.
// nominate-place.js loads this only when the page was opened with ?collectorRecord=.
// The original measurement and the private name and note are only read, never copied or changed.

import { loadNominations, loadPhotoBlob, loadPhotoUrl, loadPhotos, loadRecord } from "./collector-data.js";
import { button, createMap, el, facts, getNominationLabel, measurementRows } from "./collector-ui.js";
import {
  formatDistance, getCollectorNominationId, getDistanceMeters, getRecordLabel, getRecordNomination, getShortRecordId
} from "./heritage-engine/collector-records.js";

const MAX_PHOTOS = 5;
const NEARBY_METERS = 100;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const LEAFLET = {
  css: ["https://unpkg.com/leaflet@1.9.4/dist/leaflet.css", "sha384-sHL9NAb7lN7rfvG5lfHpm643Xkcjzp4jFvuavGOndn6pjVqS6ny56CAt3nsEVT4H"],
  js: ["https://unpkg.com/leaflet@1.9.4/dist/leaflet.js", "sha384-cxOPjt7s7Iz04uaHJceBmS+qpjv2JkIHNVcuOrM+YHwZOmJGBXI00mdUXEq65HTH"]
};

function addStyles(href, integrity) {
  return new Promise((resolve) => {
    document.head.append(el("link", {
      rel: "stylesheet", href, integrity, crossorigin: integrity ? "anonymous" : null, onload: resolve, onerror: resolve
    }));
  });
}

/** Waits for the styles too: Leaflet finds its marker pictures through them when the first marker is drawn. */
function loadLeaflet() {
  const [src, integrity] = LEAFLET.js;
  return Promise.all([addStyles(...LEAFLET.css), new Promise((resolve) => {
    document.head.append(el("script", { src, integrity, crossorigin: "anonymous", onload: resolve, onerror: resolve }));
  })]);
}

const nominationLink = (nomination, label) => el("a", { href: `my-nominations.html#nomination-${nomination.id}` }, label);

function showAlreadyNominated(section, recordId, { latest }) {
  section.replaceChildren(
    el("h3", {}, "This point already has a nomination"),
    el("p", {}, `${getShortRecordId(recordId)} was nominated as "${latest.title}". Status: ${getNominationLabel(latest.nominationStatus)}.`),
    el("div", { class: "admin-actions" }, nominationLink(latest, "Open the nomination"), el("a", { href: `collector.html#records/${recordId}` }, "Back to the record")));
}

/** The map and buttons that move or round the proposed location in the form's own fields. */
function buildLocationEditor(record, form) {
  const { lat, lng } = form.elements;
  const distance = el("p", { role: "status", "aria-live": "polite" });
  const container = el("div", { class: "collector-map collector-map--small", "aria-label": "Proposed location" });
  let marker = null;

  const read = () => (lat.value.trim() && lng.value.trim() && lat.checkValidity() && lng.checkValidity()
    ? { lat: Number(lat.value), lng: Number(lng.value) } : null);
  const update = () => {
    const proposed = read();
    if (!proposed) {
      distance.textContent = "No exact location will be sent. The address you write will describe the place.";
      return;
    }
    const meters = getDistanceMeters(record, proposed);
    distance.textContent = meters < 1 ? "The proposed location is exactly where you saved the point."
      : `The proposed location is ${formatDistance(meters)} from where you saved the point.`;
    marker?.setLatLng(proposed);
  };
  const propose = (point, digits = 7) => {
    lat.value = String(Number(point.lat.toFixed(digits)));
    lng.value = String(Number(point.lng.toFixed(digits)));
    update();
  };
  const clear = () => { lat.value = ""; lng.value = ""; update(); };

  propose(record);
  lat.addEventListener("input", update);
  lng.addEventListener("input", update);
  return {
    node: el("div", {},
      el("h4", {}, "Proposed location"),
      el("p", {}, "Drag the marker or click the map to move it. You can also round it to protect a private or fragile place. If the nomination is published, the proposed location becomes public. Your original measurement never changes."),
      container, distance,
      el("div", { class: "admin-actions" },
        button("Use the saved point", () => propose(record)),
        button("Round to about 100 m", () => propose(read() || record, 3)),
        button("Round to about 1 km", () => propose(read() || record, 2)),
        button("Send no coordinates", clear))),
    showMap() {
      const map = createMap(container);
      if (!map) return;
      const { L } = window;
      L.circleMarker([record.lat, record.lng], { radius: 7, weight: 3, color: "#fff", fillColor: "#17475b", fillOpacity: 1 })
        .bindTooltip("Where you saved the point").addTo(map);
      marker = L.marker([record.lat, record.lng], { draggable: true, title: "Proposed location", alt: "Proposed location" }).addTo(map);
      marker.on("dragend", () => propose(marker.getLatLng()));
      map.on("click", (event) => propose(event.latlng.wrap()));
      map.setView([record.lat, record.lng], 17);
      update();
    }
  };
}

function buildPhotoChoice(uid, photos, onChange) {
  const message = el("p", { class: "public-auth-help", role: "status" }, "None selected.");
  const boxes = photos.map((photo) => {
    const input = el("input", { type: "checkbox", value: photo.id, "aria-label": photo.original.fileName });
    const image = el("img", { alt: "" });
    loadPhotoUrl(uid, photo.id).then((url) => { image.src = url; }).catch(() => { image.alt = "No preview"; input.disabled = true; });
    return { photo, input, node: el("label", { class: "collector-choice" }, image, el("span", {}, input, " Send this one")) };
  });
  const chosen = () => boxes.filter(({ input }) => input.checked).map(({ photo }) => photo);
  boxes.forEach(({ input }) => input.addEventListener("change", () => {
    if (chosen().length > MAX_PHOTOS) input.checked = false;
    message.textContent = chosen().length ? `${chosen().length} of at most ${MAX_PHOTOS} selected.` : "None selected.";
    onChange(chosen().length);
  }));
  return {
    chosen,
    node: el("div", {},
      el("h4", {}, "Photographs"),
      photos.length
        ? el("p", {}, "Tick the confirmed photographs you want the reviewer to see. Nothing is sent unless you tick it. Copies are sent without camera details or GPS.")
        : el("p", {}, "No confirmed photographs belong to this record. You can match some first, or add an image in Step 5."),
      el("div", { class: "collector-thumbs" }, boxes.map(({ node }) => node)),
      photos.length ? message : null)
  };
}

/**
 * Fills the form for this record. Returns null when it cannot be nominated now, otherwise
 * { nominationId, fields, getPhotos(), showExisting() } for the submission.
 */
async function prepareCollectorNomination({ user, recordId, form, section, onPhotos }) {
  if (!document.querySelector('link[href="collector.css"]')) addStyles("collector.css");
  section.hidden = false;
  section.replaceChildren(el("p", {}, "Opening your Collector record..."));
  const record = UUID.test(recordId) ? await loadRecord(user.uid, recordId).catch((error) => {
    if (error?.code === "permission-denied") return null;
    throw error;
  }) : null;
  if (!record) {
    section.replaceChildren(el("h3", {}, "Collector record not found"),
      el("p", {}, "This record does not exist or belongs to another account. Open it again from your own list."),
      el("div", { class: "admin-actions" }, el("a", { href: "collector.html" }, "My Collector"), el("a", { href: "nominate-place.html" }, "Nominate without a Collector")));
    return null;
  }

  const [nominations, allPhotos] = await Promise.all([loadNominations(user.uid), loadPhotos(user.uid)]);
  const current = getRecordNomination(record.id, nominations);
  if (!current.nextAttempt) {
    showAlreadyNominated(section, record.id, current);
    return null;
  }

  const leaflet = window.L ? Promise.resolve() : loadLeaflet();
  const photos = buildPhotoChoice(user.uid, allPhotos.filter((photo) => photo.recordUuid === record.id && photo.role === "photo"), onPhotos);
  const location = buildLocationEditor(record, form);
  const nearby = nominations.filter((nomination) => nomination.sourceDeviceRecordId !== record.id
    && Number.isFinite(nomination.lat) && Number.isFinite(nomination.lng) && getDistanceMeters(record, nomination) <= NEARBY_METERS);
  section.replaceChildren(...[
    el("h3", {}, `From your Collector record ${getRecordLabel(record)}`),
    current.latest && el("p", {}, "Your last nomination of this point was not accepted. ", nominationLink(current.latest, "Read it again"), " before you send a new one."),
    nearby.length > 0 && el("div", { class: "collector-waiting" }, el("p", {}, "You already nominated something within 100 m. Is it the same place?"),
      el("ul", {}, nearby.map((nomination) => el("li", {}, nominationLink(nomination, nomination.title), ` (${getNominationLabel(nomination.nominationStatus)})`)))),
    el("p", {}, "This is your original private measurement. Only what you write and select on this page is sent for review."),
    facts(measurementRows(record)), location.node, photos.node
  ].filter(Boolean));
  leaflet.then(() => location.showMap());

  return {
    nominationId: await getCollectorNominationId(record.id, current.nextAttempt),
    fields: { sourceDeviceRecordId: record.id, sourceAttempt: current.nextAttempt },
    async getPhotos() {
      return Promise.all(photos.chosen().map(async (photo, index) => {
        // Cameras whose picture format this browser cannot draw have only a thumbnail.
        const blob = await loadPhotoBlob(user.uid, photo.id, "web").catch(() => loadPhotoBlob(user.uid, photo.id, "thumb"));
        return { photoId: photo.id, file: new File([blob], `collector-photo-${index + 1}.jpg`, { type: "image/jpeg" }) };
      }));
    },
    /** After a submission or a refusal: shows the nomination if there is one now. */
    async showExisting() {
      const now = getRecordNomination(record.id, await loadNominations(user.uid));
      if (now.nextAttempt) return false;
      showAlreadyNominated(section, record.id, now);
      return true;
    }
  };
}

export { prepareCollectorNomination };
