// Support for collector-browser.spec.mjs: a local web server, the emulators behind the real
// pages, invented records, and photographs with invented EXIF data.

import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const PROJECT = "demo-collector";
const AUTH = "127.0.0.1:9399";
const FIRESTORE = "127.0.0.1:8380";
const STORAGE = "127.0.0.1:9398";
const SERVICE = "https://collector-214395622099.us-central1.run.app";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".geojson": "application/json" };
const TILE = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mN88ub9fwAI6AOqhgnLgwAAAABJRU5ErkJggg==", "base64");

/** Serves the pages. Only the emulator addresses are added to each page's content policy; every other limit stays active. */
function startSite() {
  const server = createServer(async (request, response) => {
    const path = join(ROOT, decodeURIComponent(new URL(request.url, "http://x").pathname));
    try {
      let body = await readFile(path);
      if (path.endsWith(".html")) {
        body = body.toString().replace("connect-src 'self'", `connect-src 'self' http://${AUTH} http://${FIRESTORE} http://${STORAGE}`)
          .replace("img-src 'self'", `img-src 'self' http://${STORAGE}`).replace("; upgrade-insecure-requests", "");
      }
      response.writeHead(200, { "Content-Type": TYPES[extname(path)] || "application/octet-stream" }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((done) => { server.listen(0, "127.0.0.1", () => done({ server, origin: `http://127.0.0.1:${server.address().port}` })); });
}

const FIREBASE_WRAPPERS = {
  app: `export * from "REAL"; import * as real from "REAL";
    export const initializeApp = (config, ...rest) => real.initializeApp({ ...config, projectId: "${PROJECT}", storageBucket: "${PROJECT}.appspot.com" }, ...rest);`,
  auth: `export * from "REAL"; import * as real from "REAL"; let ready;
    export const getAuth = (app) => { const auth = real.getAuth(app); if (!ready) { ready = true; real.connectAuthEmulator(auth, "http://${AUTH}", { disableWarnings: true }); } return auth; };`,
  firestore: `export * from "REAL"; import * as real from "REAL"; let ready;
    export const getFirestore = (app) => { const db = real.getFirestore(app); if (!ready) { ready = true; real.connectFirestoreEmulator(db, "127.0.0.1", 8380); } return db; };`,
  storage: `export * from "REAL"; import * as real from "REAL"; let ready;
    export const getStorage = (app) => { const storage = real.getStorage(app); if (!ready) { ready = true; real.connectStorageEmulator(storage, "127.0.0.1", 9398); } return storage; };`
};

/**
 * Sends the pages' Firebase modules to the emulators and blocks every other address, so no
 * test can reach production. COLLECTOR_CDN: a folder with the exact CDN files, else npm's copies.
 */
async function isolate(context, { servicePort, blocked }) {
  const cdn = process.env.COLLECTOR_CDN;
  const firebase = (name) => readFileSync(join(cdn || join(ROOT, "node_modules/firebase"), `firebase-${name}.js`), "utf8")
    .replaceAll(/https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\/firebase-app\.js/g, "https://www.gstatic.com/firebasejs/real/firebase-app.js");
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, async (route) => {
    const url = route.request().url();
    const script = (body, contentType = "text/javascript") => route.fulfill({ contentType, body, headers: { "Access-Control-Allow-Origin": "*" } });
    const module = /^https:\/\/www\.gstatic\.com\/firebasejs\/([\d.]+|real)\/firebase-(\w+)\.js$/.exec(url);
    if (module?.[1] === "real") return script(firebase(module[2]));
    if (module && FIREBASE_WRAPPERS[module[2]]) return script(FIREBASE_WRAPPERS[module[2]].replaceAll("REAL", `https://www.gstatic.com/firebasejs/real/firebase-${module[2]}.js`));
    const leaflet = /^https:\/\/unpkg\.com\/leaflet@1\.9\.4\/dist\/(leaflet\.(?:js|css))$/.exec(url);
    if (leaflet) return cdn ? script(readFileSync(join(cdn, leaflet[1])), leaflet[1].endsWith("css") ? "text/css" : undefined) : route.continue();
    if (/tile\.openstreetmap\.org|arcgisonline|unpkg\.com\/leaflet@1\.9\.4\/dist\/images\//.test(url)) return process.env.COLLECTOR_REAL_TILES ? route.continue() : route.fulfill({ contentType: "image/png", body: TILE });
    // Public place and profile photographs: the real address, answered by the Storage emulator, without any sign-in.
    if (url.startsWith(`https://firebasestorage.googleapis.com/v0/b/${PROJECT}.appspot.com/o/place-photos%2F`)
      || url.startsWith(`https://firebasestorage.googleapis.com/v0/b/${PROJECT}.appspot.com/o/public-profile-photos%2F`)) {
      const answer = await fetch(url.replace("https://firebasestorage.googleapis.com", `http://${STORAGE}`));
      return route.fulfill({ status: answer.status, contentType: answer.headers.get("content-type") || "image/jpeg", body: Buffer.from(await answer.arrayBuffer()) });
    }
    if (url.startsWith(SERVICE) && servicePort) {
      const answer = await route.fetch({ url: url.replace(SERVICE, `http://127.0.0.1:${servicePort}`) });
      return route.fulfill({ response: answer });
    }
    blocked.push(url);
    return route.abort();
  });
}

// ---- Administrator access to the emulators, for preparing and checking data ----

const DOCUMENTS = `http://${FIRESTORE}/v1/projects/${PROJECT}/databases/(default)/documents`;
const OWNER_HEADERS = { Authorization: "Bearer owner", "Content-Type": "application/json" };
const toValue = (value) => {
  if (value === null) return { nullValue: null };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toValue) } };
  if (typeof value === "object") return { mapValue: { fields: toFields(value) } };
  if (typeof value === "number") return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  return typeof value === "boolean" ? { booleanValue: value } : { stringValue: value };
};
const toFields = (data) => Object.fromEntries(Object.entries(data).map(([key, value]) => [key, toValue(value)]));
const fromValue = (value) => {
  if ("mapValue" in value) return fromFields(value.mapValue.fields);
  if ("arrayValue" in value) return (value.arrayValue.values || []).map(fromValue);
  if ("integerValue" in value) return Number(value.integerValue);
  return Object.values(value)[0];
};
const fromFields = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, fromValue(value)]));

