// The private Collector workspace: overview, map and records, photograph matching, unmatched photographs.

import * as data from "./collector-data.js";
import { makeStoredCopies, readPhotograph, readSidecars } from "./collector-import.js";
import { button, createMap, el, facts, formatDay, formatTime, formatUtc, getNominationLabel, measurementRows, plural } from "./collector-ui.js";
import {
  DEFAULT_MATCH_SETTINGS, METHOD_LABELS, comparePhotoWithRecord, getAnchorCorrection, proposeClockCorrection, suggestMatches, toStoredMatching
} from "./heritage-engine/collector-matching.js";
import { buildPhotoEntry, buildPhotoMove, getCameraName, getPhotoTimeMs } from "./heritage-engine/collector-photos.js";
import {
  filterCollectorRecords, findReferencedRecords, formatDuration, getRecordLabel, getRecordNomination, groupRecordsIntoSessions
} from "./heritage-engine/collector-records.js";

const $ = (id) => document.getElementById(id);
const TABS = ["overview", "records", "match", "unlinked"];
const STRENGTH_LABELS = { strong: "Likely", fair: "Possible", weak: "Weak" };
const AMBIGUOUS = "ambiguous";
const UNMATCHED = "unmatched";
const ZONES = Array.from({ length: 105 }, (_, i) => (i - 48) * 15);   // UTC-12:00 to UTC+14:00

const state = {
  user: null, records: [], devices: [], photos: [], nominations: [], account: null,
  recordId: null, tab: "overview", recordMap: null, matchMap: null,
  items: [], results: new Map(), cameras: {}, limits: { ...DEFAULT_MATCH_SETTINGS }, group: null, saving: false
};

const recordById = (id) => state.records.find((record) => record.id === id) || null;
const photosOf = (recordId) => state.photos.filter((photo) => photo.recordUuid === recordId);
const unlinkedPhotos = () => state.photos.filter((photo) => !photo.recordUuid);

function setStatus(message, type = "") {
  const node = $("collectorStatus");
  node.textContent = message;
  node.className = type === "error" ? "admin-error" : type === "success" ? "admin-success" : "admin-status";
}

async function attempt(action, done) {
  try {
    await action();
    if (done) setStatus(done, "success");
    return true;
  } catch (error) {
    console.error("Collector page action failed:", error?.code || error?.name);
    setStatus(error?.code?.includes("permission-denied") || error?.code?.includes("unauthorized")
      ? "That was refused. Reload the page and try again." : error?.message || "That did not work. Please try again.", "error");
    return false;
  }
}

// ---- Shared pieces ------------------------------------------------------------------------------

function decorateRecords() {
  state.records.forEach((record) => {
    const { latest, nextAttempt } = getRecordNomination(record.id, state.nominations);
    record.photoCount = photosOf(record.id).length;
    record.nomination = latest;
    record.nextAttempt = nextAttempt;
    record.nominationLabel = latest ? getNominationLabel(latest.nominationStatus) : "";
    record.nominationTitle = latest?.title || "";
  });
}

function savedThumb(photo, onclick) {
  const image = el("img", { alt: photo.original.fileName, loading: "lazy" });
  data.loadPhotoUrl(state.user.uid, photo.id).then((url) => { image.src = url; }, () => { image.replaceWith(el("span", {}, "Preview not available")); });
  return el("button", { type: "button", class: "collector-thumb", title: photo.original.fileName, onclick }, image,
    photo.role === "record-id" && el("span", { class: "collector-badge" }, "Record ID"));
}

function recordOptions(selected, emptyLabel) {
  const newest = [...state.records].sort((a, b) => (b.timeMs ?? b.receivedMs) - (a.timeMs ?? a.receivedMs));
  return [el("option", { value: "" }, emptyLabel), ...newest.map((record) => el("option", {
    value: record.id, selected: record.id === selected
  }, `${getRecordLabel(record)} · ${formatTime(record.timeMs ?? record.receivedMs)}`))];
}

// Leaflet reads a tooltip given as a string as HTML. Names and file names go in as elements, so they stay text.
function drawMarkers(view, records, selectedId, onSelect, extra = []) {
  if (!view?.map) return;
  const { L } = window;
  view.layer.clearLayers();
  records.forEach((record) => {
    const chosen = record.id === selectedId;
    L.circleMarker([record.lat, record.lng], {
      radius: chosen ? 11 : 8, weight: 3, color: chosen ? "#111" : "#fff", fillColor: chosen ? "#fcbf49" : record.nomination ? "#2f7a54" : "#17475b", fillOpacity: 1
    }).bindTooltip(el("span", {}, getRecordLabel(record))).on("click", () => onSelect(record.id)).addTo(view.layer);
  });
  extra.forEach((photo) => L.circleMarker([photo.lat, photo.lng], {
    radius: 5, weight: 2, color: "#b23a48", fillColor: "#fff", fillOpacity: 1
  }).bindTooltip(el("span", {}, photo.label)).addTo(view.layer));
}

function openMap(id) {
  const map = createMap($(id));
  return { map, layer: map && window.L.layerGroup().addTo(map), fitted: "" };
}

