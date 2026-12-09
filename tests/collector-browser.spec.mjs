// The complete path through the real pages: pair, sync, match photographs, nominate, review,
// publish. Run with: npm run test:collector-browser
// Every account, coordinate and photograph here is invented.

import { spawn } from "node:child_process";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { STORAGE, PROJECT, SERVICE, addExif, admin, buildExif, drawDarkScreen, drawPhotograph, hasCollectorService, isolate, startSite } from "./collector-harness.mjs";
import { getCollectorNominationId, getShortRecordId } from "../heritage-engine/collector-records.js";

test.describe.configure({ mode: "serial" });

const ADMIN = "VT3I9KMktMXsdJeyYBye54Sgnqu2";
const OWNER = "owner-one";
const OTHER = "owner-two";
const DEVICE = "11111111-1111-4111-8111-111111111111";
const START = Date.UTC(2026, 10, 28, 1, 0, 0);   // 09:00 in the browser's time zone
const MINUTE = 60000;
const PHOTOS = `collectorAccounts/${OWNER}/photos`;

// Ten points on one walk: minutes, and ten-thousandths of a degree north and east.
// 4 and 5 are about 25 m apart. 9 is a second visit to the place of 1.
const STEPS = [[0, 0, 0], [11, 30, 22], [38, 62, 8], [52, 75, 60], [90, 110, 70], [99, 112, 71], [126, 140, 30], [161, 160, 64], [170, 195, 50], [262, 30.5, 22.4]];
const RECORDS = STEPS.map(([minutes, north, east], index) => ({
  id: index ? `${String(index).repeat(8)}-aaaa-4bbb-8ccc-${String(index).repeat(12)}` : "01234567-89ab-4cde-8f01-23456789abcd",
  lat: 27.62 + north / 10000, lng: 113.85 + east / 10000, time: START + minutes * MINUTE,
  data: { altitudeCm: 10150 + index * 35, satellites: 9 + (index % 5), hdopCenti: 85 + index * 4 }
}));
const PRIVATE_NAME = "Grandfather's gate";
const ID = (index) => getShortRecordId(RECORDS[index].id);

const THIRD = "owner-three";
let site, service, servicePort, files, serviceLines;

/** Sends a command to the local service and waits for its answer line. */
function command(data) {
  const answer = new Promise((done) => { serviceLines.once("line", (line) => done(JSON.parse(line))); });
  service.stdin.write(`${JSON.stringify(data)}\n`);
  return answer;
}
const shots = process.env.COLLECTOR_SHOTS || "";
const blocked = [];
const problems = [];

function watch(page) {
  page.on("pageerror", (error) => problems.push(String(error)));
  page.on("console", (message) => { if (/Content Security Policy/i.test(message.text()) && !/'frame-ancestors' is ignored/.test(message.text())) problems.push(message.text()); });
}

async function openAs(browser, uid, path, options = {}) {
  const context = await browser.newContext(options);
  await isolate(context, { servicePort, blocked });
  const page = await context.newPage();
  watch(page);
  await page.goto(`${site.origin}/public-auth.html?next=${encodeURIComponent(path)}`);
  await page.fill("#publicLoginEmail", `${uid.toLowerCase()}@example.org`);
  await page.fill("#publicLoginPassword", "local-test-only");
  await page.click("#publicLoginForm button");
  await page.waitForURL((url) => url.pathname === `/${path.split(/[?#]/)[0]}`);
  return page;
}