const admin = {
  async reset() {
    await fetch(`http://${FIRESTORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
    await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE", headers: OWNER_HEADERS });
  },
  async set(path, data) {
    const response = await fetch(`${DOCUMENTS}/${path}`, { method: "PATCH", headers: OWNER_HEADERS, body: JSON.stringify({ fields: toFields(data) }) });
    if (!response.ok) throw new Error(await response.text());
  },
  async list(path) {
    const { documents = [] } = await (await fetch(`${DOCUMENTS}/${path}?pageSize=300`, { headers: OWNER_HEADERS })).json();
    return documents.map((entry) => ({ id: entry.name.split("/").at(-1), ...fromFields(entry.fields) }));
  },
  async get(path) {
    const response = await fetch(`${DOCUMENTS}/${path}`, { headers: OWNER_HEADERS });
    return response.ok ? fromFields((await response.json()).fields) : null;
  },
  async createUser(uid) {
    const response = await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts`, {
      method: "POST", headers: OWNER_HEADERS, body: JSON.stringify({ localId: uid, email: `${uid.toLowerCase()}@example.org`, password: "local-test-only" })
    });
    if (!response.ok) throw new Error(await response.text());
  },
  async file(path) {
    const response = await fetch(`http://${STORAGE}/v0/b/${PROJECT}.appspot.com/o/${encodeURIComponent(path)}?alt=media`, { headers: OWNER_HEADERS });
    return response.ok ? Buffer.from(await response.arrayBuffer()) : null;
  },
  async deleteFile(path) {
    const response = await fetch(`http://${STORAGE}/v0/b/${PROJECT}.appspot.com/o/${encodeURIComponent(path)}`, { method: "DELETE", headers: OWNER_HEADERS });
    if (!response.ok) throw new Error(await response.text());
  }
};