function fitMap(view, points) {
  if (!view?.map || !points.length) return;
  view.map.invalidateSize();
  const key = points.map((point) => `${point.lat},${point.lng}`).join(";");
  if (view.fitted === key) return;
  view.fitted = key;
  view.map.fitBounds(points.map((point) => [point.lat, point.lng]), { padding: [40, 40], maxZoom: 17, animate: false });
}

// ---- Overview -----------------------------------------------------------------------------------

function renderOverview() {
  const sessions = groupRecordsIntoSessions(state.records.filter((record) => record.inboxStatus !== "archived"));
  const nominated = state.records.filter((record) => record.nomination).length;
  const active = state.devices.filter((device) => device.status === "active").length;
  const tile = (value, label, action) => el("button", { type: "button", class: "collector-tile", onclick: action }, el("strong", {}, String(value)), el("span", {}, label));
  const panel = $("panel-overview");
  if (!state.records.length) {
    panel.replaceChildren(el("div", { class: "admin-card" },
      el("h3", {}, active ? "No records yet" : "Connect your Collector"),
      el("ol", { class: "collector-steps" },
        el("li", {}, "Pair your Collector on ", el("a", { href: "my-devices.html" }, "My devices"), "."),
        el("li", {}, "Save points in the field by pressing OK."),
        el("li", {}, "Connect it to Wi-Fi or your phone's hotspot and press OK on its Sync page. The points appear here."),
        el("li", {}, "Match your photographs, then nominate the places that matter."))));
    return;
  }
  panel.replaceChildren(
    el("div", { class: "collector-tiles" },
      tile(state.records.length, state.records.length === 1 ? "record" : "records", () => showTab("records")),
      tile(sessions.length, sessions.length === 1 ? "fieldwork session" : "fieldwork sessions", () => showTab("records")),
      tile(state.photos.length - unlinkedPhotos().length, "matched photographs", () => showTab("records")),
      tile(unlinkedPhotos().length, "unmatched photographs", () => showTab("unlinked")),
      tile(nominated, "nominated", () => { $("recordFilters").elements.nomination.value = "nominated"; showTab("records"); }),
      tile(active, active === 1 ? "paired device" : "paired devices", () => { window.location.href = "my-devices.html"; })),
    el("div", { class: "admin-card" }, el("h3", {}, "Latest sessions"),
      sessions.slice(0, 5).map((session) => el("div", { class: "collector-row collector-session" },
        el("div", {}, el("strong", {}, formatDay(session.startMs)), el("div", {}, describeSession(session))),
        el("div", { class: "admin-actions" }, button("Open", () => { selectRecord(session.records[0].id); showTab("records"); })))),
      state.account && el("p", { class: "public-auth-help" },
        `${state.account.photoCount} of ${state.account.photoLimit} photograph places used. Only small private copies are stored. Keep your originals.`)));
}

function describeSession(session) {
  const photos = session.records.reduce((total, record) => total + record.photoCount, 0);
  const length = session.endMs - session.startMs;
  return `${plural(session.records.length, "record")}, ${plural(photos, "photograph")}${length > 60000 ? `, over ${formatDuration(length / 1000)}` : ""}`;
}

// ---- Map and records ----------------------------------------------------------------------------

function getFilteredRecords() {
  const form = $("recordFilters").elements;
  const day = (value, add = 0) => (value ? new Date(`${value}T00:00:00`).getTime() + add : 0);
  return filterCollectorRecords(state.records, {
    text: form.text.value, photos: form.photos.value, nomination: form.nomination.value, view: form.view.value,
    fromMs: day(form.from.value), toMs: day(form.to.value, 86400000)
  });
}

function renderRecords() {
  const records = getFilteredRecords();
  const list = $("recordList");
  list.replaceChildren(...(records.length ? groupRecordsIntoSessions(records).map((session) => el("section", {},
    el("h3", {}, formatDay(session.startMs)), el("p", {}, describeSession(session)),
    session.records.map((record) => el("button", {
      type: "button", class: "collector-item", "aria-pressed": String(record.id === state.recordId), onclick: () => selectRecord(record.id)
    }, el("strong", {}, record.shortId), record.placeName && el("span", { class: "collector-name" }, record.placeName), el("span", {}, formatTime(record.timeMs ?? record.receivedMs)),
    el("span", { class: "collector-chips" },
      record.photoCount > 0 && el("span", { class: "collector-chip" }, plural(record.photoCount, "photo")),
      record.nominationLabel && el("span", { class: "collector-chip collector-chip--good" }, record.nominationLabel)))))) : [el("p", {}, "No records match.")]));
  if (state.tab !== "records") return;
  state.recordMap ??= openMap("recordMap");
  drawMarkers(state.recordMap, records, state.recordId, selectRecord);
  fitMap(state.recordMap, records);
  renderDetails();
}

function selectRecord(id) {
  state.recordId = id;
  renderRecords();
  const record = recordById(id);
  if (state.tab === "records" && record) state.recordMap?.map?.panTo([record.lat, record.lng]);
}

