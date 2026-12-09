// Suggests which Collector record a photograph may belong to. Pure: no Firebase, no DOM.
//
// Every result is a suggestion with its reasons. Nothing is linked until the owner
// confirms it, and a photograph without a clear best record is never forced into one.

import { getPhotoTimeMs } from "./collector-photos.js";
import { findReferencedRecords, formatDistance, formatDuration, getDistanceMeters } from "./collector-records.js";

const DEFAULT_MATCH_SETTINGS = Object.freeze({
  beforeMinutes: 10,        // photographs taken before the point was saved
  afterMinutes: 45,         // and after it
  distanceMeters: 150,
  ambiguityMargin: 0.15,    // how much better the best record must be than the next
  supersededCost: 0.2       // per newer point saved before the photograph: people usually photograph the latest one
});
const METHOD_LABELS = Object.freeze({
  "record-id": "Record ID in the photograph or file name",
  "record-id-sequence": "Follows a record ID photograph",
  "time-location": "Time and location",
  time: "Time only",
  location: "Location only",
  manual: "Chosen by you",
  none: "Not linked"
});
const SEQUENCE_GAP_MS = 45 * 60 * 1000;
const CLOCK_TOLERANCE_MS = 4 * 60 * 1000;

const describeTime = (seconds) => (Math.abs(seconds) < 30
  ? "Taken as this point was saved"
  : `Taken ${formatDuration(seconds)} ${seconds > 0 ? "after" : "before"} this point was saved`);

/** Compares one photograph with one record. cost: 0 is perfect, 1 is the edge of the limits; null is outside them. */
function comparePhotoWithRecord(photo, record, settings) {
  const limits = { ...DEFAULT_MATCH_SETTINGS, ...settings };
  const { original } = photo;
  const hasPlace = Number.isFinite(original.lat) && Number.isFinite(original.lng);
  const distanceM = hasPlace ? getDistanceMeters(original, record) : null;
  const timeDeltaS = photo.timeMs !== null && record.timeMs !== null ? (photo.timeMs - record.timeMs) / 1000 : null;
  const timeCost = timeDeltaS === null ? null
    : Math.abs(timeDeltaS) / 60 / Math.max(1, timeDeltaS >= 0 ? limits.afterMinutes : limits.beforeMinutes);
  const placeCost = distanceM === null ? null : distanceM / Math.max(1, limits.distanceMeters);
  const timeFits = timeCost !== null && timeCost <= 1;
  const placeFits = placeCost !== null && placeCost <= 1;

  const reasons = [];
  if (timeDeltaS !== null) reasons.push(describeTime(timeDeltaS));
  if (distanceM !== null) reasons.push(`${formatDistance(distanceM)} from this point`);
  let method = null;
  let cost = null;
  if (timeFits && placeFits) {
    method = "time-location";
    cost = (timeCost + placeCost) / 2;
  } else if (timeFits && placeCost === null) {
    method = "time";
    cost = timeCost;
    reasons.push("The photograph has no exact GPS position, so only the time was compared");
  } else if (placeFits && timeCost === null) {
    method = "location";
    cost = placeCost;
    reasons.push("The time could not be compared, so only the location was used");
  } else if (timeFits && placeCost !== null) {
    reasons.push("The time fits, but the photograph was taken too far away");
  } else if (placeFits) {
    reasons.push("The place fits, but the time does not. It may be another visit");
  }
  if (original.timeSource === "file-modified") {
    reasons.push("The camera recorded no time. The file date was used, which copying can change");
  }
  return { recordId: record.id, method, cost, timeDeltaS, distanceM, reasons };
}

const getStrength = (candidate, photo) => {
  if (candidate.method === "record-id") return "strong";
  if (photo.original.timeSource === "file-modified" || candidate.method === "location") return "weak";
  if (candidate.method === "record-id-sequence" || (candidate.method === "time-location" && candidate.cost <= 0.4)) return "strong";
  return "fair";
};

/**
 * photos: [{ id, original, camera, role, reference }]; reference is text read from a screen photograph or typed.
 * records: from toCollectorRecord. cameras: { [camera]: { offsetMinutes, correctionS } }.
 * Returns Map(photo id -> { status: "suggested" | "ambiguous" | "unmatched", best, candidates, strength, timeMs }).
 */