// ---- Photographs ----

const CODE = readFileSync(new URL("fixtures/collector-record-code.txt", import.meta.url), "utf8").trim().split("\n");

/** Draws an invented scene, or the Collector's record ID screen, as a JPEG inside the browser. */
function drawPhotograph(page, { seed, label, code = false }) {
  return page.evaluate(([number, text, rows]) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1200, 800];
    const c = canvas.getContext("2d");
    const box = (color, ...area) => { c.fillStyle = color; c.fillRect(...area); };
    if (rows) {
      box("#6b5a48", 0, 0, 1200, 800);
      box("#111", 380, 60, 440, 690);
      box("#fff", 420, 100, 360, 610);
      c.fillStyle = "#17475b";
      c.font = "bold 44px monospace";
      c.textAlign = "center";
      c.fillText(rows[0], 600, 170);
      rows.slice(1).forEach((row, y) => [...row].forEach((cell, x) => cell === "#" && box("#000", 474 + x * 12, 240 + y * 12, 12, 12)));
    } else {
      const hue = (number * 47) % 360;
      const sky = c.createLinearGradient(0, 0, 0, 500);
      sky.addColorStop(0, `hsl(${200 + (number % 5) * 6} 60% 62%)`);
      sky.addColorStop(1, "#f4ead2");
      box(sky, 0, 0, 1200, 560);
      box(`hsl(${95 + (number % 4) * 10} 30% 45%)`, 0, 540, 1200, 260);
      const left = 180 + (number % 3) * 130;
      for (let floor = 0; floor < 1 + (number % 4); floor += 1) {
        const width = 560 - floor * 90;
        const x = left + floor * 45;
        const y = 420 - floor * 110;
        box(`hsl(${hue} 32% ${62 - floor * 4}%)`, x, y, width, 130);
        for (let i = 0; i < width / 80 - 1; i += 1) box("#3b3230", x + 30 + i * 80, y + 45, 36, 60);
        c.fillStyle = `hsl(${hue} 25% 28%)`;
        c.beginPath(); c.moveTo(x - 50, y + 12); c.lineTo(x + width / 2, y - 50); c.lineTo(x + width + 50, y + 12); c.fill();
      }
      c.fillStyle = "rgba(255,255,255,.85)";
      c.font = "28px sans-serif";
      c.fillText(text, 24, 776);
    }
    return canvas.toDataURL("image/jpeg", 0.85).split(",")[1];
  }, [seed, label, code ? CODE : null]).then((base64) => Buffer.from(base64, "base64"));
}

/** The record ID screen in a dark room, where camera noise surrounds the bright screen. */
function drawDarkScreen(page) {
  return page.evaluate((rows) => {
    const canvas = document.createElement("canvas");
    [canvas.width, canvas.height] = [1500, 2000];
    const c = canvas.getContext("2d");
    const noise = c.createImageData(1500, 2000);
    for (let i = 0, state = 1; i < noise.data.length; i += 4) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      noise.data.fill(((state >>> 24) / 255) * 60, i, i + 3);
      noise.data[i + 3] = 255;
    }
    c.putImageData(noise, 0, 0);
    c.translate(760, 950);
    c.rotate(0.14);
    c.fillStyle = "#fff";
    c.fillRect(-158, -210, 315, 504);
    c.fillStyle = "#000";
    rows.forEach((row, y) => [...row].forEach((cell, x) => cell === "#" && c.fillRect(x * 10 - 105, y * 10 - 105, 10.5, 10.5)));
    return canvas.toDataURL("image/png").split(",")[1];
  }, CODE.slice(1)).then((base64) => Buffer.from(base64, "base64"));
}