async function shoot(page, name, options = {}) {
  expect(await page.evaluate(() => {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    const found = [];
    while (walker.nextNode()) if (/^\s*(false|null|undefined|NaN|\[object Object\])\s*$/.test(walker.currentNode.data)) found.push(walker.currentNode.data);
    return found;
  })).toEqual([]);
  if (!shots) return;
  await page.waitForFunction(() => [...document.querySelectorAll(".leaflet-tile")].every((tile) => tile.classList.contains("leaflet-tile-loaded")), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
  const flat = options.fullPage && await page.addStyleTag({ content: "header, .collector-savebar { position: static !important; }" });
  await page.screenshot({ path: join(shots, `${name}.png`), ...options });
  if (flat) await flat.evaluate((node) => node.remove());
}

async function openCard(card) {
  await expect(card).toBeVisible();
  for (const node of await card.locator("details").all()) await node.evaluate((details) => { details.open = true; });
}

test.beforeAll(async ({ browser }) => {
  site = await startSite();
  if (hasCollectorService()) {
    service = spawn(process.execPath, [join(process.env.COLLECTOR_REPO, "service/test/server.mjs"), JSON.stringify({ origins: [site.origin], adminUid: ADMIN })], {
      stdio: ["pipe", "pipe", "inherit"], env: { ...process.env, GCLOUD_PROJECT: "demo-collector" }
    });
    serviceLines = createInterface({ input: service.stdout });
    servicePort = await new Promise((done) => { serviceLines.once("line", (line) => done(JSON.parse(line).port)); });
  }
  await admin.reset();
  for (const uid of [ADMIN, OWNER, OTHER, THIRD]) await admin.createUser(uid);
  await admin.set(`collectorAccess/${OWNER}`, {});
  await admin.set(`devices/${DEVICE}`, {
    ownerUid: OWNER, publicKey: "-", pairedKey: "-", pairingId: "-", fingerprint: "7C41A09E", status: "active",
    createdAt: START / 1000 - 86400, keyCreatedAt: START / 1000 - 86400, lastSeenAt: START / 1000 + 18000, uploads: 10, minute: 0, minuteCount: 0
  });
  await admin.set(`collectorAccounts/${OWNER}`, { deviceCount: 1, photoCount: 0, photoLimit: 200 });
  for (const { id, lat, lng, time, data } of RECORDS) {
    await admin.set(`deviceRecords/${id}`, {
      ownerUid: OWNER, installationId: DEVICE, recordUuid: id, latE7: Math.round(lat * 1e7), lonE7: Math.round(lng * 1e7), ...data,
      gpsUtcMs: time % 86400000, gpsDate: "2026-11-28", payloadSha256: "0".repeat(64), receiptId: randomUUID(), committedAt: START / 1000 + 18000,
      inboxStatus: "new", schemaVersion: 1
    });
  }

  const page = await browser.newPage();
  const local = (time) => new Date(time + 8 * 60 * MINUTE).toISOString().slice(0, 19);
  const sony = { make: "SONY", model: "ILCE-6400" };
  const canon = { make: "Canon", model: "Canon EOS R10" };
  const iphone = { make: "Apple", model: "iPhone 15", offset: "+08:00", altitude: 101 };
  files = [];
  const add = async (name, seed, label, details, options = {}) => {
    const picture = await drawPhotograph(page, { seed, label, ...options });
    files.push({ name, mimeType: "image/jpeg", buffer: details ? addExif(picture, details) : picture, truth: options.truth ?? null });
  };
  await add("DSC00100.JPG", 0, "", { ...sony, local: local(RECORDS[0].time + 15000) }, { code: true, truth: 0 });
  for (const [index, { time, lat, lng }] of RECORDS.entries()) {
    const spot = { lat: lat + 0.00004, lng: lng - 0.00003 };
    await add(`DSC0${1000 + index * 10}.JPG`, index, `Place ${index}`, { ...sony, local: local(time + 40000) }, { truth: index });
    await add(`DSC0${1001 + index * 10}.JPG`, index, `Place ${index}, closer`, { ...sony, local: local(time + 100000) }, { truth: index });
    await add(`IMG_${2000 + index}.JPG`, index, `Place ${index}, phone`, { ...iphone, ...spot, local: local(time + 60000) }, { truth: index });
    await add(`CANON_${3000 + index}.JPG`, index, `Place ${index}, second camera`, { ...canon, local: local(time + 80000 + 7 * 3600000) }, { truth: index });
  }
  await add("IMG_2900.JPG", 31, "Lunch, far away", { ...iphone, lat: 27.66, lng: 113.9, local: local(START + 200 * MINUTE) });
  await add("scan.jpg", 33, "No camera details", null);
  files.push({ ...files[5], name: "copy of a photograph.jpg", duplicate: true });
  files.push({ name: "RAW_1.DNG", mimeType: "image/x-adobe-dng", truth: 2, buffer: buildExif({ ...sony, local: local(RECORDS[2].time + 50000) }) });
  files.push({ name: "HC02-SIM-11111111-1111-4111-8111-111111111111.jpg", mimeType: "image/jpeg", refused: true, buffer: files[6].buffer });
  files.push({ name: "notes.pdf", mimeType: "application/pdf", refused: true, buffer: Buffer.from("%PDF-1.4") });
  await page.close();
});

test.afterAll(async () => {
  service?.stdin.end();
  site?.server.close();
});

test("visitors see only a sign-in prompt", async ({ browser }) => {
  const context = await browser.newContext();
  await isolate(context, { servicePort, blocked });
  const page = await context.newPage();
  watch(page);
  for (const [path, prompt] of [["collector.html", "#collectorSignedOut"], ["my-devices.html", "#devicesSignedOut"]]) {
    await page.goto(`${site.origin}/${path}`);
    await expect(page.locator(prompt)).toBeVisible();
    await expect(page.locator(".collector-item")).toHaveCount(0);
  }
  await context.close();
});

test("the owner browses, searches and annotates records on a private map", async ({ browser }) => {
  const page = await openAs(browser, OWNER, "collector.html");
  await expect(page.locator(".collector-tile").first()).toContainText("10");
  await shoot(page, "01-overview", { fullPage: true });
  await page.click("#tab-records");
  await expect(page.locator("#recordList .collector-item")).toHaveCount(10);
  await expect(page.locator("#recordMap path.leaflet-interactive")).toHaveCount(10);
  await page.locator("#recordMap path.leaflet-interactive").nth(6).click();
  await expect(page.locator("#recordDetails")).toContainText("Full record ID");
  await page.fill('#recordFilters [name="text"]', ID(3).toLowerCase());
  await expect(page.locator("#recordList .collector-item")).toHaveCount(1);
  await page.locator("#recordList .collector-item").click();
  const details = page.locator("#recordDetails");
  for (const text of [ID(3), RECORDS[3].lat.toFixed(7), RECORDS[3].lng.toFixed(7), "102.5 m", "0.97", "Received", RECORDS[3].id]) await expect(details).toContainText(text);
  await details.getByLabel("Private note").fill("Ask about the <b>old</b> gate.");
  await details.getByLabel("Private place name").fill("  <i class=injected>North</i> gate ");
  await details.getByRole("button", { name: "Save name and note" }).click();
  await expect(page.locator("#collectorStatus")).toContainText("Name and note saved");
  await expect(page.locator("#recordList .collector-item .collector-name")).toHaveText("<i class=injected>North</i> gate");
  await page.locator("#recordMap path.leaflet-interactive").dispatchEvent("mouseover");
  await expect(page.locator("#recordMap .leaflet-tooltip").last()).toHaveText(`<i class=injected>North</i> gate (${ID(3)})`);
  await expect(page.locator(".injected")).toHaveCount(0);
  await page.fill('#recordFilters [name="text"]', "north</i>");
  await expect(page.locator("#recordList .collector-item")).toHaveCount(1);
  await page.fill('#recordFilters [name="text"]', "old</b> gate");
  await expect(page.locator("#recordList .collector-item")).toHaveCount(1);
  await page.fill('#recordFilters [name="text"]', "");
  await page.fill('#recordFilters [name="from"]', "2026-11-29");
  await expect(page.locator("#recordList")).toContainText("No records match");
  const stored = await admin.get(`deviceRecords/${RECORDS[3].id}`);
  expect(stored.ownerNote).toBe("Ask about the <b>old</b> gate.");
  expect(stored.ownerPlaceName).toBe("<i class=injected>North</i> gate");
  expect(stored.latE7).toBe(Math.round(RECORDS[3].lat * 1e7));
  expect(stored.lonE7).toBe(Math.round(RECORDS[3].lng * 1e7));

  // A name can be removed again, and it survives a reload. The first record keeps one for the nomination test.
  await page.fill('#recordFilters [name="from"]', "");
  for (const [index, name] of [[3, ""], [0, PRIVATE_NAME]]) {
    await page.locator("#recordList .collector-item", { hasText: ID(index) }).click();
    await details.getByLabel("Private place name").fill(name);
    await details.getByRole("button", { name: "Save name and note" }).click();
    await expect.poll(async () => (await admin.get(`deviceRecords/${RECORDS[index].id}`)).ownerPlaceName).toBe(name);
  }
  await page.reload();
  await page.click("#tab-records");
  await expect(page.locator("#recordList .collector-name")).toHaveText([PRIVATE_NAME]);
  await page.context().close();
});

test("another user and the administrator see none of it", async ({ browser }) => {
  for (const uid of [OTHER, ADMIN]) {
    const page = await openAs(browser, uid, "collector.html");
    for (const path of ["collector.html", `collector.html#records/${RECORDS[3].id}`]) {
      await page.goto("about:blank");
      await page.goto(`${site.origin}/${path}`);
      await expect(page.locator("#collectorRestricted")).toBeVisible();
      await expect(page.locator("#collectorRestricted")).toContainText("This account cannot use the Collector.");
      await expect(page.locator("#collectorSignedIn")).toBeHidden();
      await expect(page.locator("#collectorSignedOut")).toBeHidden();
    }
    await page.goto(`${site.origin}/my-devices.html`);
    await expect(page.locator("#devicesRestricted")).toBeVisible();
    await expect(page.locator("#devicesRestricted")).toContainText("This account cannot use the Collector.");
    for (const id of ["#pairCard", "#devicesCard", "#devicesSignedOut"]) await expect(page.locator(id)).toBeHidden();
    await page.goto(`${site.origin}/nominate-place.html?collectorRecord=${RECORDS[3].id}`);
    await expect(page.locator("#nominationCollector")).toContainText("Collector record not found");
    await expect(page.locator("#nominationForm")).toBeHidden();
    await page.context().close();
  }
});

test("a refused account never sees the workspace or the code box, not even briefly", async ({ browser }) => {
  for (const [path, secret, card] of [["collector.html", "#collectorSignedIn", "#collectorRestricted"], ["my-devices.html", "#pairCard", "#devicesRestricted"]]) {
    const page = await openAs(browser, OTHER, "nominate-place.html");
    await page.addInitScript((selector) => {
      window.seen = false;
      const look = () => {
        if (document.querySelector(selector)?.checkVisibility()) window.seen = true;
        requestAnimationFrame(look);
      };
      look();
    }, secret);
    await page.goto(`${site.origin}/${path}`);
    await expect(page.locator(card)).toBeVisible();
    await expect(page.locator(`${card}Account`)).not.toBeEmpty();
    await expect(page.locator(card).getByRole("link", { name: "Use another account" })).toBeVisible();
    expect(await page.evaluate(() => window.seen)).toBe(false);
    await page.context().close();
  }
});

test("a file name with HTML in it stays text on the map", async ({ browser }) => {
  const page = await openAs(browser, OWNER, "collector.html#match");
  await page.click("#tab-match");
  const { buffer, mimeType } = files.find(({ name }) => name === "IMG_2003.JPG");
  await page.setInputFiles("#photoFiles", [{ name: "<i class=injected>x<i>.JPG", mimeType, buffer }]);
  await expect(page.locator("#importStatus")).toContainText("1 photograph ready", { timeout: 30000 });
  await page.locator("#matchMap path.leaflet-interactive").last().dispatchEvent("mouseover");
  await expect(page.locator("#matchMap .leaflet-tooltip")).toHaveText("<i class=injected>x<i>.JPG");
  await expect(page.locator(".injected")).toHaveCount(0);
  await page.context().close();
});

test("photographs from several cameras are matched, confirmed and saved", async ({ browser }) => {
  const page = await openAs(browser, OWNER, "collector.html#match");
  const uploads = [];
  page.on("request", (request) => { if (/:9398\//.test(request.url()) && request.method() === "POST") uploads.push(request.url()); });
  await page.click("#tab-match");
  await page.setInputFiles("#photoFiles", files.map(({ name, mimeType, buffer }) => ({ name, mimeType, buffer })));
  const accepted = files.filter((file) => !file.duplicate && !file.refused);
  await expect(page.locator("#importStatus")).toContainText(`${accepted.length} photographs ready. Nothing has been uploaded.`, { timeout: 90000 });
  await page.locator("#importProblems summary").click();
  for (const text of ["copy of a photograph.jpg: The same photograph", "Made in the iPhone Simulator", "notes.pdf: Not a photograph"]) await expect(page.locator("#importProblems")).toContainText(text);

  // The second camera's clock is seven hours fast. The page offers the correction; nothing is applied alone.
  const canon = page.locator(".collector-camera", { hasText: "Canon EOS R10" });
  await expect(canon).toContainText(/This clock looks .*fast/);
  await canon.scrollIntoViewIfNeeded();
  await shoot(page, "02-clock-correction");
  await canon.getByRole("button", { name: "Use this correction" }).click();
  await expect(canon).not.toContainText("This clock looks");

  await page.locator("#matchGroups .collector-item", { hasText: ID(0) }).click();
  const reference = page.locator(".collector-card", { hasText: "DSC00100.JPG" });
  await expect(reference.getByRole("checkbox")).toBeChecked();
  await expect(reference.getByLabel("Record ID on the screen")).toHaveValue(ID(0));
  await shoot(page, "03-match-review", { fullPage: true });

  for (let index = 0; index < RECORDS.length; index += 1) {
    await page.locator("#matchGroups .collector-item", { hasText: ID(index) }).click();
    const all = page.getByRole("button", { name: /^Confirm all/ });
    if (await all.count()) await all.click();
  }
  const summary = (await page.locator("#matchSummary").innerText()).replaceAll("\n", ", ");
  await page.check("#keepUnmatched");
  expect(uploads).toEqual([]);
  await page.click("#saveMatches");
  await expect(page.locator("#collectorStatus")).toContainText("saved privately", { timeout: 90000 });
  await expect(page.locator("#importStatus")).toBeEmpty();

  const saved = await admin.list(PHOTOS);
  const truth = new Map(accepted.map((file) => [file.name, file.truth === null ? null : RECORDS[file.truth].id]));
  const tally = { photographs: accepted.length, right: 0, wrong: 0, leftForPerson: accepted.length - saved.length, unmatchedRight: 0, unmatchedWrong: 0 };
  saved.forEach((photo) => {
    const expected = truth.get(photo.original.fileName);
    if (photo.recordUuid) tally[photo.recordUuid === expected ? "right" : "wrong"] += 1;
    else tally[expected ? "unmatchedWrong" : "unmatchedRight"] += 1;
  });
  console.log("Browser matching result:", JSON.stringify({ ...tally, summary }));
  expect(tally.wrong).toBe(0);
  expect(tally.unmatchedRight).toBe(2);
  expect(tally.right).toBeGreaterThanOrEqual(38);

  const entry = saved.find((photo) => photo.original.fileName === "CANON_3003.JPG");
  expect(entry.original.capturedLocal).toBe(new Date(RECORDS[3].time + 80000 + 15 * 3600000).toISOString().slice(0, 19));
  expect(Math.abs(entry.matching.clockCorrectionS - 25200)).toBeLessThan(300);
  const phone = saved.find((photo) => photo.original.fileName === "IMG_2003.JPG");
  expect(phone.original.lat).toBeCloseTo(RECORDS[3].lat + 0.00004, 5);
  for (const name of ["thumb.jpg", "web.jpg"]) {
    const copy = await admin.file(`collector-photos/${OWNER}/${phone.id}/${name}`);
    expect(copy.subarray(0, 2).toString("hex")).toBe("ffd8");
    for (const secret of ["Exif", "Apple", "iPhone"]) expect(copy.includes(secret)).toBe(false);
  }
  expect((await admin.get(`collectorAccounts/${OWNER}`)).photoCount).toBe(saved.length);

  // The same files again under new names: every one is recognised.
  await page.reload();
  await expect(page.locator("#tab-match")).toBeVisible();
  await expect(page.locator("#panel-match")).toBeVisible();
  await page.setInputFiles("#photoFiles", files.slice(1, 4).map(({ name, mimeType, buffer }) => ({ name: `again-${name}`, mimeType, buffer })));
  await expect(page.locator("#importProblems summary")).toHaveText("3 files left out");
  await expect(page.locator("#importProblems")).not.toContainText("missing picture");

  // A picture that never arrived is stored when the same photograph is chosen again.
  const lost = saved.find((photo) => photo.original.fileName === files[1].name);
  const lostPath = `collector-photos/${OWNER}/${lost.id}/web.jpg`;
  await admin.deleteFile(lostPath);
  expect(await admin.file(lostPath)).toBeNull();
  await page.reload();
  await expect(page.locator("#panel-match")).toBeVisible();
  await page.setInputFiles("#photoFiles", [{ name: files[1].name, mimeType: files[1].mimeType, buffer: files[1].buffer }]);
  await expect(page.locator("#importProblems")).toContainText("Its missing picture has now been stored");
  expect((await admin.file(lostPath)).subarray(0, 2).toString("hex")).toBe("ffd8");
  expect((await admin.list(PHOTOS)).find((photo) => photo.id === lost.id)).toEqual(lost);
  await page.context().close();
});

test("HEIC, Fuji RAF and damaged files are read or refused without breaking the import", async ({ browser }) => {
  const page = await openAs(browser, OWNER, "collector.html");
  const jpeg = files.find(({ name }) => name === "IMG_2003.JPG").buffer;
  const header = Buffer.alloc(148);
  header.write("FUJIFILMCCD-RAW ");
  header.writeUInt32BE(148, 84);
  header.writeUInt32BE(jpeg.length, 88);
  const cut = Buffer.from(header);
  const results = await page.evaluate(async (inputs) => {
    const { readPhotograph } = await import("./collector-import.js");
    const read = [];
    for (const [name, base64] of inputs) {
      const photo = await readPhotograph(new File([Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))], name, { lastModified: 1796000000000 }));
      read.push({ ...photo.original, problem: photo.problem, camera: photo.camera, preview: Boolean(photo.thumb), noPreview: photo.noPreview });
    }
    return read;
  }, [
    ["IMG_1.HEIC", readFileSync(new URL("./fixtures/collector-photo.heic", import.meta.url))],
    ["DSCF1.RAF", Buffer.concat([header, jpeg])],
    ["DSCF2.RAF", cut],
    ["broken.jpg", jpeg.subarray(0, 40)],
    ["empty.jpg", Buffer.alloc(0)],
    ["dark.png", await drawDarkScreen(page)]
  ].map(([name, data]) => [name, data.toString("base64")]));
  const [heic, raf, cutRaf, broken, empty, dark] = results;
  expect(heic).toMatchObject({ camera: "Apple iPhone 15", capturedLocal: "2026-11-28T09:12:00", offsetMinutes: 480, timeSource: "exif" });
  expect(heic.lat).toBeCloseTo(27.6213, 4);
  expect(heic.lng).toBeCloseTo(113.8522, 4);
  if (!heic.preview) expect(heic.noPreview).toContain("Safari");
  expect(raf).toMatchObject({ camera: "Apple iPhone 15", timeSource: "exif", preview: true });
  expect(cutRaf).toMatchObject({ timeSource: "file-modified", preview: false });
  expect(broken).toMatchObject({ timeSource: "file-modified", preview: false });
  expect(empty.problem).toContain("empty");
  expect(dark.recordReference).toBe(ID(0));
  await page.context().close();
});

test("a wrong link is corrected, unmatched photographs stay available, and history is kept", async ({ browser }) => {
  const page = await openAs(browser, OWNER, `collector.html#records/${RECORDS[6].id}`);
  await page.locator('#recordDetails .collector-thumb[title="IMG_2006.JPG"]').click();
  const dialog = page.locator("#photoDialog");
  const link = async (value, text) => {
    await dialog.getByLabel("Record", { exact: true }).selectOption(value);
    await dialog.getByRole("button", { name: "Move", exact: true }).click();
    await expect(dialog.locator(".collector-facts > div").first()).toContainText(text);
  };
  await link(RECORDS[7].id, ID(7));
  await page.waitForTimeout(500);
  await shoot(page, "04-photo-details");
  await link("", "None");
  await dialog.getByRole("button", { name: "Close" }).click();
  await page.click("#tab-unlinked");
  await page.locator('#panel-unlinked .collector-thumb[title="IMG_2006.JPG"]').click();
  await link(RECORDS[6].id, ID(6));
  const photo = (await admin.list(PHOTOS)).find((entry) => entry.original?.fileName === "IMG_2006.JPG");
  expect(photo.recordUuid).toBe(RECORDS[6].id);
  expect(photo.history.map((step) => step.action)).toEqual(["added", "moved", "unassigned", "assigned"]);
  page.on("dialog", (question) => question.accept());
  await dialog.getByRole("button", { name: "Remove photograph" }).click();
  await expect(dialog).toBeHidden({ timeout: 15000 });   // two files and one document are removed first
  expect(Object.keys(await admin.get(`${PHOTOS}/${photo.id}`)).sort()).toEqual(["state", "updatedAt"]);
  expect(await admin.file(`collector-photos/${OWNER}/${photo.id}/web.jpg`)).toBeNull();
  await page.context().close();
});

test("Nominate this place prepares the existing form, and one record is nominated once", async ({ browser }) => {
  const page = await openAs(browser, OWNER, `collector.html#records/${RECORDS[0].id}`);
  await expect(page.locator("#recordDetails .collector-thumb")).toHaveCount(5);
  await page.waitForTimeout(800);
  await shoot(page, "05-record", { fullPage: true });
  // The map must wait for slow styles, or its marker has no picture.
  await page.route("**/leaflet.css", async (route) => { await new Promise((done) => { setTimeout(done, 1500); }); await route.fallback(); });
  await page.getByRole("link", { name: "Nominate this place" }).click();
  const source = page.locator("#nominationCollector");
  await expect(source).toContainText(`${PRIVATE_NAME} (${ID(0)})`);
  await expect(page.locator("#nominationTitle")).toHaveValue("");
  expect(new URL(page.url()).search).toBe(`?collectorRecord=${RECORDS[0].id}`);
  await expect(page.locator("#nominationLat")).toHaveValue(String(Number(RECORDS[0].lat.toFixed(7))));
  // Four photographs of the place. The photograph of the record ID screen is not offered.
  await expect(source.locator(".collector-choice")).toHaveCount(4);
  await expect(source.locator(".collector-choice input:checked")).toHaveCount(0);
  await source.locator(".collector-choice input").nth(0).check();
  await source.locator(".collector-choice input").nth(2).check();
  await source.getByRole("button", { name: "Round to about 100 m" }).click();
  await page.locator("#nominationLng").fill("113.851");
  await expect(source).toContainText(/The proposed location is \d+ m from where you saved the point/);
  await expect(source.locator(".leaflet-marker-icon")).toBeVisible();
  await expect(source.locator(".leaflet-marker-icon")).toHaveAttribute("src", /\/images\/marker-icon/);
  await page.waitForTimeout(500);
  await shoot(page, "06-nomination", { fullPage: true });
  await page.fill("#nominationTitle", "Test Old Gate");
  await page.fill("#nominationAddress", "Invented Lane");
  await page.fill("#nominationPeriod", "c. 1900");
  await page.fill("#nominationDescription", "An invented gate.");
  await page.fill("#nominationSignificance", "Used only by tests.");
  await page.check('input[name="heritageCriteria"][value="Historic interest"]');
  await page.fill("#nominationCriteriaExplanation", "Invented.");
  await page.fill("#nominationEmail", `${OWNER}@example.org`);
  await page.check("#nominationEvidencePermissionConfirmed");
  for (const name of ["projectPositionAccepted", "reviewAccepted", "privacyAccepted", "termsAccepted"]) await page.check(`input[name="${name}"]`);
  await page.click("#nominationSubmitButton");
  await expect(source).toContainText("already has a nomination");

  const id = await getCollectorNominationId(RECORDS[0].id, 1);
  const nomination = await admin.get(`placeNominations/${id}`);
  expect(nomination).toMatchObject({ title: "Test Old Gate", lat: 27.62, lng: 113.851, sourceDeviceRecordId: RECORDS[0].id, sourceAttempt: 1, period: "c. 1900" });
  expect(nomination.evidencePhotos).toHaveLength(1);
  expect(nomination.photoPublication).toBe("not-allowed");   // the publication box starts unticked
  for (const path of [nomination.evidenceStoragePath, ...nomination.evidencePhotos]) {
    const copy = await admin.file(path);
    expect(copy.subarray(0, 2).toString("hex")).toBe("ffd8");
    expect(copy.includes("Exif")).toBe(false);
  }
  expect(JSON.stringify(nomination)).not.toContain("latE7");
  expect(JSON.stringify(nomination)).not.toContain(PRIVATE_NAME);
  expect((await admin.get(`deviceRecords/${RECORDS[0].id}`)).latE7).toBe(Math.round(RECORDS[0].lat * 1e7));

  await page.reload();
  await expect(source).toContainText("already has a nomination");
  await expect(page.locator("#nominationForm")).toBeHidden();
  await source.getByRole("link", { name: "Open the nomination" }).click();
  await expect(page.locator(`[id="nomination-${id}"]`)).toContainText("Submitted for review");
  await expect(page.locator(`[id="nomination-${id}"]`)).toContainText(`Collector record ${ID(0)}`);
  await shoot(page, "07-my-nominations", { fullPage: true });
  expect(await admin.list("placeNominations")).toHaveLength(1);
  await page.context().close();
});

test("the administrator reviews and publishes it without private Collector data", async ({ browser }) => {
  const page = await openAs(browser, ADMIN, "my-nominations.html");
  await page.goto(`${site.origin}/manage-nominations.html`);
  const card = page.locator(".manage-nominations-card", { hasText: "Test Old Gate" });
  await openCard(card);
  await expect(card.locator("img.manage-nominations-card__evidence-preview")).toHaveCount(2);
  await expect(card).toContainText("private Collector record");
  await page.waitForTimeout(500);
  await shoot(page, "08-admin-review", { fullPage: true });

  // Approval and promotion use the page's own unchanged controls.
  const id = await getCollectorNominationId(RECORDS[0].id, 1);
  const review = card.locator("form", { has: page.locator('select[name="nominationStatus"]') });
  await review.locator('select[name="nominationStatus"]').selectOption("approved");
  await review.locator('button[type="submit"]').click();
  await expect.poll(async () => (await admin.get(`placeNominations/${id}`)).nominationStatus).toBe("approved");
  await page.reload();
  await openCard(card);
  page.on("dialog", (question) => question.accept());
  await card.locator('input[name="promotionConfirmed"]').check();
  await card.getByRole("button", { name: "Promote to Community Place" }).click();
  await expect.poll(async () => (await admin.list("communityPlaces")).length).toBe(1);
  const [place] = await admin.list("communityPlaces");
  expect(place).toMatchObject({ title: "Test Old Gate", lat: 27.62, lng: 113.851 });
  const text = JSON.stringify(place).toLowerCase();
  for (const secret of [RECORDS[0].id, DEVICE, OWNER, "sourceDevice", "evidencePhotos", "storagePath", PRIVATE_NAME, ID(0)]) expect(text).not.toContain(secret.toLowerCase());
  await page.context().close();

  const owner = await openAs(browser, OWNER, `collector.html#records/${RECORDS[0].id}`);
  await expect(owner.locator("#recordDetails")).toContainText("Published as a community place");
  await expect(owner.getByRole("link", { name: "Open the public place" })).toHaveAttribute("href", `place.html?id=${place.id}`);
  await owner.context().close();
});

test("the contributor allows publication later, and the administrator publishes a clean cover and gallery", async ({ browser }) => {
  test.skip(!servicePort, "needs the heritage-collector repository next to this one");
  const id = await getCollectorNominationId(RECORDS[0].id, 1);
  const [place] = await admin.list("communityPlaces");
  // Nothing can be published before the contributor agrees, not even by the administrator's own request.
  const early = await openAs(browser, ADMIN, `admin-place-photos.html?place=${place.id}`);
  await expect(early.locator("#sourcesList")).toContainText("has not allowed publication");
  await expect(early.locator("#sourcesList").getByRole("button", { name: "Publish" })).toHaveCount(0);
  const refused = await early.evaluate(async ([placeId, nominationId, sourcePath]) => {
    const { callService } = await import("./collector-data.js");
    return callService("/v1/admin/places:publish", { placeId, nominationId, sourcePath }).then(() => "published", (error) => error.status);
  }, [place.id, id, (await admin.get(`placeNominations/${id}`)).evidenceStoragePath]);
  expect(refused).toBe(409);
  await early.context().close();

  const owner = await openAs(browser, OWNER, "my-nominations.html");
  const card = owner.locator(`[id="nomination-${id}"]`);
  await expect(card.locator(".my-nominations-photos")).toContainText("Your photographs are private.");
  await card.getByRole("button", { name: "Save permission" }).click();
  await expect(card.locator(".my-nominations-photos__status")).toContainText("Tick the box");
  await card.locator('.my-nominations-photos input[type="checkbox"]').check();
  await card.locator('.my-nominations-photos select').selectOption("own-work");
  await card.locator('.my-nominations-photos input[name="credit"]').fill("O. Owner");
  await card.getByRole("button", { name: "Save permission" }).click();
  await expect(card.locator(".my-nominations-photos")).toContainText("You allowed these photographs to be published.");
  expect(await admin.get(`placeNominations/${id}`)).toMatchObject({ photoPublication: "allowed", photoCredit: "O. Owner", evidenceRightsStatus: "own-work" });
  await shoot(owner, "11-photo-permission", { fullPage: true });
  await owner.context().close();

  const page = await openAs(browser, ADMIN, `admin-place-photos.html?place=${place.id}`);
  const sources = page.locator("#sourcesList");
  await expect(sources.locator("img")).toHaveCount(2);
  await sources.getByRole("button", { name: "Publish as cover" }).first().click();
  await expect(page.locator("#publishedList img")).toHaveCount(1);
  await sources.getByRole("button", { name: "Publish", exact: true }).first().click();
  await expect(page.locator("#publishedList img")).toHaveCount(2);
  await expect(sources.getByRole("button", { name: "Publish", exact: true })).toHaveCount(0);
  page.on("dialog", (dialog) => dialog.accept(dialog.type() === "prompt" ? "South gate" : undefined));
  await page.locator("#publishedList li").nth(1).getByRole("button", { name: "Caption" }).click();
  await expect(page.locator("#publishedList")).toContainText("South gate");
  await page.locator("#publishedList li").nth(1).getByRole("button", { name: "Make cover" }).click();
  await expect(page.locator("#publishedList li").nth(1)).toContainText("Cover");
  await shoot(page, "12-admin-place-photos", { fullPage: true });
  await page.context().close();

  const published = await admin.get(`communityPlaces/${place.id}`);
  expect(published.photoOrder).toHaveLength(2);
  expect(published.coverPhoto.caption).toBe("South gate");
  expect(published.coverPhoto.url).toMatch(new RegExp(`^https://firebasestorage\\.googleapis\\.com/v0/b/${PROJECT}\\.appspot\\.com/o/place-photos%2F${place.id}%2F[0-9a-f-]{36}\\.jpg\\?alt=media$`));
  const text = JSON.stringify(published).toLowerCase();
  for (const secret of [RECORDS[0].id, DEVICE, OWNER, "nomination-evidence", "token", PRIVATE_NAME]) expect(text).not.toContain(secret.toLowerCase());
  for (const photoId of published.photoOrder) {
    const file = await (await fetch(`http://${STORAGE}/v0/b/${PROJECT}.appspot.com/o/${encodeURIComponent(`place-photos/${place.id}/${photoId}.jpg`)}?alt=media`)).arrayBuffer();
    const bytes = Buffer.from(file);
    expect(bytes.subarray(0, 2).toString("hex")).toBe("ffd8");
    for (const secret of ["Exif", "SONY", "ILCE"]) expect(bytes.includes(secret)).toBe(false);
  }
  // The private originals are untouched.
  const nomination = await admin.get(`placeNominations/${id}`);
  expect((await admin.file(nomination.evidenceStoragePath)).subarray(0, 2).toString("hex")).toBe("ffd8");

  const visitor = await browser.newContext();
  await isolate(visitor, { servicePort, blocked });
  const view = await visitor.newPage();
  watch(view);
  await view.goto(`${site.origin}/place.html?id=${place.id}&section=comments-photos`);
  await expect(view.locator("#placeImageWrap img")).toHaveAttribute("src", published.coverPhoto.url);
  await expect(view.locator("#placeImageCredit")).toContainText("O. Owner");
  await expect(view.locator("#placeGalleryList img")).toHaveCount(2);
  await expect.poll(() => view.locator("#placeGalleryList img").first().evaluate((image) => image.naturalWidth)).toBeGreaterThan(0);
  // Thumbnails sit in 4:3 frames without stretching; the viewer shows the whole photograph.
  const frame = await view.locator(".place-gallery__thumb").first().boundingBox();
  expect(Math.abs(frame.width / frame.height - 4 / 3)).toBeLessThan(0.02);
  expect(await view.locator("#placeGalleryList img").first().evaluate((image) => getComputedStyle(image).objectFit)).toBe("cover");
  await view.locator(".place-gallery__thumb").first().click();
  const viewer = view.locator(".photo-viewer");
  await expect(viewer).toBeVisible();
  await expect(viewer.locator(".photo-viewer__credit")).toContainText("Photograph:");
  await expect(viewer.locator(".photo-viewer__count")).toHaveText("1 of 2");
  await expect.poll(() => viewer.locator(".photo-viewer__image").evaluate((image) => image.complete && image.naturalWidth)).toBeGreaterThan(0);
  const shown = await viewer.locator(".photo-viewer__image").evaluate((image) => ({ ratio: image.clientWidth / image.clientHeight, natural: image.naturalWidth / image.naturalHeight }));
  expect(Math.abs(shown.ratio - shown.natural)).toBeLessThan(0.02);
  await view.keyboard.press("ArrowRight");
  await expect(viewer.locator(".photo-viewer__count")).toHaveText("2 of 2");
  await view.keyboard.press("Escape");
  await expect(viewer).toBeHidden();
  await shoot(view, "13-public-gallery", { fullPage: true });
  await view.goto(`${site.origin}/search.html`);
  await expect(view.locator(".community-result-card", { hasText: "Test Old Gate" }).locator("img")).toHaveAttribute("src", published.coverPhoto.url);
  await visitor.close();
});

test("withdrawing permission removes every public copy and keeps the originals", async ({ browser }) => {
  test.skip(!servicePort, "needs the heritage-collector repository next to this one");
  const id = await getCollectorNominationId(RECORDS[0].id, 1);
  const [place] = await admin.list("communityPlaces");
  const before = await admin.get(`communityPlaces/${place.id}`);
  const owner = await openAs(browser, OWNER, "my-nominations.html");
  owner.on("dialog", (dialog) => dialog.accept());
  const card = owner.locator(`[id="nomination-${id}"]`);
  // The first removal request fails: the page says so and offers a retry.
  let failures = 1;
  await owner.route(`${SERVICE}/v1/places:withdraw`, (route) => (failures-- > 0
    ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : route.fallback()));
  await card.getByRole("button", { name: "Withdraw permission" }).click();
  await expect(card.locator(".my-nominations-photos")).toContainText("could not be removed yet");
  expect(((await admin.get(`communityPlaces/${place.id}`)).photoOrder ?? []).length).toBe(2);
  await card.getByRole("button", { name: "Remove public copies now" }).click();
  await expect(card.locator(".my-nominations-photos")).toContainText("You withdrew permission");
  await expect(card.locator(".my-nominations-photos")).not.toContainText("could not be removed yet");
  await owner.context().close();
  // My nominations asked the service to remove the copies at once; no trigger is needed.
  await expect.poll(async () => ((await admin.get(`communityPlaces/${place.id}`)).photoOrder ?? []).length).toBe(0);
  expect((await admin.list("placePhotoSources")).every(({ state }) => state === "withdrawn")).toBe(true);
  expect(await command({ withdraw: id })).toEqual({ removed: 0 });   // the trigger, if enabled later, finds nothing left
  const after = await admin.get(`communityPlaces/${place.id}`);
  expect(after.photoOrder ?? []).toEqual([]);
  expect(after.coverPhoto ?? null).toBe(null);
  for (const photoId of before.photoOrder) {
    expect((await fetch(`http://${STORAGE}/v0/b/${PROJECT}.appspot.com/o/${encodeURIComponent(`place-photos/${place.id}/${photoId}.jpg`)}?alt=media`)).status).toBe(404);
  }
  const nomination = await admin.get(`placeNominations/${id}`);
  for (const path of [nomination.evidenceStoragePath, ...nomination.evidencePhotos]) expect(await admin.file(path)).not.toBe(null);
  const visitor = await browser.newContext();
  await isolate(visitor, { servicePort, blocked });
  const view = await visitor.newPage();
  watch(view);
  await view.goto(`${site.origin}/place.html?id=${place.id}&section=comments-photos`);
  await expect(view.locator("#placeTitle")).toContainText("Test Old Gate");
  await expect(view.locator("#placeGallery")).toBeHidden();
  await expect(view.locator("#placeImageWrap img")).toHaveCount(0);
  await visitor.close();
});

test("a manual nomination needs no Collector", async ({ browser }) => {
  const page = await openAs(browser, OTHER, "nominate-place.html?lat=27.6&lng=113.8");
  await expect(page.locator("#nominationSubmitButton")).toBeEnabled();
  await expect(page.locator("#nominationCollector")).toBeHidden();
  await expect(page.locator("#nominationLat")).toHaveValue("27.6");
  for (const [field, value] of [["Title", "Manual place"], ["Address", "A street"], ["Description", "Text"], ["Significance", "Text"], ["CriteriaExplanation", "Text"], ["Email", `${OTHER}@example.org`]]) await page.fill(`#nomination${field}`, value);
  await page.check('input[name="heritageCriteria"][value="Rarity"]');
  for (const name of ["projectPositionAccepted", "reviewAccepted", "privacyAccepted", "termsAccepted"]) await page.check(`input[name="${name}"]`);
  await page.click("#nominationSubmitButton");
  await expect(page.locator("#nominationFormStatus")).toContainText("has been submitted for review");
  const manual = (await admin.list("placeNominations")).find((entry) => entry.title === "Manual place");
  expect(manual.sourceDeviceRecordId).toBeUndefined();
  await page.context().close();
});

test("a Collector pairs, uploads a signed record, and is refused after it is revoked", async ({ browser }) => {
  test.skip(!servicePort, "The heritage-collector repository is not next to this one.");
  const proto = await import(pathToFileURL(join(process.env.COLLECTOR_REPO, "service/src/protocol.js")));
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = publicKey.export({ format: "jwk" });
  const installation = proto.uuidBytes(randomUUID());
  const send = (path, body) => {
    const now = Math.floor(Date.now() / 1000);
    const signature = sign("sha256", proto.canonical("POST", path, installation, now, body), { key: privateKey, dsaEncoding: "ieee-p1363" });
    return fetch(`http://127.0.0.1:${servicePort}${path}`, { method: "POST", body, headers: {
      "Content-Type": "application/octet-stream", "X-HC-Installation": installation.toString("hex"), "X-HC-Time": String(now), "X-HC-Signature": signature.toString("hex")
    } });
  };
  const started = await send(proto.PAIRING_START, Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, "base64url"), Buffer.from(jwk.y, "base64url")]));
  expect(started.status).toBe(200);
  const answer = Buffer.from(await started.arrayBuffer());

  // Until now this account had no entry in the access list.
  await admin.set(`collectorAccess/${OTHER}`, {});
  const page = await openAs(browser, OTHER, "my-devices.html");
  await page.fill("#pairCode", "ZZZZ-ZZZZ");
  await page.getByRole("button", { name: "Find this Collector" }).click();
  await expect(page.locator("#pairStatus")).toContainText("not found");
  await page.fill("#pairCode", answer.subarray(16, 24).toString());
  await page.getByRole("button", { name: "Find this Collector" }).click();
  await expect(page.locator("#pairConfirm")).toContainText("Is this the key number");
  await shoot(page, "09-pairing", { fullPage: true });
  await page.getByRole("button", { name: "Yes, it is the same" }).click();
  await expect(page.locator("#pairConfirm")).toContainText("Now press OK");
  expect((await send(proto.PAIRING_ACCEPT, answer.subarray(0, 16))).status).toBe(200);
  await expect(page.locator("#pairStatus")).toContainText("Paired.", { timeout: 20000 });

  const uuid = "0f0f0f0f-aaaa-4bbb-8ccc-0f0f0f0f0f0f";
  const measurement = Buffer.alloc(41);
  measurement[0] = 1;
  proto.uuidBytes(uuid).copy(measurement, 1);
  [276300000, 1138600000, 9900, 3600000].forEach((value, i) => measurement.writeInt32LE(value, 17 + i * 4));
  measurement.writeInt16LE(11, 33);
  measurement.writeInt16LE(90, 35);
  measurement.writeUInt16LE(2026, 37);
  measurement[39] = 11;
  measurement[40] = 30;
  expect((await send(proto.INGEST, measurement)).status).toBe(200);
  expect((await send(proto.INGEST, measurement)).status).toBe(200);
  await page.goto(`${site.origin}/collector.html#records`);
  await expect(page.locator("#recordList .collector-item")).toHaveCount(1);
  await expect(page.locator("#recordList")).toContainText(getShortRecordId(uuid));

  await page.goto(`${site.origin}/my-devices.html`);
  page.on("dialog", (question) => question.accept());
  await page.getByRole("button", { name: "Revoke this Collector" }).click();
  await expect(page.locator("#deviceList")).toContainText("Revoked");
  measurement[16] ^= 1;
  expect([401, 403]).toContain((await send(proto.INGEST, measurement)).status);
  await page.context().close();
});

