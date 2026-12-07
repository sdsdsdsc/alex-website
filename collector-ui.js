// Small display helpers shared by the private Collector pages. Text is always set as text, never as HTML.

const STATUS_LABELS = {
  submitted: "Submitted for review",
  "under review": "Under review",
  "needs more information": "More information may be needed",
  approved: "Approved",
  rejected: "Not accepted",
  promoted: "Published as a community place"
};

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (value === undefined || value === null || value === false) return;
    if (key === "class") node.className = value;
    else if (key === "dataset") Object.assign(node.dataset, value);
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key in node && typeof value !== "string") node[key] = value;
    else node.setAttribute(key, value === true ? "" : value);
  });
  node.append(...children.flat().filter((child) => child !== null && child !== undefined && child !== false));
  return node;
}

const button = (label, onclick, props = {}) => el("button", { type: "button", onclick, ...props }, label);
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
const formatTime = (ms) => (ms === null || ms === undefined ? "Not recorded"
  : new Date(ms).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }));
const formatUtc = (ms) => `${new Date(ms).toISOString().slice(0, 19).replace("T", " ")} UTC`;
const formatDay = (ms) => new Date(ms).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short", year: "numeric" });
const formatCoordinate = (value) => value.toFixed(7);
const getNominationLabel = (status) => STATUS_LABELS[String(status || "").toLowerCase()] || STATUS_LABELS.submitted;

function facts(rows) {
  return el("dl", { class: "collector-facts" }, rows.filter(([, value]) => value !== null && value !== "")
    .map(([label, value]) => el("div", {}, el("dt", {}, label), el("dd", {}, value))));
}

const measurementRows = (record) => [
  ["Latitude", formatCoordinate(record.lat)],
  ["Longitude", formatCoordinate(record.lng)],
  ["Altitude", record.altitudeM === null ? "Not recorded" : `${record.altitudeM.toFixed(1)} m`],
  ["Captured", record.timeMs === null ? "Date not recorded" : el("span", { title: formatUtc(record.timeMs) }, formatTime(record.timeMs))],
  ["Satellites", record.satellites === null ? "Not recorded" : String(record.satellites)],
  ["HDOP", record.hdop === null ? "Not recorded" : record.hdop.toFixed(2)]
];

/** Leaflet map with the site's usual base maps, or null when Leaflet could not load. */
function createMap(container, options = {}) {
  const { L } = window;
  if (!L) {
    container.replaceChildren(el("p", {}, "The map could not load. The list still works."));
    return null;
  }
  const map = L.map(container, { zoomControl: true, ...options }).setView([20, 110], 3);
  const osm = L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>'
  }).addTo(map);
  const esri = L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 19, attribution: "Tiles © Esri"
  });
  L.control.layers({ OpenStreetMap: osm, "Esri streets": esri }).addTo(map);
  return map;
}

export {
  button, createMap, el, facts, formatCoordinate, formatDay, formatTime, formatUtc, getNominationLabel, measurementRows, plural
};