function suggestMatches(photos, records, settings = {}, cameras = {}) {
  const limits = { ...DEFAULT_MATCH_SETTINGS, ...settings };
  const timed = photos.map((photo) => ({ ...photo, timeMs: getPhotoTimeMs(photo.original, cameras[photo.camera]) }));
  const results = new Map();

  // A photographed record ID covers the photographs that follow it on the same camera. The camera's
  // own clock orders them, so this also works when that clock is wrong. It ends when, by that same
  // clock, the next point had been saved: its ID may not have been photographed.
  const sequence = new Map();
  const byCamera = Map.groupBy ? Map.groupBy(timed, (photo) => photo.camera) : timed.reduce((groups, photo) => (
    groups.set(photo.camera, [...(groups.get(photo.camera) || []), photo])), new Map());
  byCamera.forEach((list) => {
    let current = null;
    const passedNextPoint = (photo) => {
      const start = records.find((record) => record.id === current.recordId).timeMs;
      const moment = start + photo.timeMs - current.screenMs;
      return start !== null && records.some((record) => record.timeMs > start && record.timeMs <= moment);
    };
    list.filter((photo) => photo.timeMs !== null && photo.original.timeSource !== "file-modified")
      .sort((a, b) => a.timeMs - b.timeMs || a.original.fileName.localeCompare(b.original.fileName))
      .forEach((photo) => {
        const found = photo.role === "record-id" ? findReferencedRecords(photo.reference, records) : [];
        if (photo.role === "record-id") current = found.length === 1 ? { recordId: found[0].id, screenMs: photo.timeMs, timeMs: photo.timeMs } : null;
        else if (current && photo.timeMs - current.timeMs <= SEQUENCE_GAP_MS && !passedNextPoint(photo)) {
          sequence.set(photo.id, current.recordId);
          current = { ...current, timeMs: photo.timeMs };
        } else current = null;
      });
  });

  timed.forEach((photo) => {
    const compared = records.map((record) => {
      const candidate = comparePhotoWithRecord(photo, record, limits);
      if (!candidate.method || candidate.timeDeltaS === null || candidate.timeDeltaS <= 0) return candidate;
      const newer = records.filter((other) => other.timeMs > record.timeMs && other.timeMs <= photo.timeMs).length;
      return { ...candidate, cost: candidate.cost + newer * limits.supersededCost };
    });
    const byId = new Map(compared.map((candidate) => [candidate.recordId, candidate]));
    const candidates = compared.filter((candidate) => candidate.method).sort((a, b) => a.cost - b.cost);
    const referenced = findReferencedRecords(photo.reference || photo.original.recordReference || photo.original.fileName, records);
    const finish = (status, best, others = []) => results.set(photo.id, {
      status, best, candidates: [best, ...others].filter(Boolean), timeMs: photo.timeMs, strength: best ? getStrength(best, photo) : null
    });

    if (referenced.length === 1) {
      const base = byId.get(referenced[0].id);
      finish("suggested", { ...base, method: "record-id", cost: 0, reasons: ["The record ID was read from the photograph or its file name", ...base.reasons] });
      return;
    }
    if (referenced.length > 1) {
      finish("ambiguous", null, referenced.map((record) => ({ ...byId.get(record.id), method: "record-id", cost: 0 })));
      return;
    }
    const followed = sequence.get(photo.id);
    if (followed) {
      const base = byId.get(followed);
      const best = { ...base, method: "record-id-sequence", cost: 0, reasons: ["Follows the photograph of this record's ID on the same camera", ...base.reasons] };
      const others = candidates.filter((candidate) => candidate.recordId !== followed);
      const tooFar = base.distanceM !== null && base.distanceM > limits.distanceMeters;
      // Its own GPS disagrees: show both and let the person decide.
      if (tooFar) finish("ambiguous", null, [best, ...others]);
      else finish("suggested", best, others);
      return;
    }
    const [best, next] = candidates;
    if (!best) {
      // Near misses explain why nothing was suggested.
      const near = compared
        .filter((candidate) => (candidate.distanceM !== null && candidate.distanceM <= limits.distanceMeters)
          || (candidate.timeDeltaS !== null && candidate.timeDeltaS <= limits.afterMinutes * 60 && candidate.timeDeltaS >= -limits.beforeMinutes * 60))
        .sort((a, b) => (a.distanceM ?? 0) - (b.distanceM ?? 0)).slice(0, 3);
      results.set(photo.id, { status: "unmatched", best: null, candidates: [], near, timeMs: photo.timeMs, strength: null });
    } else if (next && next.cost - best.cost < limits.ambiguityMargin) {
      finish("ambiguous", null, candidates);
    } else {
      finish("suggested", best, candidates.slice(1));
    }
  });
  return results;
}

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
};