test("the administrator approves, suspends and restores Collector access, and every step is recorded", async ({ browser }) => {
  test.skip(!servicePort, "needs the heritage-collector repository next to this one");
  const person = await openAs(browser, THIRD, "collector.html");
  await expect(person.locator("#collectorRestricted")).toBeVisible();
  await person.fill("#collectorRequestNote", "Local history group");
  await person.getByRole("button", { name: "Request access" }).click();
  await expect(person.locator("#collectorRequestState")).toContainText("waiting for the administrator");
  await person.reload();
  await expect(person.locator("#collectorRequestState")).toContainText("waiting for the administrator");
  await expect(person.locator("#collectorRequestForm")).toBeHidden();

  const page = await openAs(browser, ADMIN, "admin-collectors.html");
  page.on("dialog", (dialog) => dialog.accept(dialog.type() === "prompt" ? "Checked by phone" : undefined));
  await expect(page.locator("#requestsList")).toContainText(`${THIRD}@example.org`);
  await expect(page.locator("#accountsList")).toContainText(OWNER);   // entries from before HPR #06H have no email
  await expect(page.locator("#accountsList")).toContainText("10 uploads");
  const listed = await page.locator("#adminContent").innerText();
  for (const secret of [PRIVATE_NAME, String(RECORDS[0].lat), "latE7"]) expect(listed).not.toContain(secret);
  await page.locator("#requestsList").getByRole("button", { name: "Approve" }).click();
  await expect(page.locator("#requestsList")).toContainText("No requests are waiting.");
  const third = page.locator(".admin-list__item", { hasText: `${THIRD}@example.org` });
  await expect(third).toContainText("active");
  await third.getByRole("button", { name: "Suspend access" }).click();
  await expect(third).toContainText("suspended");
  expect((await admin.get(`collectorAccess/${THIRD}`)).status).toBe("suspended");
  await person.reload();
  await expect(person.locator("#collectorSuspended")).toBeVisible();
  await third.getByRole("button", { name: "Restore access" }).click();
  await expect(third).toContainText("active");
  await expect(page.locator("#activityList")).toContainText("access.approve");
  await expect(page.locator("#activityList")).toContainText("access.suspend");
  await expect(page.locator("#activityList")).toContainText("access.restore");
  await expect(page.locator("#activityList")).toContainText("photo.withdraw");
  await shoot(page, "14-admin-collectors", { fullPage: true });
  const history = await admin.list("adminActivity");
  expect(history.length).toBeGreaterThanOrEqual(7);
  await person.context().close();
  await page.context().close();
});

