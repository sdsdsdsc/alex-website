// Pure helpers for photograph metadata: what a camera wrote, kept as it was, and the
// private entry stored for a photograph. No Firebase, no DOM.

const TIME_SOURCES = Object.freeze(["exif", "gps", "file-modified", "none"]);
const RAW_EXTENSIONS = Object.freeze([
  "arw", "cr2", "cr3", "dng", "nef", "nrw", "orf", "pef", "raf", "raw", "rw2", "srw"
]);
const IMAGE_EXTENSIONS = Object.freeze(["jpg", "jpeg", "heic", "heif", "png", "webp", "tif", "tiff", ...RAW_EXTENSIONS]);

const clean = (value, limit) => String(value ?? "").replace(/\0/g, "").trim().slice(0, limit);
const pad = (value) => String(value).padStart(2, "0");

function getFileExtension(name) {
  return /\.([a-z0-9]+)$/i.exec(String(name || ""))?.[1].toLowerCase() || "";
}

const isRawFileName = (name) => RAW_EXTENSIONS.includes(getFileExtension(name));
const isSupportedPhotoName = (name) => IMAGE_EXTENSIONS.includes(getFileExtension(name));

/** iOS app test photographs made in the Simulator are not fieldwork and never enter a collection. */
const isSimulatorPhotoName = (name) => /(?:^|[-_])SIM-[0-9a-f]{8}-/i.test(String(name || ""));

/** "2026:12:04 09:15:30" from the camera as "2026-12-04T09:15:30". Empty or impossible dates give "". */
function parseExifDate(value) {
  const match = /^(\d{4})[:-](\d{2})[:-](\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(clean(value, 40));
  if (!match) return "";
  const text = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}`;
  const time = Date.parse(`${text}Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 19) === text && Number(match[1]) >= 1990 ? text : "";
}

/** "+08:00" as 480. Returns null when the camera recorded no offset. */
function parseExifOffset(value) {
  const match = /^([+-])(\d{2}):?(\d{2})$/.exec(clean(value, 10));
  if (!match) return null;
  const minutes = Number(match[2]) * 60 + Number(match[3]);
  return minutes <= 900 ? (match[1] === "-" ? -minutes : minutes) : null;
}

// A phone that may not use its exact location writes a position that can be kilometres off, and says so.
// Further off than this, it cannot tell neighbouring places apart and counts as no position.
const ROUGH_POSITION_METERS = 150;

const toNumber = (value) => (typeof value === "number" && Number.isFinite(value) ? value : null);

function parseGpsTime(tags) {
  const date = /^(\d{4})[:-](\d{2})[:-](\d{2})/.exec(clean(tags.GPSDateStamp, 20));
  const raw = tags.GPSTimeStamp;
  const parts = typeof raw === "string" ? raw.split(":").map(Number) : Array.from(raw || [], Number);
  if (!date || parts.length !== 3 || !parts.every(Number.isFinite)) return "";
  return parseExifDate(`${date[1]}:${date[2]}:${date[3]} ${parts.map((part) => pad(Math.floor(part))).join(":")}`);
}

/**
 * What the file says about itself. tags: raw EXIF/GPS values (dates as text).
 * Time order: camera time with its own UTC offset, GPS satellite time, camera time without an
 * offset, and only then the file date, which is marked because copying often changes it.
 */
