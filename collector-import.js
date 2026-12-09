// Reads photographs on this computer: metadata, previews and record ID codes.
// Nothing in this file sends anything anywhere.

import exifr from "./vendor/exifr-7.1.3.js";
import "./vendor/jsqr-1.4.0.js";
import {
  buildOriginalMetadata,
  getCameraName,
  getFileExtension,
  isRawFileName,
  isSimulatorPhotoName,
  isSupportedPhotoName,
  readIosSidecar
} from "./heritage-engine/collector-photos.js";
import { parseShortRecordId } from "./heritage-engine/collector-records.js";

const MAX_FILE_BYTES = 200 * 1024 * 1024;
const THUMB = { edge: 360, limit: 150 * 1024, quality: 0.78 };
const WEB = { edge: 2048, limit: 2 * 1024 * 1024, quality: 0.84 };
// The reader can miss a sharp code in one version of a picture and find it in another, so several are
// tried: [longest edge, how to change each brightness]. Around a bright screen in a dark place, camera
// noise looks like code patterns. Making everything dark equally dark removes it.
const flatten = (value) => Math.max(value, 96);
const blackOrWhite = (value) => (value > 160 ? 255 : 0);
const CODE_VERSIONS = [[1400], [1000, flatten], [1000, blackOrWhite], [1000], [600, flatten], [600]];

const toHex = (buffer) => [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** Fuji RAF files carry a complete JPEG, with its metadata, at an offset in their header. */
function getRafJpeg(buffer) {
  const view = new DataView(buffer);
  if (buffer.byteLength < 100 || new TextDecoder().decode(new Uint8Array(buffer, 0, 8)) !== "FUJIFILM") return null;
  const start = view.getUint32(84);
  const length = view.getUint32(88);
  return length > 2 && start + length <= buffer.byteLength && view.getUint16(start) === 0xffd8 ? buffer.slice(start, start + length) : null;
}

async function readTags(buffer) {
  try {
    return await exifr.parse(buffer, {
      tiff: true, ifd0: true, exif: true, gps: true, xmp: false, icc: false, iptc: false, jfif: false, ihdr: false,
      reviveValues: false, translateValues: false, sanitize: true
    }) || {};
  } catch {
    return {};
  }
}

/** Something drawable, upright, or null when this browser cannot decode the format. */
async function openImage(file, buffer, tags) {
  const open = (source) => createImageBitmap(source, { imageOrientation: "from-image" }).catch(() => null);
  if (!isRawFileName(file.name)) return { image: await open(file), turn: 0 };
  const inner = getRafJpeg(buffer);
  if (inner) return { image: await open(new Blob([inner], { type: "image/jpeg" })), turn: 0 };
  const small = await exifr.thumbnail(buffer).catch(() => null);
  const turn = { 3: 180, 6: 90, 8: 270 }[tags.Orientation] || 0;
  return { image: small ? await open(new Blob([small], { type: "image/jpeg" })) : null, turn, small: true };
}

/** Draws the picture afresh, so no metadata of the original file can survive in the copy. */
function drawImage({ image, turn }, edge) {
  const scale = Math.min(1, edge / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = turn % 180 ? [height, width] : [width, height];
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.translate(canvas.width / 2, canvas.height / 2);
  context.rotate((turn * Math.PI) / 180);
  context.drawImage(image, -width / 2, -height / 2, width, height);
  return canvas;
}

async function encodeJpeg(opened, { edge, limit, quality }) {
  for (let size = edge, q = quality; size >= edge / 4; size *= 0.8, q -= 0.06) {
    const canvas = drawImage(opened, size);
    const blob = await new Promise((resolve) => { canvas.toBlob(resolve, "image/jpeg", Math.max(0.5, q)); });
    if (blob && blob.size <= limit) return blob;
  }
  return null;
}

function changeBrightness({ data }, change) {
  for (let i = 0; i < data.length; i += 4) {
    data[i] = data[i + 1] = data[i + 2] = change(0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
  }
}

/** Looks for the QR code of a Collector's record ID screen. */
function findRecordCode(opened) {
  let canvas = null;
  for (const [edge, change] of CODE_VERSIONS) {
    canvas = drawImage(canvas ? { image: canvas, turn: 0 } : opened, edge);
    const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
    if (change) changeBrightness(pixels, change);
    const found = parseShortRecordId(globalThis.jsQR(pixels.data, pixels.width, pixels.height)?.data);
    if (found) return found;
  }
  return "";
}

/** The iOS app's JSON files, by the photograph they describe. */
async function readSidecars(files) {
  const sidecars = new Map();
  for (const file of files.filter((entry) => /^HC02-.*\.json$/i.test(entry.name) && entry.size < 65536)) {
    try {
      const sidecar = readIosSidecar(JSON.parse(await file.text()));
      if (sidecar) sidecars.set(sidecar.photoFilename.toLowerCase(), sidecar.tags);
    } catch {
      // Not one of ours.
    }
  }
  return sidecars;
}

/**
 * Reads one file. Returns { problem } or the photograph:
 * { id, file, original, camera, role, reference, thumb, previewUrl, rawPreview }.
 * id is the SHA-256 of the whole file, so the same photograph is recognised under any name.
 */
async function readPhotograph(file, { sidecars = new Map(), lookForCodes = true } = {}) {
  if (isSimulatorPhotoName(file.name)) return { problem: "Made in the iPhone Simulator, not real fieldwork" };
  if (!isSupportedPhotoName(file.name)) return { problem: "Not a photograph this page can read" };
  if (file.size === 0 || file.size > MAX_FILE_BYTES) return { problem: "The file is empty or larger than 200 MB" };
  const buffer = await file.arrayBuffer();
  const id = toHex(await crypto.subtle.digest("SHA-256", buffer));
  const tags = { ...await readTags(getRafJpeg(buffer) || buffer), ...sidecars.get(file.name.toLowerCase()) };
  const opened = await openImage(file, buffer, tags);
  let reference = "";
  let thumb = null;
  if (opened.image) {
    if (lookForCodes && !opened.small) reference = findRecordCode(opened);
    thumb = await encodeJpeg(opened, THUMB);
    opened.image.close();
  }
  const original = buildOriginalMetadata(file, tags, { recordReference: reference });
  return {
    id,
    file,
    original,
    camera: getCameraName(original),
    role: reference ? "record-id" : "photo",
    reference,
    thumb,
    previewUrl: thumb ? URL.createObjectURL(thumb) : "",
    noPreview: opened.image ? "" : ["heic", "heif"].includes(getFileExtension(file.name))
      ? "This browser cannot show HEIC. Open this page in Safari to see and save the picture."
      : "This browser cannot show this format. Its details can still be matched.",
    smallPreview: Boolean(opened.small)
  };
}

/** The copies to store: a thumbnail, and a web-sized one unless only a RAW file's small preview exists. */
async function makeStoredCopies(photo) {
  if (!photo.thumb) return {};
  if (photo.smallPreview) return { thumb: photo.thumb };
  const opened = await openImage(photo.file, isRawFileName(photo.file.name) ? await photo.file.arrayBuffer() : null, {});
  if (!opened.image) return { thumb: photo.thumb };
  const web = await encodeJpeg(opened, WEB);
  opened.image.close();
  return { thumb: photo.thumb, web };
}

export { makeStoredCopies, readPhotograph, readSidecars };