function renderNomination(record) {
  const nominate = record.nextAttempt && el("div", { class: "admin-actions" },
    el("a", { href: `nominate-place.html?collectorRecord=${record.id}` }, record.nomination ? "Nominate again" : "Nominate this place"));
  if (!record.nomination) return el("section", {}, el("h4", {}, "Nomination"), el("p", {}, "Not nominated. Nothing about this point is public."), nominate);
  const { promotedPlaceId, title } = record.nomination;
  return el("section", {}, el("h4", {}, "Nomination"),
    el("p", {}, el("strong", {}, title), `: ${record.nominationLabel}`),
    el("div", { class: "admin-actions" }, el("a", { href: `my-nominations.html#nomination-${record.nomination.id}` }, "Open the nomination"),
      promotedPlaceId && el("a", { href: `place.html?id=${encodeURIComponent(promotedPlaceId)}` }, "Open the public place")),
    nominate);
}

function renderDetails() {
  const record = recordById(state.recordId);
  const panel = $("recordDetails");
  if (!record) {
    panel.replaceChildren(el("p", {}, "Choose a record on the map or in the list."));
    return;
  }
  const photos = photosOf(record.id);
  const waiting = state.items.filter((item) => !item.saved && getItemRecordId(item) === record.id);
  const note = el("textarea", { rows: "3", maxlength: "2000", "aria-label": "Private note" });
  note.value = record.note;
  const placeName = el("input", { type: "text", maxlength: "120", "aria-label": "Private place name" });
  placeName.value = record.placeName;
  const archived = record.inboxStatus === "archived";
  panel.replaceChildren(
    el("h3", { class: "collector-id" }, record.shortId), record.placeName && el("p", { class: "collector-name" }, record.placeName),
    facts([...measurementRows(record), ["Sync", `Received ${formatTime(record.receivedMs)}`], ["Full record ID", el("code", {}, record.id)]]),
    el("p", { class: "public-auth-help" }, "This is the original measurement. It cannot be changed."),
    el("section", {}, el("h4", {}, `Photographs (${photos.length})`),
      photos.length ? el("div", { class: "collector-thumbs" }, photos.map((photo) => savedThumb(photo, () => openPhoto(photo.id)))) : el("p", {}, "No confirmed photographs."),
      waiting.length > 0 && el("div", { class: "collector-waiting" },
        el("p", {}, `${plural(waiting.length, "photograph")} suggested or confirmed but not saved yet:`),
        el("div", { class: "collector-thumbs" }, waiting.slice(0, 12).map((item) => localThumb(item))),
        el("div", { class: "admin-actions" }, button("Review them", () => { state.group = record.id; showTab("match"); })))),
    renderNomination(record),
    el("section", {}, el("h4", {}, "Private name and note"),
      el("label", { class: "collector-stack" }, "Place name (optional)", placeName), el("label", { class: "collector-stack" }, "Note (optional)", note),
      el("p", { class: "public-auth-help" }, "Private to your account. They are never copied to a nomination and do not change the measurement."),
      el("div", { class: "admin-actions" },
        button("Save name and note", () => attempt(async () => {
          const changes = { placeName: placeName.value.trim(), note: note.value.trim(), inboxStatus: archived ? "archived" : "reviewed" };
          await data.updateRecord(record, changes);
          Object.assign(record, changes);
          renderRecords();
        }, "Name and note saved.")),
        button(archived ? "Move back to current records" : "Archive this record", () => attempt(async () => {
          const inboxStatus = archived ? "reviewed" : "archived";
          await data.updateRecord(record, { inboxStatus });
          record.inboxStatus = inboxStatus;
          renderAll();
        }, archived ? "Moved back." : "Archived. It is hidden from the list, not deleted.")))));
}

// ---- Saved photographs --------------------------------------------------------------------------

function renderUnlinked() {
  const photos = unlinkedPhotos();
  $("panel-unlinked").replaceChildren(el("div", { class: "admin-card" }, el("h3", {}, `Unmatched photographs (${photos.length})`),
    el("p", {}, "Saved photographs that belong to no record yet. Open one to link it. They stay here until you link or remove them."),
    photos.length > 0 && el("div", { class: "collector-thumbs" }, photos.map((photo) => savedThumb(photo, () => openPhoto(photo.id)))),
    state.items.some((item) => !item.saved && !getItemRecordId(item)) && el("p", {},
      "Photographs without a record from your current import are under ", button("Match photographs", () => showTab("match"), { class: "collector-link" }), ".")));
}

async function changePhoto(photo, changes, message) {
  const ok = await attempt(() => data.updatePhoto(state.user.uid, photo.id, changes), message);
  if (ok) Object.assign(photo, changes);
  renderAll();
  openPhoto(photo.id);
}