// ---- User profiles ----

const PROFILE_NAME = "Test Walker";
const PRIVATE_COMMENT_FIELDS = ["submittedByUid", "submitterEmail", "submitterDisplayName", "imagePermissionConfirmed"];

/** As the administrator's review page does: approve, and remove the private fields. */
async function approveComment(id) {
  const record = await admin.get(`placeContributions/${id}`);
  for (const field of PRIVATE_COMMENT_FIELDS) delete record[field];
  await admin.set(`placeContributions/${id}`, { ...record, contributionStatus: "approved" });
}

async function openPlaceAsVisitor(browser, placeId) {
  const visitor = await browser.newContext();
  await isolate(visitor, { servicePort, blocked });
  const view = await visitor.newPage();
  watch(view);
  await view.goto(`${site.origin}/place.html?id=${placeId}&section=comments-photos`);
  await expect(view.locator("#placeContributionsList .place-contribution-card")).toHaveCount(2);
  return view;
}

test("My Profile: private by default, photographs cleaned, shown only when the owner chooses", async ({ browser }) => {
  const page = await openAs(browser, OWNER, "my-profile.html");
  await expect(page.locator("#myProfileEditor")).toBeVisible();
  await expect(page.locator("#profileVisible")).not.toBeChecked();
  await expect(page.locator(".profile-preview__name")).toHaveText("Approved community contributor");
  await expect(page.locator("#myProfileRemove")).toBeHidden();
  // An email address is refused as a display name.
  await page.fill("#profileDisplayName", `${OWNER}@example.org`);
  await page.click("#profileSave");
  await expect(page.locator("#myProfileStatus")).toContainText("email address");
  expect(await admin.get(`userProfiles/${OWNER}`)).toBe(null);
  // A photograph with camera and location details, saved while the profile is still private.
  const picture = await drawPhotograph(page, { seed: 31, label: "Profile" });
  const withGps = addExif(picture, { make: "SONY", model: "ILCE-6400", local: "2026-11-28T09:00:00", lat: 27.62, lng: 113.85 });
  await page.fill("#profileDisplayName", PROFILE_NAME);
  await page.setInputFiles("#profilePhoto", { name: "me.jpg", mimeType: "image/jpeg", buffer: withGps });
  await expect(page.locator("#myProfileStatus")).toContainText("Photograph ready");
  await expect(page.locator(".profile-preview .user-avatar img")).toHaveCount(1);
  await page.click("#profileSave");
  await expect(page.locator("#myProfileStatus")).toHaveText("Saved. Your profile is private.");
  const saved = await admin.get(`userProfiles/${OWNER}`);
  expect(saved).toMatchObject({ displayName: PROFILE_NAME, visible: false, hasPhoto: true });
  expect(await admin.get(`publicProfiles/${saved.publicKey}`)).toBe(null);
  expect(await admin.file(`public-profile-photos/${saved.publicKey}/photo.jpg`)).toBe(null);
  const stored = await admin.file(`profile-photos/${OWNER}/photo.jpg`);
  expect(stored.length).toBeLessThanOrEqual(200 * 1024);
  expect(stored.includes(Buffer.from("Exif"))).toBe(false);
  expect(stored.includes(Buffer.from("SONY"))).toBe(false);
  // Now shown: the public card holds only a name and the photograph's address under the random key.
  await page.check("#profileVisible");
  await page.click("#profileSave");
  await expect(page.locator("#myProfileStatus")).toHaveText("Saved. Your profile is public.");
  const card = await admin.get(`publicProfiles/${saved.publicKey}`);
  expect(Object.keys(card).sort()).toEqual(["displayName", "photoUrl", "updatedAt"]);
  expect(card.displayName).toBe(PROFILE_NAME);
  expect(card.photoUrl).toContain(`public-profile-photos%2F${saved.publicKey}%2Fphoto.jpg`);
  expect(JSON.stringify(card)).not.toContain(OWNER);
  expect(saved.publicKey).not.toContain(OWNER);
  const publicCopy = await admin.file(`public-profile-photos/${saved.publicKey}/photo.jpg`);
  expect(publicCopy.includes(Buffer.from("Exif"))).toBe(false);
  // The square picture: 256 by 256 pixels.
  const size = await page.evaluate(async (bytes) => {
    const bitmap = await createImageBitmap(new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }));
    return [bitmap.width, bitmap.height];
  }, [...publicCopy]);
  expect(size).toEqual([256, 256]);
  // Files that are not photographs are refused before anything is saved.
  await page.setInputFiles("#profilePhoto", { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("hello") });
  await expect(page.locator("#myProfileStatus")).toContainText("JPEG, PNG or WebP");
  await page.reload();
  await expect(page.locator("#profileVisible")).toBeChecked();
  await expect(page.locator(".profile-preview__name")).toHaveText(PROFILE_NAME);
  await shoot(page, "20-my-profile");
  await page.context().close();
});