/** Seconds a camera was fast, if this photograph was taken when this record was saved. */
function getAnchorCorrection(photo, record, settings = {}) {
  if (photo.original.timeSource !== "exif" || record.timeMs === null) return null;
  const time = getPhotoTimeMs(photo.original, { ...settings, correctionS: 0 });
  return time === null ? null : Math.round((time - record.timeMs) / 1000);
}

/**
 * A clock correction to offer for one camera. Never applied without the person's yes.
 * 1. From its record ID photographs, normally taken within a minute of saving the point.
 * 2. Otherwise from the rhythm of the day: one shift that lines up the start of most photo groups
 *    with saved points, offered only when no other shift comes close.
 */
function proposeClockCorrection(photos, records, settings = {}) {
  const usable = photos.filter((photo) => photo.original.timeSource === "exif" && photo.original.capturedLocal);
  const anchors = usable.filter((photo) => photo.role === "record-id").flatMap((photo) => {
    const found = findReferencedRecords(photo.reference, records);
    const correction = found.length === 1 ? getAnchorCorrection(photo, found[0], settings) : null;
    return correction === null ? [] : [correction];
  });
  if (anchors.length) {
    const value = median(anchors);
    const agreeing = anchors.filter((anchor) => Math.abs(anchor - value) * 1000 <= CLOCK_TOLERANCE_MS).length;
    if (agreeing * 2 > anchors.length) {
      return { correctionS: Math.round(value), basis: "record-id", support: agreeing, total: anchors.length };
    }
  }
  const times = usable.filter((photo) => photo.role !== "record-id")
    .map((photo) => getPhotoTimeMs(photo.original, { ...settings, correctionS: 0 })).sort((a, b) => a - b);
  const starts = times.filter((time, index) => index === 0 || time - times[index - 1] > 5 * 60 * 1000);
  const points = records.map((record) => record.timeMs).filter((time) => time !== null);
  if (starts.length < 4 || points.length < 4) return null;
  const score = (shift) => points.filter((point) => starts.some((start) => {
    const delta = start - shift - point;
    return delta >= -60 * 1000 && delta <= CLOCK_TOLERANCE_MS;
  })).length;
  const shifts = starts.flatMap((start) => points.map((point) => start - point - 60 * 1000))
    .map((shift) => ({ shift, score: score(shift) })).sort((a, b) => b.score - a.score);
  const best = shifts[0];
  const rival = shifts.find((entry) => Math.abs(entry.shift - best.shift) > 2 * CLOCK_TOLERANCE_MS);
  const close = shifts.filter((entry) => entry.score === best.score && Math.abs(entry.shift - best.shift) <= 2 * CLOCK_TOLERANCE_MS);
  if (best.score < 4 || best.score < 0.6 * starts.length || (rival && rival.score > 0.6 * best.score)) return null;
  return {
    correctionS: Math.round(median(close.map((entry) => entry.shift)) / 1000), basis: "pattern", support: best.score, total: starts.length
  };
}

/** What is stored with a confirmed link: how it was found, not a claim that it is proven. */
function toStoredMatching(candidate, correctionS = 0) {
  const matching = { method: candidate?.method || "manual" };
  if (Number.isFinite(candidate?.timeDeltaS)) matching.timeDeltaS = Math.round(candidate.timeDeltaS);
  if (Number.isFinite(candidate?.distanceM)) matching.distanceM = Math.round(candidate.distanceM);
  if (correctionS) matching.clockCorrectionS = Math.round(correctionS);
  if (candidate?.reasons?.length) matching.reasons = candidate.reasons.slice(0, 8).map((reason) => reason.slice(0, 200));
  return matching;
}

export {
  DEFAULT_MATCH_SETTINGS,
  METHOD_LABELS,
  comparePhotoWithRecord,
  getAnchorCorrection,
  proposeClockCorrection,
  suggestMatches,
  toStoredMatching
};