function openPhoto(photoId) {
  const dialog = $("photoDialog");
  const photo = state.photos.find((entry) => entry.id === photoId);
  if (!photo) {
    dialog.close();
    return;
  }
  const { original } = photo;
  const record = recordById(photo.recordUuid);
  const image = el("img", { alt: original.fileName, class: "collector-dialog__image" });
  const { uid } = state.user;
  data.loadPhotoUrl(uid, photo.id, "web").catch(() => data.loadPhotoUrl(uid, photo.id)).then((url) => { image.src = url; }, () => {
    image.replaceWith(el("p", {}, "No preview is stored for this photograph."));
  });
  const target = el("select", { "aria-label": "Record" }, recordOptions(photo.recordUuid, "No record"));
  const note = el("textarea", { rows: "2", maxlength: "2000", "aria-label": "Private note" });
  note.value = photo.note || "";
  const history = photo.history.map((step) => el("li", {}, `${formatTime(step.at * 1000)}: ${step.action}${step.recordUuid ? ` ${recordById(step.recordUuid)?.shortId || ""}` : ""} (${METHOD_LABELS[step.method] || step.method || "manual"})`));
  dialog.replaceChildren(
    el("div", { class: "collector-row" }, el("h3", {}, original.fileName), button("Close", () => dialog.close(), { class: "collector-link" })),
    image,
    facts([
      ["Record", record ? getRecordLabel(record) : "None"],
      ["Linked by", record ? `You. ${METHOD_LABELS[photo.matching.method]}` : null],
      ["Why it was suggested", photo.matching.reasons?.join(". ") || null],
      ["Camera time", original.capturedLocal ? `${original.capturedLocal.replace("T", " ")}${describeOffset(original)}` : "Not recorded"],
      ["Clock correction", photo.matching.clockCorrectionS ? `${formatDuration(photo.matching.clockCorrectionS)} ${photo.matching.clockCorrectionS > 0 ? "fast" : "slow"}` : null],
      ["Camera", getCameraName(original)],
      ["Photo position", Number.isFinite(original.lat) ? `${original.lat.toFixed(6)}, ${original.lng.toFixed(6)}` : "None in the file"]
    ]),
    el("div", { class: "collector-row" }, el("label", {}, "Link to ", target), el("div", { class: "admin-actions" },
      button("Move", () => changePhoto(photo, buildPhotoMove(photo, target.value || null, Date.now()), target.value ? "Photograph moved." : "Photograph unlinked."), { disabled: state.saving }),
      button(photo.role === "record-id" ? "This shows the place" : "This only shows a record ID", () => changePhoto(photo, {
        role: photo.role === "record-id" ? "photo" : "record-id",
        history: [...photo.history, { at: Math.floor(Date.now() / 1000), action: "role", recordUuid: photo.recordUuid, method: photo.matching.method }]
      }, "Changed.")))),
    ...(photo.role === "record-id" ? [el("p", { class: "public-auth-help" }, "Reference photograph. It is never offered for a nomination.")] : []),
    el("label", { class: "collector-stack" }, "Private note", note),
    el("div", { class: "admin-actions" },
      button("Save note", () => changePhoto(photo, { note: note.value.trim() }, "Note saved.")),
      button("Remove photograph", async () => {
        if (!window.confirm("Remove this photograph and its private details from your workspace? Your original file is not affected.")) return;
        if (await attempt(() => data.removePhoto(uid, photo.id), "Photograph removed.")) {
          state.photos = state.photos.filter((entry) => entry !== photo);
          dialog.close();
          renderAll();
        }
      })),
    el("details", {}, el("summary", {}, "History"), el("ul", {}, history)));
  if (!dialog.open) dialog.showModal();
}

function describeOffset(original) {
  if (original.timeSource === "file-modified") return " UTC (file date, not the camera)";
  if (original.timeSource === "gps") return " UTC (from GPS)";
  return original.offsetMinutes === undefined ? " (no time zone recorded)" : ` ${formatZone(original.offsetMinutes)}`;
}

const formatZone = (minutes) => `UTC${minutes < 0 ? "-" : "+"}${String(Math.floor(Math.abs(minutes) / 60)).padStart(2, "0")}:${String(Math.abs(minutes) % 60).padStart(2, "0")}`;

// ---- Matching -----------------------------------------------------------------------------------

const RESTORED = "Already saved in your workspace. Its missing picture has now been stored";

/** Choosing a saved photograph again completes it when its picture never arrived. */
async function restorePictures(item) {
  try {
    const restored = await data.restorePhotoImages(state.user.uid, item.id, await makeStoredCopies(item));
    if (restored) return RESTORED;
  } catch (error) {
    console.error("Saved picture not checked:", error?.code || error?.name);
  } finally {
    if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
  }
  return "Already saved in your workspace";
}

async function importFiles(fileList) {
  const files = [...fileList].filter((file) => !file.name.startsWith("."));
  if (!files.length || state.saving) return;
  const problems = [];
  const sidecars = await readSidecars(files);
  const photos = files.filter((file) => !/\.(json|xmp|aae|thm|txt)$/i.test(file.name));
  const known = new Set([...state.items, ...state.photos].map((photo) => photo.id));
  for (const [index, file] of photos.entries()) {
    $("importStatus").textContent = `Reading ${index + 1} of ${photos.length} on this computer...`;
    let item;
    try {
      item = await readPhotograph(file, { sidecars, lookForCodes: $("lookForCodes").checked });
    } catch {
      item = { problem: "Could not be read" };
    }
    if (!item.problem && known.has(item.id)) {
      const saved = state.photos.some((photo) => photo.id === item.id);
      item = { problem: saved ? await restorePictures(item) : "The same photograph is already in this import" };
    }
    if (item.problem) problems.push(`${file.name}: ${item.problem}`);
    else {
      known.add(item.id);
      state.items.push(item);
    }
  }
  $("importStatus").textContent = `${plural(state.items.length, "photograph")} ready. ${problems.some((problem) => problem.endsWith(RESTORED)) ? "No new photograph" : "Nothing"} has been uploaded.`;
  const list = $("importProblems");
  list.hidden = !problems.length;
  list.querySelector("summary").textContent = `${plural(problems.length, "file")} left out`;
  list.querySelector("ul").replaceChildren(...problems.map((problem) => el("li", {}, problem)));
  state.group = null;
  rematch();
}