function buildOriginalMetadata(file, tags = {}, extra = {}) {
  const original = { fileName: clean(file.name, 255), fileSize: file.size };
  if (file.type) original.contentType = clean(file.type, 80);

  const local = parseExifDate(tags.DateTimeOriginal) || parseExifDate(tags.CreateDate) || parseExifDate(tags.DateTimeDigitized);
  const offset = parseExifOffset(tags.OffsetTimeOriginal) ?? parseExifOffset(tags.OffsetTimeDigitized)
    ?? parseExifOffset(tags.OffsetTime);
  const gpsTime = parseGpsTime(tags);
  if (local && (offset !== null || !gpsTime)) {
    Object.assign(original, { capturedLocal: local, timeSource: "exif" });
    if (offset !== null) original.offsetMinutes = offset;
  } else if (gpsTime) {
    Object.assign(original, { capturedLocal: gpsTime, offsetMinutes: 0, timeSource: "gps" });
  } else if (Number.isFinite(file.lastModified) && file.lastModified > 0) {
    Object.assign(original, {
      capturedLocal: new Date(file.lastModified).toISOString().slice(0, 19), offsetMinutes: 0, timeSource: "file-modified"
    });
  } else {
    original.timeSource = "none";
  }

  const lat = toNumber(tags.latitude);
  const lng = toNumber(tags.longitude);
  const rough = toNumber(tags.GPSHPositioningError) > ROUGH_POSITION_METERS;
  // Cameras without a fix often write 0, 0.
  if (!rough && lat !== null && lng !== null && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && (lat !== 0 || lng !== 0)) {
    Object.assign(original, { lat, lng });
    const altitude = toNumber(tags.GPSAltitude);
    const below = Number(tags.GPSAltitudeRef?.[0] ?? tags.GPSAltitudeRef) === 1;
    if (altitude !== null && Math.abs(altitude) <= 20000) {
      original.altitude = Math.max(-2000, below ? -Math.abs(altitude) : altitude);
    }
  }
  if (clean(tags.Make, 100)) original.cameraMake = clean(tags.Make, 100);
  if (clean(tags.Model, 100)) original.cameraModel = clean(tags.Model, 100);
  if (clean(extra.recordReference, 64)) original.recordReference = clean(extra.recordReference, 64);
  return original;
}

/** Our iOS app writes HC02-<id>.json beside its photograph. Returns tags in the same form, or null. */
function readIosSidecar(json) {
  if (json?.source !== "device" || /^SIM-/i.test(json.recordID || "")) return null;
  const time = Date.parse(json.captureTimestamp);
  if (!Number.isFinite(time)) return null;
  const tags = { DateTimeOriginal: new Date(time).toISOString().slice(0, 19), OffsetTimeOriginal: "+00:00", Model: "Heritage Collector iOS app" };
  if (typeof json.latitude === "number" && typeof json.longitude === "number") {
    Object.assign(tags, { latitude: json.latitude, longitude: json.longitude });
  }
  return { photoFilename: String(json.photoFilename || ""), tags };
}

const getCameraName = (original) => {
  const make = original.cameraMake || "";
  const model = original.cameraModel || "";
  if (!make && !model) return "Unknown camera";
  return model.toLowerCase().startsWith(make.toLowerCase().split(" ")[0]) ? model : `${make} ${model}`.trim();
};

/**
 * The moment a photograph was taken, in UTC milliseconds, after the person's corrections.
 * settings: { offsetMinutes: zone for cameras that recorded none, correctionS: seconds the camera was fast }.
 * Corrections live beside the photograph; its original metadata is never rewritten.
 */
function getPhotoTimeMs(original, settings = {}) {
  if (!original.capturedLocal) return null;
  const local = Date.parse(`${original.capturedLocal}Z`);
  if (!Number.isFinite(local)) return null;
  const offset = original.offsetMinutes ?? settings.offsetMinutes ?? 0;
  const correction = original.timeSource === "exif" ? settings.correctionS || 0 : 0;
  return local - offset * 60000 - correction * 1000;
}

/** The private entry saved for one photograph, without timestamps. */
function buildPhotoEntry({ original, recordUuid = null, role = "photo", matching = null, note = "", nowMs }) {
  const entry = {
    state: "saved",
    original,
    recordUuid,
    role,
    matching: matching || { method: recordUuid ? "manual" : "none" },
    history: [{ at: Math.floor(nowMs / 1000), action: "added", recordUuid, method: (matching?.method) || (recordUuid ? "manual" : "none") }]
  };
  if (note) entry.note = note;
  return entry;
}

/** The change that moves a saved photograph to another record, or to none. Earlier history stays. */
function buildPhotoMove(photo, recordUuid, nowMs, matching = null) {
  const method = matching?.method || (recordUuid ? "manual" : "none");
  const action = !recordUuid ? "unassigned" : photo.recordUuid ? "moved" : "assigned";
  return {
    recordUuid,
    matching: matching || { method },
    history: [...photo.history, { at: Math.floor(nowMs / 1000), action, recordUuid, method }]
  };
}

export {
  IMAGE_EXTENSIONS,
  RAW_EXTENSIONS,
  TIME_SOURCES,
  buildOriginalMetadata,
  buildPhotoEntry,
  buildPhotoMove,
  getCameraName,
  getFileExtension,
  getPhotoTimeMs,
  isRawFileName,
  isSimulatorPhotoName,
  isSupportedPhotoName,
  parseExifDate,
  parseExifOffset,
  readIosSidecar
};
