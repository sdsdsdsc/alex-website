// Pure helpers for private Heritage Collector records. No Firebase, no DOM.
// A record is one GPS point saved on the device; its measurement never changes.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";   // Crockford base32: no I, L, O or U
const DEFAULT_SESSION_GAP_MS = 3 * 60 * 60 * 1000;
const MAX_NOMINATION_ATTEMPTS = 5;

/** The ID shown on the Collector's screen: HC-XXXX-XXXX, from the first 40 bits of the record UUID. */
function getShortRecordId(recordUuid) {
  const hex = String(recordUuid || "").replace(/-/g, "").slice(0, 10);
  if (!/^[0-9a-f]{10}$/i.test(hex)) return "";
  let bits = BigInt(`0x${hex}`);
  let text = "";
  for (let i = 0; i < 8; i += 1) {
    text = ALPHABET[Number(bits & 31n)] + text;
    bits >>= 5n;
  }
  return `HC-${text.slice(0, 4)}-${text.slice(4)}`;
}

/** Reads an ID typed by a person, inside a file name or from the screen's QR code. Returns HC-XXXX-XXXX or "". */
function parseShortRecordId(text) {
  const match = /(?:^|[^0-9A-Z])HC[-_ ]?([0-9A-Z]{4})[-_ ]?([0-9A-Z]{4})(?![0-9A-Z])/i.exec(String(text || ""));
  if (!match) return "";
  const code = (match[1] + match[2]).toUpperCase().replace(/[IL]/g, "1").replace(/O/g, "0");
  return [...code].every((letter) => ALPHABET.includes(letter)) ? `HC-${code.slice(0, 4)}-${code.slice(4)}` : "";
}

/** Finds the records an ID may mean: a short ID or a full record UUID anywhere in the text. */
function findReferencedRecords(text, records) {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/i.exec(String(text || ""));
  if (uuid) {
    const found = records.filter((record) => record.id === uuid[0].toLowerCase());
    if (found.length) return found;
  }
  const shortId = parseShortRecordId(text);
  return shortId ? records.filter((record) => record.shortId === shortId) : [];
}

function getRecordTimeMs(data) {
  if (!data?.gpsDate || !Number.isInteger(data.gpsUtcMs)) return null;
  const day = Date.parse(`${data.gpsDate}T00:00:00Z`);
  return Number.isFinite(day) ? day + data.gpsUtcMs : null;
}

/** Turns a stored deviceRecords document into what the pages show. Missing values stay null, never 0. */
function toCollectorRecord(id, data = {}) {
  const optional = (value, scale = 1) => (Number.isInteger(value) ? value / scale : null);
  return {
    id,
    shortId: getShortRecordId(id),
    lat: data.latE7 / 1e7,
    lng: data.lonE7 / 1e7,
    altitudeM: optional(data.altitudeCm, 100),
    satellites: optional(data.satellites),
    hdop: optional(data.hdopCenti, 100),
    timeMs: getRecordTimeMs(data),
    receivedMs: Number.isInteger(data.committedAt) ? data.committedAt * 1000 : null,
    inboxStatus: data.inboxStatus || "new",
    note: data.ownerNote || "",
    placeName: data.ownerPlaceName || ""
  };
}

/** What its owner calls a record: the private place name, if there is one, always with the ID. */
const getRecordLabel = (record) => (record.placeName ? `${record.placeName} (${record.shortId})` : record.shortId);

const getSortTime = (record) => record.timeMs ?? record.receivedMs ?? 0;

/** Fieldwork sessions, newest first: a new one starts after a gap of more than gapMs. */
function groupRecordsIntoSessions(records, gapMs = DEFAULT_SESSION_GAP_MS) {
  const sessions = [];
  [...records].sort((a, b) => getSortTime(a) - getSortTime(b)).forEach((record) => {
    const current = sessions.at(-1);
    const time = getSortTime(record);
    if (current && time - current.endMs <= gapMs) {
      current.records.push(record);
      current.endMs = time;
    } else {
      sessions.push({ id: `session-${record.id}`, startMs: time, endMs: time, records: [record] });
    }
  });
  return sessions.reverse();
}

function getDistanceMeters(a, b) {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2
    + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function formatDistance(meters) {
  if (!Number.isFinite(meters)) return "";
  return meters < 1000 ? `${Math.round(meters)} m` : `${(meters / 1000).toFixed(meters < 10000 ? 1 : 0)} km`;
}

function formatDuration(seconds) {
  const total = Math.round(Math.abs(seconds));
  if (total < 60) return `${total} s`;
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.round((total % 3600) / 60);
  if (days) return `${days} d ${hours} h`;
  return hours ? `${hours} h ${minutes} min` : `${minutes} min`;
}

/**
 * The nomination document for a record. firestore.rules computes the same ID, so one
 * record cannot be nominated twice. The hash reveals neither the record nor the device.
 */
async function getCollectorNominationId(recordUuid, attempt = 1) {
  const bytes = new TextEncoder().encode(`HC-NOMINATION:${recordUuid}:${attempt}`);
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The latest nomination made from a record, and whether another attempt is allowed. */
function getRecordNomination(recordUuid, nominations) {
  const own = nominations
    .filter((nomination) => nomination.sourceDeviceRecordId === recordUuid)
    .sort((a, b) => b.sourceAttempt - a.sourceAttempt);
  const latest = own[0] || null;
  const attempts = latest?.sourceAttempt || 0;
  const rejected = latest?.nominationStatus === "rejected";
  return {
    latest,
    nextAttempt: !latest || (rejected && attempts < MAX_NOMINATION_ATTEMPTS) ? attempts + 1 : null
  };
}

function filterCollectorRecords(records, filters = {}) {
  const text = String(filters.text || "").trim().toLowerCase();
  const typedId = parseShortRecordId(text);
  return records.filter((record) => {
    if (filters.view === "archived" ? record.inboxStatus !== "archived" : record.inboxStatus === "archived") return false;
    if (filters.photos === "with" && !record.photoCount) return false;
    if (filters.photos === "without" && record.photoCount) return false;
    if (filters.nomination === "none" && record.nominationLabel) return false;
    if (filters.nomination === "nominated" && !record.nominationLabel) return false;
    const day = getSortTime(record);
    if (filters.fromMs && day < filters.fromMs) return false;
    if (filters.toMs && day >= filters.toMs) return false;
    if (!text) return true;
    if (typedId) return record.shortId === typedId;
    return [record.shortId, record.id, record.placeName, record.note, record.nominationLabel, record.nominationTitle]
      .some((value) => String(value || "").toLowerCase().includes(text));
  });
}

export {
  MAX_NOMINATION_ATTEMPTS,
  filterCollectorRecords,
  findReferencedRecords,
  formatDistance,
  formatDuration,
  getCollectorNominationId,
  getDistanceMeters,
  getRecordLabel,
  getRecordNomination,
  getShortRecordId,
  groupRecordsIntoSessions,
  parseShortRecordId,
  toCollectorRecord
};