const currentRecords = () => state.records.filter((record) => record.inboxStatus !== "archived");
const unsaved = () => state.items.filter((item) => !item.saved);

/** The record an imported photograph is shown under: the person's choice, else the suggestion. */
function getItemRecordId(item) {
  if (item.decision) return item.decision.recordId;
  return state.results.get(item.id)?.best?.recordId || null;
}

function getItemGroup(item) {
  if (item.decision) return item.decision.recordId || UNMATCHED;
  const result = state.results.get(item.id);
  return result?.status === "suggested" ? result.best.recordId : result?.status || UNMATCHED;
}

function rematch() {
  unsaved().forEach((item) => {
    state.cameras[item.camera] ??= { offsetMinutes: -new Date(item.original.capturedLocal || Date.now()).getTimezoneOffset(), correctionS: 0 };
  });
  state.results = suggestMatches(unsaved(), currentRecords(), state.limits, state.cameras);
  renderMatch();
}

function decide(items, recordId, candidate) {
  items.forEach((item) => {
    const settings = state.cameras[item.camera];
    const record = recordById(recordId);
    const base = candidate || (record && { ...comparePhotoWithRecord({ ...item, timeMs: getPhotoTimeMs(item.original, settings) }, record, state.limits), method: "manual" });
    const corrected = item.original.timeSource === "exif" ? settings.correctionS : 0;
    item.decision = { recordId, matching: recordId ? toStoredMatching(base, corrected) : { method: "none" } };
  });
  renderMatch();
}

function renderCameras() {
  const cameras = Map.groupBy ? Map.groupBy(unsaved(), (item) => item.camera) : unsaved().reduce((map, item) => map.set(item.camera, [...(map.get(item.camera) || []), item]), new Map());
  $("cameraList").replaceChildren(...[...cameras].map(([camera, items]) => {
    const settings = state.cameras[camera];
    const own = items.filter((item) => item.original.timeSource === "exif");
    const withoutZone = own.some((item) => item.original.offsetMinutes === undefined);
    const placed = items.filter((item) => Number.isFinite(item.original.lat)).length;
    const total = settings.correctionS;
    const size = Math.abs(total);
    const apply = (correctionS) => { settings.correctionS = correctionS; rematch(); };
    const inputs = [["Days", Math.floor(size / 86400), 3650], ["Hours", Math.floor((size % 86400) / 3600), 23], ["Min", Math.floor((size % 3600) / 60), 59], ["Sec", size % 60, 59]]
      .map(([label, value, max]) => [label, el("input", { type: "number", min: "0", max: String(max), value: String(value), "aria-label": `${label}, ${camera}` })]);
    const direction = el("select", { "aria-label": `Clock direction, ${camera}` }, el("option", { value: "1", selected: total >= 0 }, "fast"), el("option", { value: "-1", selected: total < 0 }, "slow"));
    const read = () => {
      const [d, h, m, s] = inputs.map(([, input]) => Math.max(0, Number(input.value) || 0));
      apply(Number(direction.value) * (d * 86400 + h * 3600 + m * 60 + s));
    };
    const offer = proposeClockCorrection(items, currentRecords(), { offsetMinutes: settings.offsetMinutes });
    const useful = offer && Math.abs(offer.correctionS - total) > 120;
    return el("div", { class: "collector-camera" },
      el("h4", {}, camera),
      el("p", {}, `${plural(items.length, "photograph")}. ${placed === items.length ? "All have a GPS position." : placed ? `${placed} have a GPS position.` : "None has a GPS position."}`,
        items.some((item) => item.original.timeSource === "file-modified") && " Some have no camera time, so the file date is used."),
      withoutZone && el("label", { class: "collector-inline" }, "The camera's clock was set to ", el("select", {
        onchange: (event) => { settings.offsetMinutes = Number(event.target.value); rematch(); }
      }, ZONES.map((zone) => el("option", { value: String(zone), selected: zone === settings.offsetMinutes }, formatZone(zone))))),
      own.length > 0 && el("div", { class: "collector-clock" }, "Its clock was ", inputs.map(([label, input]) => el("label", {}, input, label)), direction, button("Apply", read)),
      useful && el("div", { class: "collector-offer" },
        el("p", {}, `This clock looks ${formatDuration(offer.correctionS)} ${offer.correctionS > 0 ? "fast" : "slow"}. ${offer.basis === "record-id"
          ? `${plural(offer.support, "record ID photograph")} agree.` : `With that change, photographs start at ${offer.support} of your saved points.`} The photographs themselves are not changed.`),
        el("div", { class: "admin-actions" }, button("Use this correction", () => apply(offer.correctionS)))));
  }));
}

function localThumb(item) {
  return el("figure", { class: "collector-local" }, item.previewUrl ? el("img", { src: item.previewUrl, alt: item.original.fileName, loading: "lazy" }) : el("span", { class: "collector-nopreview" }, item.noPreview));
}