/** The TIFF block of EXIF data for invented camera details. Missing values are left out, as real cameras do. */
function buildExif({ make, model, local, offset, lat, lng, altitude, orientation = 1 }) {
  const text = (value) => ({ type: 2, count: value.length + 1, data: Buffer.from(`${value}\0`) });
  const short = (value) => { const data = Buffer.alloc(2); data.writeUInt16BE(value); return { type: 3, count: 1, data }; };
  const long = (value) => { const data = Buffer.alloc(4); data.writeUInt32BE(value); return { type: 4, count: 1, data }; };
  const rationals = (...values) => {
    const data = Buffer.alloc(values.length * 8);
    values.forEach((value, i) => { data.writeUInt32BE(Math.round(value * 10000), i * 8); data.writeUInt32BE(10000, i * 8 + 4); });
    return { type: 5, count: values.length, data };
  };
  const angle = (value) => { const a = Math.abs(value); const m = (a % 1) * 60; return rationals(Math.floor(a), Math.floor(m), (m % 1) * 60); };
  const size = (tags) => 6 + tags.length * 12 + tags.reduce((sum, [, v]) => sum + (v.data.length > 4 ? v.data.length + (v.data.length % 2) : 0), 0);
  const write = (tags, start) => {
    const head = Buffer.alloc(6 + tags.length * 12);
    const extra = [];
    let next = start + head.length;
    head.writeUInt16BE(tags.length, 0);
    tags.forEach(([tag, value], i) => {
      const at = 2 + i * 12;
      head.writeUInt16BE(tag, at); head.writeUInt16BE(value.type, at + 2); head.writeUInt32BE(value.count, at + 4);
      if (value.data.length <= 4) value.data.copy(head, at + 8);
      else {
        const padded = Buffer.concat([value.data, Buffer.alloc(value.data.length % 2)]);
        head.writeUInt32BE(next, at + 8);
        extra.push(padded);
        next += padded.length;
      }
    });
    return Buffer.concat([head, ...extra]);
  };
  const exif = [];
  if (local) exif.push([0x9003, text(local.replaceAll("-", ":").replace("T", " "))]);
  if (offset) exif.push([0x9011, text(offset)]);
  const gps = Number.isFinite(lat) ? [[1, text(lat < 0 ? "S" : "N")], [2, angle(lat)], [3, text(lng < 0 ? "W" : "E")], [4, angle(lng)],
    ...(Number.isFinite(altitude) ? [[5, { type: 1, count: 1, data: Buffer.from([0]) }], [6, rationals(altitude)]] : [])] : [];
  const main = [];
  if (make) main.push([0x010f, text(make)], [0x0110, text(model)]);
  main.push([0x0112, short(orientation)], [0x8769, long(0)]);
  if (gps.length) main.push([0x8825, long(0)]);
  const exifAt = 8 + size(main);
  main.find(([tag]) => tag === 0x8769)[1].data.writeUInt32BE(exifAt);
  if (gps.length) main.find(([tag]) => tag === 0x8825)[1].data.writeUInt32BE(exifAt + size(exif));
  return Buffer.concat([Buffer.from("MM\0*\0\0\0\b", "latin1"), write(main, 8), write(exif, exifAt), gps.length ? write(gps, exifAt + size(exif)) : Buffer.alloc(0)]);
}

function addExif(jpeg, details) {
  const block = Buffer.concat([Buffer.from("Exif\0\0"), buildExif(details)]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(block.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, block, jpeg.subarray(2)]);
}

const hasCollectorService = () => Boolean(process.env.COLLECTOR_REPO && existsSync(join(process.env.COLLECTOR_REPO, "service/test/server.mjs")));

export { STORAGE, AUTH, FIRESTORE, PROJECT, SERVICE, addExif, admin, buildExif, drawDarkScreen, drawPhotograph, hasCollectorService, isolate, startSite };