test("comments show the public profile only when the author signs them, and never private details", async ({ browser }) => {
  const [place] = await admin.list("communityPlaces");
  const owner = await openAs(browser, OWNER, `place.html?id=${place.id}&section=comments-photos`);
  const { publicKey } = await admin.get(`userProfiles/${OWNER}`);
  for (const [index, [text, sign]] of [["A signed comment about the gate.", true], ["An unsigned comment about the gate.", false]].entries()) {
    await owner.click("#placeContributionEntryButton");
    await expect(owner.locator("#placeContributionForm")).toBeVisible();
    const option = owner.locator("#placeContributionForm .profile-sign-option input");
    await expect(option).toBeEnabled();
    await expect(option).not.toBeChecked();
    await expect(owner.locator("#placeContributionForm .profile-sign-option")).toContainText(PROFILE_NAME);
    if (sign) await option.check();
    await owner.fill("#placeContributionText", text);
    await owner.click("#placeContributionSubmitButton");
    await expect.poll(async () => (await admin.list("placeContributions")).length).toBe(index + 1);
    await owner.click("#placeContributionModalClose");
    await expect(owner.locator("#placeContributionForm")).toBeHidden();
  }
  await owner.context().close();
  const comments = await admin.list("placeContributions");
  expect(comments.find((c) => c.contributionText.startsWith("A signed")).publicAuthorKey).toBe(publicKey);
  expect("publicAuthorKey" in comments.find((c) => c.contributionText.startsWith("An unsigned"))).toBe(false);
  for (const { id } of comments) await approveComment(id);

  // A signed reply to the signed comment, approved as the review page does it (only public fields kept).
  const replier = await openAs(browser, OWNER, `place.html?id=${place.id}&section=comments-photos`);
  const target = replier.locator(".place-contribution-card", { hasText: "A signed comment" });
  await target.locator('textarea[name="replyText"]').fill("A signed reply.");
  await target.locator('.profile-sign-option input').check();
  await target.getByRole("button", { name: "Submit reply" }).click();
  await expect.poll(async () => (await admin.list("placeContributionReplies")).length).toBe(1);
  await replier.context().close();
  const [submittedReply] = await admin.list("placeContributionReplies");
  expect(submittedReply.publicAuthorKey).toBe(publicKey);
  const { placeId, contributionId, replyText, submittedAt } = submittedReply;
  await admin.set(`placeContributionReplies/${submittedReply.id}`, {
    placeId, contributionId, replyText, submittedAt, replyStatus: "approved", approvedAt: submittedAt, publicSafe: true, publicAuthorKey: publicKey
  });

  const view = await openPlaceAsVisitor(browser, place.id);
  const signed = view.locator(".place-contribution-card", { hasText: "A signed comment" });
  const unsigned = view.locator(".place-contribution-card", { hasText: "An unsigned comment" });
  await expect(signed.locator(".place-contribution-card__name")).toHaveText(PROFILE_NAME);
  await expect(signed.locator(".place-contribution-card__header .user-avatar img")).toHaveCount(1);
  await expect(signed.locator(".place-contribution-card__reply-author")).toHaveText(PROFILE_NAME);
  await expect(signed.locator(".place-contribution-card__reply-author .user-avatar--small img")).toHaveCount(1);
  await expect.poll(() => signed.locator(".place-contribution-card__header .user-avatar img").evaluate((image) => image.complete && image.naturalWidth)).toBeGreaterThan(0);
  await expect(unsigned.locator(".place-contribution-card__name")).toHaveText("Approved community contributor");
  await expect(unsigned.locator(".user-avatar--anonymous")).toHaveCount(1);
  // A visitor sees a sign-in link, not a reply box.
  await expect(view.locator(".place-contribution-reply-entry__signed-in").first()).toBeHidden();
  await expect(view.locator(".place-contribution-reply-entry__signed-out").first()).toBeVisible();
  // Avatars are circles of one size; the notice icon is a square.
  const shapes = await view.evaluate(() => ({
    avatars: [...document.querySelectorAll(".place-contribution-card__header .user-avatar")].map((a) => [a.offsetWidth, a.offsetHeight, getComputedStyle(a).borderRadius]),
    notice: getComputedStyle(document.querySelector(".place-comments-callout__icon")).borderRadius
  }));
  shapes.avatars.forEach(([w, h, radius]) => { expect([w, h]).toEqual([48, 48]); expect(radius).toBe("50%"); });
  expect(shapes.notice).not.toBe("50%");
  const html = await view.content();
  for (const secret of [OWNER, `${OWNER}@example.org`, "example.org"]) expect(html).not.toContain(secret);
  await shoot(view, "21-place-comments-signed", { fullPage: true });
  await view.setViewportSize({ width: 390, height: 844 });
  await signed.scrollIntoViewIfNeeded();
  expect(await view.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shoot(view, "22-phone-place-comments", { fullPage: true });
  await view.context().close();

  // Hidden: every comment goes back to the neutral avatar, and the public photograph is gone.
  // If deleting the public photograph fails, nothing is saved: the profile stays public, and says so.
  const page = await openAs(browser, OWNER, "my-profile.html");
  await expect(page.locator("#profileVisible")).toBeChecked();
  await page.uncheck("#profileVisible");
  let storageFailures = 1;
  // 403: the Storage library does not retry it (it does retry 5xx answers).
  await page.route(/public-profile-photos%2F/, (route) => (route.request().method() === "DELETE" && storageFailures-- > 0
    ? route.fulfill({ status: 403, contentType: "application/json", body: "{}" }) : route.fallback()));
  await page.click("#profileSave");
  await expect(page.locator("#myProfileStatus")).toContainText("could not be saved");
  expect((await admin.get(`userProfiles/${OWNER}`)).visible).toBe(true);
  expect(await admin.get(`publicProfiles/${publicKey}`)).not.toBe(null);
  await page.click("#profileSave");
  await expect(page.locator("#myProfileStatus")).toHaveText("Saved. Your profile is private.");
  expect(await admin.get(`publicProfiles/${publicKey}`)).toBe(null);
  expect(await admin.file(`public-profile-photos/${publicKey}/photo.jpg`)).toBe(null);
  const hidden = await openPlaceAsVisitor(browser, place.id);
  await expect(hidden.locator(".place-contribution-card__header .user-avatar--anonymous")).toHaveCount(2);
  await expect(hidden.locator(".place-contribution-card__reply-author")).toHaveCount(0);
  await expect(hidden.locator("#placeContributionsList")).not.toContainText(PROFILE_NAME);
  await hidden.context().close();

  // Removed: the profile and both photographs go; the old key stays reserved for this account.
  page.on("dialog", (dialog) => dialog.accept());
  await page.click("#profileRemoveAll");
  await expect(page.locator("#myProfileStatus")).toHaveText("Your profile was removed.");
  expect(await admin.get(`userProfiles/${OWNER}`)).toBe(null);
  expect(await admin.file(`profile-photos/${OWNER}/photo.jpg`)).toBe(null);
  expect(await admin.get(`profileKeys/${publicKey}`)).toEqual({ uid: OWNER });
  await page.context().close();
});

test("another account cannot see or change someone else's profile", async ({ browser }) => {
  const page = await openAs(browser, OTHER, "my-profile.html");
  await expect(page.locator("#profileVisible")).not.toBeChecked();
  await expect(page.locator("#profileDisplayName")).toHaveValue("");
  const attempts = await page.evaluate(async (owner) => {
    const { getFirestore, doc, getDoc, setDoc } = await import("https://www.gstatic.com/firebasejs/11.0.1/firebase-firestore.js");
    const { getApp } = await import("https://www.gstatic.com/firebasejs/11.0.1/firebase-app.js");
    const db = getFirestore(getApp());
    const results = [];
    for (const attempt of [
      () => getDoc(doc(db, "userProfiles", owner)),
      () => setDoc(doc(db, "userProfiles", owner), { displayName: "x" })
    ]) {
      try { await attempt(); results.push("allowed"); } catch (error) { results.push(error.code); }
    }
    return results;
  }, OWNER);
  expect(attempts).toEqual(["permission-denied", "permission-denied"]);
  await page.context().close();
});

test("the pages fit a phone", async ({ browser }) => {
  const page = await openAs(browser, OWNER, "collector.html", { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  for (const [name, path] of [["overview", "collector.html"], ["record", `collector.html#records/${RECORDS[1].id}`], ["match", "collector.html#match"], ["devices", "my-devices.html"], ["nomination", `nominate-place.html?collectorRecord=${RECORDS[1].id}`], ["profile", "my-profile.html"]]) {
    await page.goto("about:blank");
    await page.goto(`${site.origin}/${path}`);
    await expect(page.locator(name === "nomination" ? "#nominationCollector h3" : "main h2")).toBeVisible();
    await page.waitForTimeout(900);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), path).toBeLessThanOrEqual(0);
    await shoot(page, `10-phone-${name}`, { fullPage: true });
  }
  await page.context().close();
});

test("no window width makes the pages scroll sideways", async ({ browser }) => {
  const page = await openAs(browser, OWNER, "collector.html");
  const measure = async (name) => {
    const wide = [];
    for (const width of [320, 390, 600, 768, 859, 861, 874, 900, 960, 1024, 1100, 1180, 1280, 1600]) {
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(120);
      const extra = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      if (extra > 0) wide.push(`${name} at ${width}: ${extra}`);
    }
    return wide;
  };
  const wide = await measure("overview");
  for (const tab of ["records", "unlinked", "match"]) {
    await page.click(`#tab-${tab}`);
    if (tab === "match") {
      const picture = await drawPhotograph(page, { seed: 90, label: "Width test" });
      const taken = new Date(RECORDS[4].time + 8 * 60 * MINUTE + 50000).toISOString().slice(0, 19);
      const name = `${"A_very_long_photograph_name_".repeat(3)}.JPG`;
      await page.setInputFiles("#photoFiles", [{ name, mimeType: "image/jpeg", buffer: addExif(picture, { make: "SONY", model: "ILCE-6400", local: taken }) }]);
      await expect(page.locator(".collector-card")).toBeVisible();
    }
    wide.push(...await measure(tab));
  }
  await page.goto(`${site.origin}/my-devices.html`);
  await expect(page.locator("#deviceList .collector-device")).toBeVisible();
  wide.push(...await measure("devices"));
  await page.goto(`${site.origin}/my-profile.html`);
  await expect(page.locator("#myProfileEditor")).toBeVisible();
  wide.push(...await measure("profile"));
  for (const path of ["my-nominations.html", "public-auth.html"]) {
    await page.goto(`${site.origin}/${path}`);
    await expect(page.locator("main h2")).toBeVisible();
    wide.push(...await measure(path));
  }
  expect(wide).toEqual([]);
  await page.context().close();
});

test("no page broke its content policy, threw an error, or tried to leave this computer", () => {
  expect(problems).toEqual([]);
  expect(blocked.filter((url) => !/pantheonsite/.test(url))).toEqual([]);
});