function renderCard(item) {
  const result = state.results.get(item.id);
  const settings = state.cameras[item.camera];
  const recordId = getItemRecordId(item);
  const record = recordById(recordId);
  const time = getPhotoTimeMs(item.original, settings);
  const candidate = result?.candidates.find((entry) => entry.recordId === recordId);
  const reasons = item.decision?.matching.reasons || candidate?.reasons || [];
  const select = el("select", { "aria-label": `Record for ${item.original.fileName}`, onchange: (event) => {
    const id = event.target.value || null;
    decide([item], id, result?.candidates.find((entry) => entry.recordId === id));
  } }, recordOptions(recordId, "No record"));
  const reference = el("input", { type: "text", maxlength: "20", placeholder: "HC-0000-0000", "aria-label": "Record ID on the screen", value: item.reference || "", onchange: (event) => {
    item.reference = event.target.value;
    item.decision = undefined;
    if (item.reference && findReferencedRecords(item.reference, currentRecords()).length !== 1) setStatus("No record has that ID. Check the letters and numbers.", "error");
    else setStatus("");
    rematch();
  } });
  return el("article", { class: `collector-card${item.decision ? " collector-card--decided" : ""}` },
    localThumb(item),
    el("div", {},
      el("strong", {}, item.original.fileName),
      el("p", {}, time === null ? "No time recorded" : el("span", { title: formatUtc(time) }, formatTime(time)), item.original.timeSource === "file-modified" && " (file date)"),
      el("div", { class: "collector-chips" },
        item.decision ? el("span", { class: "collector-chip collector-chip--good" }, item.decision.recordId ? "Confirmed by you" : "No record, by you")
          : record && el("span", { class: "collector-chip" }, `${STRENGTH_LABELS[result.strength]} suggestion`),
        record && el("span", { class: "collector-chip" }, METHOD_LABELS[item.decision?.matching.method || candidate?.method || "manual"])),
      reasons.length > 0 && el("ul", { class: "collector-reasons" }, reasons.map((reason) => el("li", {}, reason))),
      !item.decision && result?.status === AMBIGUOUS && el("div", {}, el("p", {}, "More than one record fits:"), result.candidates.slice(0, 4).map((entry) => el("div", { class: "collector-candidate" },
        button(getRecordLabel(recordById(entry.recordId)), () => decide([item], entry.recordId, entry)), el("span", {}, entry.reasons.slice(0, 2).join(". "))))),
      !item.decision && result?.near?.length > 0 && el("ul", { class: "collector-reasons" }, result.near.map((entry) => el("li", {}, `${getRecordLabel(recordById(entry.recordId))}: ${entry.reasons.join(". ")}`))),
      el("label", { class: "collector-inline" }, "Record ", select),
      el("label", { class: "public-auth-checkbox" }, el("input", { type: "checkbox", checked: item.role === "record-id", onchange: (event) => {
        item.role = event.target.checked ? "record-id" : "photo";
        if (!event.target.checked) item.reference = "";
        item.decision = undefined;
        rematch();
      } }), el("span", {}, "Shows the Collector's record ID, not the place")),
      item.role === "record-id" && el("label", { class: "collector-inline" }, "ID on the screen ", reference),
      el("div", { class: "admin-actions" },
        !item.decision && record && button("Confirm", () => decide([item], recordId, candidate)),
        item.decision && button("Undo", () => { item.decision = undefined; renderMatch(); }),
        !item.decision && button("Not this place", () => decide([item], null), { hidden: !record }),
        record && item.original.timeSource === "exif" && record.timeMs !== null && button("Set the clock from this", () => {
          settings.correctionS = getAnchorCorrection(item, record, settings);
          rematch();
        }, { title: "Use when this photograph was taken as the point was saved" }))));
}

function getGroups() {
  const groups = new Map();
  unsaved().forEach((item) => {
    const key = getItemGroup(item);
    groups.set(key, [...(groups.get(key) || []), item]);
  });
  groups.forEach((items) => items.sort((a, b) => (getPhotoTimeMs(a.original, state.cameras[a.camera]) ?? 0) - (getPhotoTimeMs(b.original, state.cameras[b.camera]) ?? 0)));
  return groups;
}

