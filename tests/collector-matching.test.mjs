// Matching measured against known associations. Every place and time is invented.

import assert from "node:assert/strict";
import test from "node:test";

import { METHOD_LABELS, getAnchorCorrection, proposeClockCorrection, suggestMatches, toStoredMatching } from "../heritage-engine/collector-matching.js";
import { buildOriginalMetadata, buildPhotoEntry, buildPhotoMove, getCameraName, getPhotoTimeMs, isSimulatorPhotoName, parseExifDate, parseExifOffset, readIosSidecar } from "../heritage-engine/collector-photos.js";
import { filterCollectorRecords, findReferencedRecords, getCollectorNominationId, getDistanceMeters, getRecordNomination, getShortRecordId, groupRecordsIntoSessions, parseShortRecordId, toCollectorRecord } from "../heritage-engine/collector-records.js";

const START = Date.parse("2026-12-04T01:00:00Z");
const ZONE = 480;   // the invented camera is set to UTC+8

// Small repeatable random numbers, so a failure can be run again.
function random(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function uuid(next) {
  const hex = Array.from({ length: 32 }, () => Math.floor(next() * 16).toString(16)).join("").split("");
  hex[12] = "4";
  hex[16] = "8";
  const h = hex.join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

function record(next, timeMs, lat, lng) {
  const date = new Date(timeMs).toISOString();
  return toCollectorRecord(uuid(next), {
    latE7: Math.round(lat * 1e7), lonE7: Math.round(lng * 1e7), altitudeCm: 12000, satellites: 9, hdopCenti: 90,
    gpsDate: date.slice(0, 10), gpsUtcMs: timeMs % 86400000, committedAt: Math.floor(timeMs / 1000) + 3600, inboxStatus: "new"
  });
}

let serial = 0;
function photo(timeMs, options = {}) {
  serial += 1;
  const { zone = ZONE, offset = false, fastS = 0, place = null, model = "Test DSLR", name, role = "photo", reference, time = true } = options;
  const local = new Date(timeMs + zone * 60000 + fastS * 1000).toISOString().slice(0, 19);
  const tags = { Make: "Test", Model: model };
  if (time) tags.DateTimeOriginal = local.replace("T", " ").replaceAll("-", ":");
  if (time && offset) tags.OffsetTimeOriginal = `${zone < 0 ? "-" : "+"}${String(Math.floor(Math.abs(zone) / 60)).padStart(2, "0")}:00`;
  if (place) Object.assign(tags, { latitude: place.lat, longitude: place.lng, GPSHPositioningError: place.accuracy });
  const original = buildOriginalMetadata({ name: name || `IMG_${serial}.JPG`, size: 1000 + serial, type: "image/jpeg", lastModified: options.lastModified ?? 0 }, tags);
  return { id: `p${serial}`, original, camera: getCameraName(original), role, reference };
}

const shift = (place, north, east) => ({ lat: place.lat + north / 111195, lng: place.lng + east / (111195 * Math.cos(place.lat * Math.PI / 180)) });

/** Ten points and several photographs of each, with the true answer. */
function fieldDay(seed, { gapMinutes = [8, 25], spacingM = 400, gps = false, noiseM = 12, photosEach = [3, 6], afterS = [20, 300], minS = 0, overlap = false, ...options } = {}) {
  const next = random(seed);
  const between = ([low, high]) => low + next() * (high - low);
  const records = [];
  const photos = [];
  const truth = new Map();
  let time = START;
  let place = { lat: 10.1, lng: 120.1 };
  for (let i = 0; i < 10; i += 1) {
    const point = record(next, Math.round(time), place.lat, place.lng);
    records.push(point);
    const count = Math.round(between(photosEach));
    const gap = between(gapMinutes) * 60000;
    for (let n = 0; n < count; n += 1) {
      const taken = photo(time + Math.max(minS * 1000, Math.min(between(afterS) * 1000, overlap ? Infinity : gap * 0.8 * next())), {
        ...options, place: gps ? shift(place, (next() - 0.5) * 2 * noiseM, (next() - 0.5) * 2 * noiseM) : null
      });
      photos.push(taken);
      truth.set(taken.id, point.id);
    }
    time += gap;
    place = shift(place, spacingM * (0.5 + next()), spacingM * (next() - 0.5));
  }
  return { records, photos, truth };
}

function measure(days, settings = {}, cameras = () => ({})) {
  const totals = { photos: 0, right: 0, wrong: 0, ambiguous: 0, unmatched: 0 };
  days.forEach((day) => {
    const results = suggestMatches(day.photos, day.records, settings, cameras(day));
    day.photos.forEach(({ id }) => {
      const result = results.get(id);
      totals.photos += 1;
      if (result.status !== "suggested") totals[result.status] += 1;
      else if (result.best.recordId === day.truth.get(id)) totals.right += 1;
      else totals.wrong += 1;
    });
  });
  return totals;
}

const many = (options, count = 30) => Array.from({ length: count }, (_, i) => fieldDay(1000 + i, options));
const zoned = () => ({ "Test DSLR": { offsetMinutes: ZONE } });
const report = {};
const percent = (part, whole) => Math.round((1000 * part) / whole) / 10;
function accuracy(name, totals) {
  report[name] = totals;
  return { right: percent(totals.right, totals.photos), wrong: percent(totals.wrong, totals.photos) };
}

test("record IDs match the device: 40 bits, easy letters, forgiving to read back", () => {
  const id = "0123456789ab4def8123456789abcdef".replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
  assert.equal(getShortRecordId(id), "HC-04HM-ASW9");
  assert.equal(getShortRecordId("ffffffff-ff00-4000-8000-000000000000"), "HC-ZZZZ-ZZZZ");
  assert.equal(parseShortRecordId("hc 04hm asw9"), "HC-04HM-ASW9");
  assert.equal(parseShortRecordId("HC-O4HM-ASW9.jpg"), "HC-04HM-ASW9");
  assert.equal(parseShortRecordId("DSC_HC-04HM-ASW9_2.NEF"), "HC-04HM-ASW9");
  assert.equal(parseShortRecordId("HC-04HM-ASW"), "");
  assert.equal(parseShortRecordId("WATCH-04HM-ASW9"), "");
  assert.equal(findReferencedRecords("HC-04HM-ASW9", [{ id, shortId: "HC-04HM-ASW9" }]).length, 1);
});

test("stored measurements become readable values and missing ones stay missing", () => {
  const full = toCollectorRecord("x", { latE7: 101234567, lonE7: -1201234567, altitudeCm: -150, satellites: 0, hdopCenti: 95, gpsDate: "2026-12-04", gpsUtcMs: 3600000, committedAt: 1796400000 });
  assert.deepEqual([full.lat, full.lng, full.altitudeM, full.satellites, full.hdop], [10.1234567, -120.1234567, -1.5, 0, 0.95]);
  assert.equal(full.timeMs, Date.parse("2026-12-04T01:00:00Z"));
  const bare = toCollectorRecord("x", { latE7: 1, lonE7: 2, gpsUtcMs: 3600000, committedAt: 5 });
  assert.deepEqual([bare.altitudeM, bare.satellites, bare.hdop, bare.timeMs], [null, null, null, null]);
});

test("sessions split at long gaps, and search finds IDs, notes and nominations", () => {
  const next = random(7);
  const records = [0, 20, 60, 60 * 9, 60 * 9 + 5].map((minutes) => record(next, START + minutes * 60000, 10, 120));
  const sessions = groupRecordsIntoSessions(records);
  assert.deepEqual(sessions.map((session) => session.records.length), [2, 3]);
  records[1].note = "Old bridge, east side";
  records[2].nominationLabel = "Under review";
  records[3].inboxStatus = "archived";
  records[0].photoCount = 2;
  assert.deepEqual(filterCollectorRecords(records, { text: "bridge" }), [records[1]]);
  assert.deepEqual(filterCollectorRecords(records, { text: records[2].shortId.toLowerCase() }), [records[2]]);
  assert.deepEqual(filterCollectorRecords(records, { nomination: "nominated" }), [records[2]]);
  assert.deepEqual(filterCollectorRecords(records, { photos: "with" }), [records[0]]);
  assert.deepEqual(filterCollectorRecords(records, { view: "archived" }), [records[3]]);
});

test("nomination IDs are stable and a new attempt needs a rejection", async () => {
  const id = "01234567-89ab-4def-8123-456789abcdef";
  const first = await getCollectorNominationId(id, 1);
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.equal(first, await getCollectorNominationId(id));
  assert.notEqual(first, await getCollectorNominationId(id, 2));
  assert.equal(getRecordNomination(id, []).nextAttempt, 1);
  assert.equal(getRecordNomination(id, [{ sourceDeviceRecordId: id, sourceAttempt: 1, nominationStatus: "submitted" }]).nextAttempt, null);
  assert.equal(getRecordNomination(id, [{ sourceDeviceRecordId: id, sourceAttempt: 1, nominationStatus: "rejected" }]).nextAttempt, 2);
  assert.equal(getRecordNomination(id, [{ sourceDeviceRecordId: id, sourceAttempt: 5, nominationStatus: "rejected" }]).nextAttempt, null);
});

test("photo metadata is read in order of trust and never invented", () => {
  const file = { name: "A.JPG", size: 10, type: "image/jpeg", lastModified: Date.parse("2026-12-05T00:00:00Z") };
  const zone = buildOriginalMetadata(file, { DateTimeOriginal: "2026:12:04 09:00:00", OffsetTimeOriginal: "+08:00", GPSDateStamp: "2026:12:04", GPSTimeStamp: [0, 59, 58] });
  assert.deepEqual([zone.capturedLocal, zone.offsetMinutes, zone.timeSource], ["2026-12-04T09:00:00", 480, "exif"]);
  assert.equal(getPhotoTimeMs(zone), START);
  const satellite = buildOriginalMetadata(file, { DateTimeOriginal: "2026:12:04 13:00:00", GPSDateStamp: "2026:12:04", GPSTimeStamp: [1, 0, 0] });
  assert.equal(satellite.timeSource, "gps");
  assert.equal(getPhotoTimeMs(satellite, { correctionS: 999, offsetMinutes: 60 }), START, "satellite time needs no correction");
  const bare = buildOriginalMetadata(file, { DateTimeOriginal: "2026:12:04 09:00:00" });
  assert.equal("offsetMinutes" in bare, false);
  assert.equal(getPhotoTimeMs(bare, { offsetMinutes: 480, correctionS: 60 }), START - 60000);
  assert.equal(buildOriginalMetadata(file, {}).timeSource, "file-modified");
  assert.equal(buildOriginalMetadata({ ...file, lastModified: 0 }, {}).timeSource, "none");
  assert.equal(buildOriginalMetadata(file, { DateTimeOriginal: "0000:00:00 00:00:00" }).timeSource, "file-modified");
  assert.equal("lat" in buildOriginalMetadata(file, { latitude: 0, longitude: 0 }), false);
  assert.equal("lat" in buildOriginalMetadata(file, { latitude: 10, longitude: 20, GPSHPositioningError: 3600 }), false);
  assert.equal(buildOriginalMetadata(file, { latitude: 10, longitude: 20, GPSHPositioningError: 12 }).lat, 10);
  assert.equal(buildOriginalMetadata(file, { latitude: 10, longitude: 20, GPSAltitude: 5, GPSAltitudeRef: new Uint8Array([1]) }).altitude, -5);
  assert.equal(parseExifDate("2026:02:30 10:00:00"), "");
  assert.equal(parseExifOffset("-03:30"), -210);
  assert.equal(parseExifOffset("   :  "), null);
});

test("iOS app photographs work with their sidecar, and Simulator photographs are refused", () => {
  const json = { source: "device", recordID: "X", photoFilename: "HC02-X.jpg", captureTimestamp: "2026-12-04T01:00:00Z", latitude: 10, longitude: 120 };
  const { tags, photoFilename } = readIosSidecar(json);
  const original = buildOriginalMetadata({ name: photoFilename, size: 5 }, tags);
  assert.deepEqual([getPhotoTimeMs(original), original.lat], [START, 10]);
  assert.equal(readIosSidecar({ ...json, source: "simulator", recordID: "SIM-X" }), null);
  assert.ok(isSimulatorPhotoName("HC02-SIM-0A1B2C3D-0000-4000-8000-000000000000.jpg"));
  assert.ok(!isSimulatorPhotoName("HC02-0A1B2C3D-0000-4000-8000-000000000000.jpg"));
});

test("cameras with GPS: ten records, several photographs each", () => {
  const result = accuracy("GPS camera or iPhone, 400 m apart", measure(many({ gps: true, offset: true })));
  assert.ok(result.right >= 99 && result.wrong === 0, JSON.stringify(report));
});

test("cameras without GPS, correct clock and zone", () => {
  const result = accuracy("No GPS, right clock, points 8 to 25 min apart", measure(many({}), {}, zoned));
  assert.ok(result.right >= 85 && result.wrong <= 1, JSON.stringify(report));
});

test("points saved minutes apart without GPS are left for the person, not guessed", () => {
  const result = accuracy("No GPS, points only 2 to 6 min apart", measure(many({ gapMinutes: [2, 6] }), {}, zoned));
  assert.ok(report["No GPS, points only 2 to 6 min apart"].ambiguous > 0);
  assert.ok(result.wrong <= 3, JSON.stringify(report));
  // Known limit: a photograph of the last place taken after the next point was saved looks like the next place.
  const late = accuracy("The same, but some photographs taken after saving the next point", measure(many({ gapMinutes: [2, 6], overlap: true }), {}, zoned));
  assert.ok(late.wrong > 0 && late.wrong <= 40, JSON.stringify(report));
});

test("nearby places: GPS noise close to the spacing lowers certainty", () => {
  accuracy("GPS, places 40 m apart, 12 m noise", measure(many({ gps: true, offset: true, spacingM: 40 })));
  const result = accuracy("GPS, places 40 m apart, 12 m noise, points 3 to 6 min apart", measure(many({ gps: true, offset: true, spacingM: 40, gapMinutes: [3, 6] })));
  assert.ok(result.wrong <= 10, JSON.stringify(report));
});

test("a wrong time zone or clock gives no confident nonsense, and a correction fixes it", () => {
  const days = many({ fastS: 7 * 3600 + 130 });
  const before = accuracy("No GPS, clock 7 h fast, not corrected", measure(days, {}, zoned));
  assert.equal(before.right, 0);
  let proposed = 0;
  let wrongProposal = 0;
  const after = accuracy("The same after accepting the offered correction", measure(days, {}, (day) => {
    const offer = proposeClockCorrection(day.photos, day.records, { offsetMinutes: ZONE });
    if (offer && Math.abs(offer.correctionS - (7 * 3600 + 130)) < 300) proposed += 1;
    else if (offer) wrongProposal += 1;
    return { "Test DSLR": { offsetMinutes: ZONE, correctionS: offer?.correctionS || 0 } };
  }));
  report["Clock correction offered from the day's rhythm"] = { days: days.length, right: proposed, wrong: wrongProposal, notOffered: days.length - proposed - wrongProposal };
  assert.ok(proposed >= days.length * 0.7 && wrongProposal === 0, JSON.stringify(report));
  assert.ok(after.right > 50, JSON.stringify(report));
});

test("one photograph chosen by the person corrects the whole camera", () => {
  const day = fieldDay(5, { fastS: -5400 });
  const anchor = photo(day.records[3].timeMs, { fastS: -5400 });
  const correctionS = getAnchorCorrection(anchor, day.records[3], { offsetMinutes: ZONE });
  assert.ok(Math.abs(correctionS + 5400) <= 1);
  const totals = measure([day], {}, () => ({ "Test DSLR": { offsetMinutes: ZONE, correctionS } }));
  assert.ok(totals.right / totals.photos > 0.8 && totals.wrong === 0);
});

test("record ID photographs link what follows them, even with a wrong clock", () => {
  const days = many({ fastS: 86400 * 3 + 777, gapMinutes: [2, 6], minS: 20 });
  days.forEach((day) => day.records.forEach((point) => {
    const screen = photo(point.timeMs + 10000, { fastS: 86400 * 3 + 777, role: "record-id", reference: point.shortId });
    day.photos.push(screen);
    day.truth.set(screen.id, point.id);
  }));
  const result = accuracy("Record ID photographed first, clock 3 days wrong, points 2 to 6 min apart", measure(days, {}, zoned));
  assert.equal(result.right, 100);
  const offer = proposeClockCorrection(days[0].photos, days[0].records, { offsetMinutes: ZONE });
  assert.equal(offer.basis, "record-id");
  assert.ok(Math.abs(offer.correctionS - (86400 * 3 + 777)) <= 15);
});

test("one photographed record ID does not claim the places visited after it", () => {
  const day = fieldDay(9);
  const screen = photo(day.records[0].timeMs + 10000, { role: "record-id", reference: day.records[0].shortId });
  day.photos.push(screen);
  day.truth.set(screen.id, day.records[0].id);
  const result = measure([day], {}, zoned);
  assert.equal(result.wrong, 0);
  assert.equal(result.right, result.photos);
});

test("an evenly spaced day gives no clock correction, because several would fit", () => {
  const records = Array.from({ length: 8 }, (_, i) => record(random(i + 1), START + i * 18 * 60000, 10, 120));
  const photos = records.map((point) => photo(point.timeMs + 60000, { fastS: 7 * 3600 }));
  assert.equal(proposeClockCorrection(photos, records, { offsetMinutes: ZONE }), null);
});

test("a phone that only knows its rough position is matched by record ID and time", () => {
  const next = random(77);
  const point = record(next, START, 10, 20);
  const place = { lat: 10.004, lng: 20, accuracy: 3600 };   // about 440 m off
  const screen = photo(START + 60000, { offset: true, place, role: "record-id", reference: getShortRecordId(point.id) });
  const scene = photo(START + 120000, { offset: true, place });
  const together = suggestMatches([screen, scene], [point]);
  assert.equal(together.get(screen.id).best.method, "record-id");
  assert.deepEqual([together.get(scene.id).status, together.get(scene.id).best.method], ["suggested", "record-id-sequence"]);
  assert.equal(suggestMatches([scene], [point]).get(scene.id).best.method, "time");
  const exact = photo(START + 120000, { offset: true, place: { ...place, accuracy: 10 } });
  assert.equal(suggestMatches([exact], [point]).get(exact.id).status, "unmatched", "an exact position that far away still counts");
});

test("an unreadable or unknown record ID stops the sequence instead of continuing the last one", () => {
  const next = random(3);
  const a = record(next, START, 10, 120);
  const list = [photo(START, { role: "record-id", reference: a.shortId }), photo(START + 60000), photo(START + 120000, { role: "record-id", reference: "HC-0000-0000" }), photo(START + 8 * 3600000)];
  const last = photo(START + 130000, { fastS: 4 * 3600 });
  const results = suggestMatches([...list, last], [a], {}, zoned());
  assert.equal(results.get(list[1].id).best.method, "record-id-sequence");
  assert.equal(results.get(list[3].id).status, "unmatched");
  assert.equal(results.get(last.id).status, "unmatched");
});

test("repeated visits: the same place on another day is not mixed up", () => {
  const next = random(11);
  const place = { lat: 10, lng: 120 };
  const first = record(next, START, place.lat, place.lng);
  const second = record(next, START + 86400000 * 2, place.lat + 0.00002, place.lng);
  const a = photo(START + 60000, { place, offset: true });
  const b = photo(START + 86400000 * 2 + 60000, { place, offset: true });
  const between = photo(START + 86400000, { place, offset: true });
  const results = suggestMatches([a, b, between], [first, second]);
  assert.equal(results.get(a.id).best.recordId, first.id);
  assert.equal(results.get(b.id).best.recordId, second.id);
  assert.equal(results.get(between.id).status, "unmatched");
  assert.match(results.get(between.id).near[0].reasons.join(" "), /another visit/);
});

test("photographs before and after the point both match, inside adjustable limits", () => {
  const next = random(12);
  const point = record(next, START, 10, 120);
  const before = photo(START - 6 * 60000);
  const after = photo(START + 30 * 60000);
  const results = suggestMatches([before, after], [point], {}, zoned());
  assert.equal(results.get(before.id).status, "suggested");
  assert.match(results.get(before.id).best.reasons[0], /6 min before/);
  assert.equal(results.get(after.id).status, "suggested");
  const tight = suggestMatches([before, after], [point], { beforeMinutes: 5, afterMinutes: 20 }, zoned());
  assert.deepEqual([...tight.values()].map((result) => result.status), ["unmatched", "unmatched"]);
});

test("missing metadata: location only, file date and nothing at all are labelled or left alone", () => {
  const next = random(13);
  const point = record(next, START, 10, 120);
  const placed = photo(START, { time: false, place: { lat: 10.0002, lng: 120 } });
  const dated = photo(START, { time: false, lastModified: START + 60000 });
  const empty = photo(START, { time: false });
  const results = suggestMatches([placed, dated, empty], [point]);
  assert.deepEqual([results.get(placed.id).best.method, results.get(placed.id).strength], ["location", "weak"]);
  assert.equal(results.get(dated.id).strength, "weak");
  assert.match(results.get(dated.id).best.reasons.join(" "), /file date/);
  assert.equal(results.get(empty.id).status, "unmatched");
  const undated = { ...point, timeMs: null };
  assert.equal(suggestMatches([photo(START)], [undated]).values().next().value.status, "unmatched");
});

test("time fits but the photograph's own GPS disagrees: not suggested", () => {
  const next = random(14);
  const point = record(next, START, 10, 120);
  const far = photo(START + 60000, { offset: true, place: { lat: 10.1, lng: 120 } });
  const result = suggestMatches([far], [point]).get(far.id);
  assert.equal(result.status, "unmatched");
  assert.match(result.near[0].reasons.join(" "), /too far away/);
  const screen = photo(START, { role: "record-id", reference: point.shortId, offset: true });
  assert.equal(suggestMatches([screen, far], [point]).get(far.id).status, "ambiguous");
});

test("moving and unlinking keeps the original metadata and the history", () => {
  const { original } = photo(START);
  const entry = buildPhotoEntry({ original, recordUuid: "a", matching: toStoredMatching({ method: "time", timeDeltaS: 61.4, distanceM: null, reasons: ["r"] }, 30), nowMs: START });
  assert.deepEqual(entry.matching, { method: "time", timeDeltaS: 61, clockCorrectionS: 30, reasons: ["r"] });
  const moved = { ...entry, ...buildPhotoMove(entry, "b", START + 1000) };
  const loose = { ...moved, ...buildPhotoMove(moved, null, START + 2000) };
  assert.deepEqual(loose.history.map((step) => [step.action, step.recordUuid]), [["added", "a"], ["moved", "b"], ["unassigned", null]]);
  assert.equal(loose.original, original);
  assert.ok(Object.keys(METHOD_LABELS).includes(loose.matching.method));
});

test("distances are right", () => {
  assert.ok(Math.abs(getDistanceMeters({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }) - 111195) < 5);
});

test.after(() => {
  Object.entries(report).forEach(([name, totals]) => console.log(`MATCHING ${name}: ${JSON.stringify(totals)}`));
});