function renderMatch() {
  const items = unsaved();
  $("matchWork").hidden = !items.length;
  $("clearImport").hidden = !items.length;
  if (state.tab !== "match" || !items.length) return;
  renderCameras();
  const groups = getGroups();
  const records = currentRecords();
  const order = [...records].sort((a, b) => (a.timeMs ?? a.receivedMs) - (b.timeMs ?? b.receivedMs)).map((record) => record.id);
  if (!state.group || !(groups.has(state.group) || recordById(state.group))) state.group = order.find((id) => groups.has(id)) || groups.keys().next().value;
  const confirmed = items.filter((item) => item.decision?.recordId).length;
  const suggested = items.filter((item) => !item.decision && state.results.get(item.id)?.status === "suggested").length;
  $("matchSummary").replaceChildren(...[
    [suggested, "suggested"], [confirmed, "confirmed"], [(groups.get(AMBIGUOUS) || []).length, "need your choice"], [(groups.get(UNMATCHED) || []).length, "without a record"]
  ].map(([count, label]) => el("span", { class: "collector-chip" }, `${count} ${label}`)));

  const byTime = $("matchView").value === "time";
  const open = (id) => { state.group = id; $("matchView").value = "groups"; renderMatch(); };
  const groupButton = (id, title, detail) => el("button", { type: "button", class: "collector-item", "aria-pressed": String(!byTime && state.group === id), onclick: () => open(id) }, el("strong", {}, title), el("span", {}, detail));
  $("matchGroups").replaceChildren(
    groups.has(AMBIGUOUS) ? groupButton(AMBIGUOUS, "Needs your choice", plural(groups.get(AMBIGUOUS).length, "photograph")) : "",
    ...order.map((id) => groupButton(id, getRecordLabel(recordById(id)), `${formatTime(recordById(id).timeMs)}: ${plural((groups.get(id) || []).length, "photograph")}`)),
    groups.has(UNMATCHED) ? groupButton(UNMATCHED, "Without a record", plural(groups.get(UNMATCHED).length, "photograph")) : "");

  const record = byTime ? null : recordById(state.group);
  const shown = byTime ? [...groups.values()].flat().sort((a, b) => (getPhotoTimeMs(a.original, state.cameras[a.camera]) ?? 0) - (getPhotoTimeMs(b.original, state.cameras[b.camera]) ?? 0)) : groups.get(state.group) || [];
  state.matchMap ??= openMap("matchMap");
  drawMarkers(state.matchMap, records, record?.id, open, shown.filter((item) => Number.isFinite(item.original.lat)).map((item) => ({ lat: item.original.lat, lng: item.original.lng, label: item.original.fileName })));
  fitMap(state.matchMap, record ? [record] : records);

  const undecided = shown.filter((item) => !item.decision && getItemRecordId(item) === record?.id);
  const saved = record ? photosOf(record.id) : [];
  $("matchCompare").replaceChildren(
    record ? el("div", { class: "collector-compare" },
      el("h4", { class: "collector-id" }, record.shortId), record.placeName && el("p", { class: "collector-name" }, record.placeName), facts(measurementRows(record)), record.note && el("p", {}, record.note),
      saved.length > 0 && el("div", { class: "collector-thumbs" }, saved.map((photo) => savedThumb(photo, () => openPhoto(photo.id)))),
      undecided.length > 1 && el("div", { class: "admin-actions" }, button(`Confirm all ${undecided.length}`, () => undecided.forEach((item) => decide([item], record.id, state.results.get(item.id).best)))))
      : el("h4", {}, byTime ? "All photographs by time" : state.group === AMBIGUOUS ? "More than one record fits these" : "No record fits these"),
    ...(shown.length ? shown.map(renderCard) : [el("p", {}, "No photographs here.")]));
  updateSaveBar();
}

function getSaveQueue() {
  const keep = $("keepUnmatched").checked;
  return unsaved().filter((item) => item.decision?.recordId || (keep && getItemGroup(item) === UNMATCHED));
}

function updateSaveBar() {
  const count = getSaveQueue().length;
  const save = $("saveMatches");
  save.textContent = `Save ${plural(count, "photograph")}`;
  save.disabled = !count || state.saving || !state.account;
  if (!state.account) $("saveStatus").textContent = "Pair a Collector before saving photographs.";
}

async function saveMatches() {
  const queue = getSaveQueue();
  const failures = [];
  state.saving = true;
  updateSaveBar();
  let firstError = "";
  let duplicates = 0;
  for (const [index, item] of queue.entries()) {
    $("saveStatus").textContent = `Saving ${index + 1} of ${queue.length}...`;
    try {
      const copies = await makeStoredCopies(item);
      const original = { ...item.original };
      if (item.reference) original.recordReference = item.reference.slice(0, 64);
      const entry = buildPhotoEntry({ original, recordUuid: item.decision?.recordId || null, role: item.role, matching: item.decision?.matching, nowMs: Date.now() });
      if (item.entrySaved) await data.uploadPhotoImages(state.user.uid, item.id, copies);
      else if (await data.savePhoto(state.user.uid, item.id, entry, copies) === "duplicate") duplicates += 1;
      item.saved = true;
      state.photos = [...state.photos.filter((photo) => photo.id !== item.id), { ...entry, id: item.id }];
    } catch (error) {
      // The entry may be stored although a picture failed. Then only the pictures are sent again.
      item.entrySaved ||= Boolean(error?.code?.startsWith("storage/"));
      failures.push(item);
      firstError ||= error?.message || "";
      console.error("Photograph not saved:", error?.code || error?.name);
    }
  }
  state.account = await data.loadAccount(state.user.uid).catch(() => state.account);
  state.saving = false;
  state.items = unsaved();
  $("saveStatus").textContent = failures.length
    ? `${queue.length - failures.length} saved, ${failures.length} not saved. ${firstError} Press Save to try again.`
    : `${plural(queue.length, "photograph")} saved privately.${duplicates ? ` ${duplicates} had already been saved in another window; reload to see where.` : ""}`;
  $("importStatus").textContent = "";   // it still said that nothing has been uploaded
  setStatus($("saveStatus").textContent, failures.length ? "error" : "success");
  rematch();
  renderAll();
}

function clearImport() {
  state.items.forEach((item) => item.previewUrl && URL.revokeObjectURL(item.previewUrl));
  Object.assign(state, { items: [], results: new Map(), cameras: {}, group: null });
  $("importStatus").textContent = "";
  $("importProblems").hidden = true;
  $("photoFiles").value = "";
  $("photoFolder").value = "";
  renderMatch();
}

// ---- Page ---------------------------------------------------------------------------------------

function showTab(name) {
  state.tab = name;
  TABS.forEach((tab) => {
    $(`panel-${tab}`).hidden = tab !== name;
    $(`tab-${tab}`).setAttribute("aria-selected", String(tab === name));
    $(`tab-${tab}`).tabIndex = tab === name ? 0 : -1;
  });
  window.history.replaceState(null, "", name === "overview" ? window.location.pathname : `#${name}`);
  renderAll();
}

function renderAll() {
  decorateRecords();
  $("tab-unlinked").textContent = unlinkedPhotos().length ? `Unmatched photographs (${unlinkedPhotos().length})` : "Unmatched photographs";
  if (state.tab === "overview") renderOverview();
  if (state.tab === "records") renderRecords();
  if (state.tab === "match") renderMatch();
  if (state.tab === "unlinked") renderUnlinked();
}

// An account without access may ask for it once; the administrator decides in the dashboard.
async function showAccessRequest(user) {
  const form = $("collectorRequestForm");
  const stateLine = $("collectorRequestState");
  const request = await data.loadAccessRequest(user.uid).catch(() => null);
  if (state.user !== user) return;
  const messages = {
    waiting: "Your request is waiting for the administrator.",
    declined: "Your request was not approved. You can still nominate places without a Collector.",
    approved: "Your request was approved. Reload this page."
  };
  form.hidden = Boolean(request) || !user.email;
  stateLine.textContent = request ? messages[request.state] || "" : "";
  if (form.dataset.ready) return;
  form.dataset.ready = "1";
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const button = form.querySelector("button");
    button.disabled = true;
    try {
      await data.requestAccess(state.user, $("collectorRequestNote").value);
      form.hidden = true;
      stateLine.textContent = messages.waiting;
    } catch {
      stateLine.textContent = "The request could not be sent. Please try again later.";
      button.disabled = false;
    }
  });
}

async function loadWorkspace(user) {
  // The account is checked first, so a refused one never sees the workspace appear and vanish.
  $("collectorChecking").hidden = false;
  const [open, status] = await Promise.all([data.hasAccess(user.uid), data.loadAccessStatus(user.uid).catch(() => "none")]);
  if (state.user !== user) return;
  $("collectorChecking").hidden = true;
  $("collectorSignedIn").hidden = !open;
  $("collectorRestricted").hidden = open;
  $("collectorSuspended").hidden = !(open && status === "suspended");
  $("collectorRestrictedAccount").textContent = user.email || "another account";
  if (!open) {
    await showAccessRequest(user);
    return;
  }
  setStatus("Loading your records...");
  await attempt(async () => {
    const { uid } = user;
    const [records, devices, photos, nominations, account] = await Promise.all([
      data.loadRecords(uid), data.loadDevices(uid), data.loadPhotos(uid), data.loadNominations(uid), data.loadAccount(uid)
    ]);
    if (state.user !== user) return;
    Object.assign(state, { records, devices, photos, nominations, account });
    const [tab, recordId] = window.location.hash.slice(1).split("/");
    if (recordById(recordId)) state.recordId = recordId;
    setStatus("");
    showTab(TABS.includes(tab) ? tab : "overview");
  });
}

function start() {
  TABS.forEach((tab, index) => {
    $(`tab-${tab}`).addEventListener("click", () => showTab(tab));
    $(`tab-${tab}`).addEventListener("keydown", (event) => {
      const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
      if (!step) return;
      const next = TABS[(index + step + TABS.length) % TABS.length];
      showTab(next);
      $(`tab-${next}`).focus();
    });
  });
  $("recordFilters").addEventListener("input", renderRecords);
  $("recordFilters").addEventListener("submit", (event) => event.preventDefault());
  $("chooseFiles").addEventListener("click", () => $("photoFiles").click());
  $("chooseFolder").addEventListener("click", () => $("photoFolder").click());
  ["photoFiles", "photoFolder"].forEach((id) => $(id).addEventListener("change", (event) => importFiles(event.target.files)));
  $("clearImport").addEventListener("click", clearImport);
  $("matchView").addEventListener("change", renderMatch);
  $("keepUnmatched").addEventListener("change", updateSaveBar);
  $("saveMatches").addEventListener("click", saveMatches);
  const limits = $("matchLimits");
  ["beforeMinutes", "afterMinutes", "distanceMeters"].forEach((name) => { limits.elements[name].value = state.limits[name]; });
  limits.addEventListener("submit", (event) => event.preventDefault());
  limits.addEventListener("change", () => {
    if (!limits.reportValidity()) return;
    ["beforeMinutes", "afterMinutes", "distanceMeters"].forEach((name) => { state.limits[name] = Number(limits.elements[name].value); });
    rematch();
  });
  window.addEventListener("beforeunload", (event) => {
    if (state.saving || unsaved().some((item) => item.decision)) event.preventDefault();
  });
  data.watchUser((user) => {
    const changed = state.user?.uid !== user?.uid;
    if (changed && state.user) {
      // Another account: forget everything the last one saw.
      window.location.reload();
      return;
    }
    $("collectorSignedOut").hidden = Boolean(user);
    if (user && changed) {
      state.user = user;
      loadWorkspace(user);
    }
  });
}

start();
