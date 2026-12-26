/* The web planner's page (website#72). Routing is route.2.js, the list's rules
 * filter.2.js, the places' rules places.1.js, file reading pmtiles.1.js. The plan lives in the address after #, which browsers never
 * send to a server; nothing is stored. */
import { PMTiles } from "./pmtiles.1.js";
import { decode, gpx, inService, limitsFrom, metres, Roads, routeLink, Shapes } from "./route.2.js";
import { numbers } from "./numbers.1.js";
import { qr } from "./qr.1.js";
import { band, gradeText, pointAt, profile, units, unpack } from "./heights.1.js";
import { chart } from "./chart.1.js";
import { admits, ANY, BANDS, count, dotIn, keepPlace, LEVELS, lineIn, MOAB, nearestTo, ORDERS, sorted, summary, toggle } from "./filter.2.js";
import { arrange, best, countText, FINGER, ICON, iconPlace, NEAR, spaced, whereText } from "./places.1.js";
import { estimate, haystack, placeNote, season, seasonCredit, words } from "./trail.1.js";

const FILES = "https://lzyjffhxkwlbhahsqzko.supabase.co/storage/v1/object/public/maps";
const PLANET = { osm: `${FILES}/planet/osm-2026-10-27.pmtiles`, landcover: `${FILES}/planet/landcover-2026-11-02.pmtiles` };
const here = new URL(".", import.meta.url).href;
const $ = (id) => document.getElementById(id);
const get = async (p) => { const r = await fetch(p, { cache: "no-cache" }); if (!r.ok) throw new Error(`${p}: ${r.status}`); return r.json(); };

const israel = Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Jerusalem";
const miles = !israel && /^en-(US|GB)$/.test(navigator.language);
const dist = (m) => { const v = m / (miles ? 1609.344 : 1000); return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${miles ? "mi" : "km"}`; };
/** A trail's length, to one decimal as in the app: rounder, it could read as outside its filter band. */
const far = (m) => `${(m / (miles ? 1609.344 : 1000)).toFixed(1)} ${miles ? "mi" : "km"}`;
const time = (min) => min < 60 ? `${Math.max(5, Math.round(min / 5) * 5)} min` : `${Math.floor(Math.round(min / 10) / 6)} h ${Math.round(min / 10) % 6 * 10 || ""}${Math.round(min / 10) % 6 ? " min" : ""}`.trim();

const tap = matchMedia("(pointer: coarse)").matches ? "Tap" : "Click";
let toastTimer;
function toast(text, stay) {
  clearTimeout(toastTimer);
  $("toast").textContent = text; $("toast").hidden = !text;
  if (text && !stay) toastTimer = setTimeout(() => { $("toast").hidden = true; }, 6000);
}

// ---- map files: a region's own file where it covers a tile, else the planet

const open = new Map();
const file = (url) => open.get(url) ?? open.set(url, new PMTiles(url)).get(url);
const regions = fetch(`${FILES}/regions/regions.json`).then((r) => r.ok ? r.json() : { regions: [] }).then((d) => d.regions).catch(() => []);
const part = (r, kind) => r.parts.find((p) => p.kind === kind)?.url;
const lon = (x, z) => x / 2 ** z * 360 - 180;
const lat = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / 2 ** z))) * 180 / Math.PI;

function inPolygons(x, y, polys) {
  return polys.some((rings) => rings.reduce((on, r) => {
    for (let i = 0, j = r.length - 1; i < r.length; j = i++)
      if ((r[i][1] > y) !== (r[j][1] > y) && x < (r[j][0] - r[i][0]) * (y - r[i][1]) / (r[j][1] - r[i][1]) + r[i][0]) on = !on;
    return on;
  }, false));
}
const borders = new Map();
function border(r) {
  if (!borders.has(r.id)) borders.set(r.id, fetch(r.boundary).then((x) => x.json()).then((b) => {
    const g = b.geometry ?? b; return g.type === "Polygon" ? [g.coordinates] : g.coordinates;
  }).catch(() => []));
  return borders.get(r.id);
}
async function regionOf(z, x, y) {
  if (z < 8) return null;
  const w = lon(x, z), e = lon(x + 1, z), n = lat(y, z), s = lat(y + 1, z);
  for (const r of await regions) {
    const b = r.bbox;
    if (w < b[0] || e > b[2] || s < b[1] || n > b[3] || !part(r, "map")) continue;
    const polys = await border(r);
    if ([[w, n], [e, n], [w, s], [e, s], [(w + e) / 2, (n + s) / 2]].every(([a, c]) => inPolygons(a, c, polys))) return r;
  }
  return null;
}

/** A map tile: the region's own file first, then the planet. */
async function osmTile(z, x, y, signal) {
  const r = await regionOf(z, x, y);
  const data = r ? await file(part(r, "map")).tile(z, x, y, signal).catch((e) => { if (signal?.aborted) throw e; return null; }) : null;
  return data ?? file(PLANET.osm).tile(z, x, y, signal);
}

maplibregl.addProtocol("og", async ({ url }, stop) => {
  const [kind, z, x, y] = url.slice(5).split("/").map((v, i) => i ? +v : v);
  let data = null;
  if (kind === "osm") data = await osmTile(z, x, y, stop.signal);
  else if (PLANET[kind]) data = await file(PLANET[kind]).tile(z, x, y, stop.signal);
  else {
    const r = (await regions).find((q) => q.id === kind);
    data = r ? await file(part(r, "terrain")).tile(z, x, y, stop.signal) : null;
    if (!data) throw Object.assign(new Error("no height here"), { status: 404 });
  }
  return { data: data ?? new ArrayBuffer(0) };
});

// ---- the plan: points and whole trails, in order

let items = [];           // {p:[lat,lon]} or {t:trail, rev}
let past = [];            // earlier `items`, for Undo
const legs = new Map();   // "from>to" -> result
let trails = [], lines = {}, roads = null, limits = null, map, pins = [], picked = null, place = null, placePin = null;

const line = (i) => i.rev ? i.t.line.toReversed() : i.t.line;
const first = (i) => i.p ?? line(i)[0], last = (i) => i.p ?? line(i).at(-1);
const legKey = (a, b) => `${last(a)}>${first(b)}`;

const WHY = {
  outside: "Drawing a route works only in Israel for now. Elsewhere, pick one of our trails.",
  no_route_area: "The planner does not draw routes in that area.",
  no_road: "No road near that spot. Try closer to a road or track.",
  no_way: "No road joins those two points. Try another spot.",
  too_far: "Those points are too far apart. Add one in between, under 90 km away.",
  net: "The roads did not load. Check your connection and try again.",
};

function loadRoads() {
  return (roads ??= Promise.all([limitsReady, regions]).then(([l, all]) => {
    const r = all.find((q) => q.id === "israel");
    if (!l || !r || !part(r, "ways")) throw new Error("no road file");
    return new Roads(file(part(r, "ways")), l);
  }).catch((e) => { roads = null; throw e; }));
}

/** Moves a clicked point onto the nearest road, or says why not. */
async function onRoad(p) {
  if (!inService(p)) return { error: "outside" };
  const g = await loadRoads();
  if (limits.noRoute.has(p)) return { error: "no_route_area" };
  await g.load([p], 2500);
  const s = g.snap(p);
  return s ? { p: s.p.map((v) => +v.toFixed(5)) } : { error: "no_road" };
}

async function work(next) {
  const g = await loadRoads();
  for (let i = 1; i < next.length; i++) {
    const k = legKey(next[i - 1], next[i]);
    if (legs.has(k)) continue;
    const a = last(next[i - 1]), b = first(next[i]);
    const r = metres(a, b) < 1 ? { line: [a, b], m: 0, dirtM: 0, closedM: 0, zoneM: 0, minutes: 0 } : await g.leg(a, b);
    if (r.error) return r.error;
    legs.set(k, r);
  }
  return null;
}

// One change at a time: a second click waits for the first.
let queue = Promise.resolve();
function change(make) {
  queue = queue.then(async () => {
    const wait = setTimeout(() => toast("Finding the way…", true), 250);
    let why = null;
    try {
      const next = await make();
      if (next?.error) why = next.error;
      else if (next && !(why = await work(next))) { past.push(items); items = next; if (items.length) listing = false; }
    } catch (e) { console.error(e); why = "net"; }
    clearTimeout(wait);
    toast(why ? WHY[why] : "");
    show();
  });
  return queue;
}
const withPoint = (p, put) => change(async () => { const s = await onRoad(p); return s.error ? s : put(s.p); });

const addPoint = (p) => withPoint(p, (q) => [...items, { p: q }]);
const movePoint = (it, p) => withPoint(p, (q) => items.map((x) => x === it ? { p: q } : x));
const insertPoint = (leg, p) => withPoint(p, (q) => [...items.slice(0, leg), { p: q }, ...items.slice(leg)]);
const remove = (it) => change(() => items.filter((x) => x !== it));
const reverse = () => change(() => items.toReversed().map((i) => i.p ? i : { t: i.t, rev: !i.rev }));
function addTrail(t) {
  return change(() => {
    const end = items.length ? last(items.at(-1)) : null;
    const rev = !!end && metres(end, t.line.at(-1)) < metres(end, t.line[0]);
    return [...items, { t, rev }];
  });
}

function whole() {
  const sum = { line: [], m: 0, dirtM: 0, closedM: 0, zoneM: 0, minutes: 0, parts: [] };
  const put = (l, kind, i, dirt) => { sum.line.push(...l); sum.parts.push({ l, kind, i, dirt: +dirt }); };
  items.forEach((it, i) => {
    if (i) {
      const r = legs.get(legKey(items[i - 1], it));
      for (const p of r.parts ?? [{ dirt: false, line: r.line }]) put(p.line, "leg", i, p.dirt);
      for (const k of ["m", "dirtM", "closedM", "zoneM", "minutes"]) sum[k] += r[k];
    }
    if (it.t) {
      put(line(it), "trail", i, true);
      sum.m += it.t.m; sum.dirtM += it.t.m; sum.minutes += it.t.min ?? it.t.m / 1000 * 3; sum.zoneM += it.t.zoneM;
    }
  });
  sum.line = sum.line.filter((p, i) => !i || p[0] !== sum.line[i - 1][0] || p[1] !== sum.line[i - 1][1]);
  return sum;
}

// ---- trails

async function withLine(t) {
  if (t.line) return t;
  const cc = t.cc.toLowerCase();
  const all = await (lines[cc] ??= get(`data/lines-${cc}.json`).catch((e) => { delete lines[cc]; throw e; }));
  t.line = decode(all[t.id]);
  if (t.cc === "IL") {
    const l = await limitsReady;
    t.zoneM = 0;
    if (l) for (let i = 1; i < t.line.length; i++) if (l.zones.crosses([t.line[i - 1], t.line[i]])) t.zoneM += metres(t.line[i - 1], t.line[i]);
  } else t.zoneM = 0;
  return t;
}

/** The whole line with its heights, read when a trail is opened. `up` is there
 * only for a trail the app draws a chart for. */
function withHeights(t) {
  if (t.up == null) return Promise.resolve(null);
  return (t.heights ??= get(`data/heights/${t.id}.json`).then((f) => {
    const all = unpack(f), p = all && profile(all.line, all.ele);
    return (t.high = p ? { ...all, p } : null);
  }).catch((e) => { console.warn("heights", e); t.heights = null; return null; }));
}

// The open trail's chart: what it is of, and how to take it away.
let charted = null;
const say = units(miles);
function showHeights() {
  if (charted && charted.t !== picked) { charted.stop?.(); charted = null; set("spot", []); }
  // Its room is kept while the heights load, so the panel and map do not jump.
  const on = !!picked && picked.up != null && picked.high !== null;
  $("heights").hidden = !on; $("trail").classList.toggle("tall", on);
  if (!on || charted) return;
  const t = picked;
  charted = { t }; $("h-read").replaceChildren(); $("h-text").textContent = "";
  withHeights(t).then((high) => {
    if (charted?.t !== t) return;
    if (!high) { charted = null; $("heights").hidden = true; $("trail").classList.remove("tall"); return; }
    const { p, line: l } = high;
    set("picked", [feature({ type: "LineString", coordinates: coords(l) })]); // the line the heights belong to
    $("h-text").textContent = `From ${say.heightText(p.low)} to ${say.heightText(p.high)} over ${say.farText(p.length)}. Steepest ${gradeText(p.steepest)}.`;
    const stat = (value, name, grade) => {
      const s = document.createElement("span"), b = document.createElement("b");
      b.textContent = value; if (grade != null) b.className = `i${band(grade)}`;
      s.append(b, ` ${name}`); return s;
    };
    const read = (d, q) => {
      $("h-read").replaceChildren(...q
        ? [stat(say.farText(d), ""), stat(say.heightText(q.h), ""), stat(gradeText(q.grade), q.grade >= 0 ? "up" : "down", q.grade)]
        : [stat(gradeText(p.steepest), "steepest", p.steepest), stat(say.heightText(p.low), "low"), stat(say.heightText(p.high), "high")]);
      set("spot", q ? [feature({ type: "Point", coordinates: coords([pointAt(p, l, d)])[0] })] : []);
    };
    read(null, null);
    charted.stop = chart($("h-chart"), p, miles, read).stop;
  });
}

// ---- places: near the open trail, and the map's own icons

// The list of places near the open trail, the one chosen in it, their icons on
// the map, and whether the visitor has moved the map since the list opened.
let nearOpen = false, chosen = null, nearPins = [], wandered = false;

/** The trail's places in driving order, read when it is opened. A failed read shows nothing, as in the app. */
function placesNear(t) {
  if (!t.pl) return Promise.resolve([]);
  return (t.near ??= Promise.all([get(`data/places/${t.id}.json`), withHeights(t), limitsReady])
    .then(([rows, high, l]) => (t.places = arrange(rows, high?.line ?? t.line, l?.zones)))
    .catch((e) => { console.warn("places", e); t.near = null; return []; }));
}

/** The map's own badge, so the card carries the icon that was clicked. The map
 * has none for an arch, a spring or a cave: those three are drawn here, alike. */
const OWN = {
  arch: ["#215A43", "M9 24V17a8 8 0 0 1 16 0v7h-4.5v-6.500a3.500 3.500 0 0 0-7 0V24z"],
  spring: ["#1F6C9E", "M17 8c3.500 4.500 5.500 7 5.500 10a5.500 5.500 0 0 1-11 0c0-3 2-5.500 5.500-10z"],
  cave: ["#215A43", "M7.500 24 14 10.500l3 4.500 2-2.500L26.500 24H21a4 4 0 0 0-8 0z"],
};
const SAME = { history: "historic" };
const badges = new Map();
function badge(kind) {
  if (badges.has(kind)) return badges.get(kind);
  const own = OWN[kind];
  let url = "";
  if (own) url = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 34 34"><circle cx="17" cy="17" r="16" fill="${own[0]}" stroke="#fff" stroke-width="2"/><path fill="#fff" d="${own[1]}"/></svg>`)}`;
  else {
    const i = map.getImage(`base:offroad-${SAME[kind] ?? kind}-day`)?.data;
    if (i) {
      const c = document.createElement("canvas"); c.width = i.width; c.height = i.height;
      c.getContext("2d").putImageData(new ImageData(new Uint8ClampedArray(i.data), i.width, i.height), 0, 0);
      url = c.toDataURL();
    }
  }
  if (url) badges.set(kind, url);
  return url;
}
function badgeImage(kind) { const i = document.createElement("img"); i.className = "badge"; i.alt = ""; i.src = badge(kind); return i; }

/** The trail's row, its list and its icons on the map. */
function showNear() {
  const t = picked, all = t?.places ?? [];
  $("near-open").hidden = !t?.pl || (!!t.places && !all.length);
  if (t?.pl && !t.places) placesNear(t).then((l) => {
    if (picked !== t) return;
    if (l.length) showNear(); else $("near-open").hidden = true;
  });
  if ($("near-open").dataset.of !== `${t?.id}${all.length}`) {
    $("near-open").dataset.of = `${t?.id}${all.length}`;
    $("near-count").textContent = all.length ? countText(all.length) : "";
    $("near-kinds").replaceChildren(...[...new Set(all.map((q) => q.kind))].slice(0, 3).map(badgeImage));
    $("nears").replaceChildren(...all.map((q) => {
      const li = document.createElement("li"), b = document.createElement("button"), w = document.createElement("span");
      for (const [tag, text] of [["b", q.name], ["span", NEAR[q.kind]], ["span", whereText(q, miles)]]) { const e = document.createElement(tag); e.textContent = text; e.dir = "auto"; w.append(e); }
      b.type = "button"; b.append(badgeImage(q.kind), w); b.onclick = () => choose(q, true);
      li.append(b); q.row = b;
      return li;
    }));
  }
  for (const q of all) q === chosen ? q.row.setAttribute("aria-current", "true") : q.row.removeAttribute("aria-current");
  drawNear();
}
function drawNear() {
  for (const m of nearPins) m.remove();
  nearPins = [];
  if (!picked?.places?.length) return;
  const c = map.getCenter(), perPx = 40075016.7 * Math.cos(c.lat * Math.PI / 180) / (512 * 2 ** map.getZoom());
  for (const q of spaced(picked.places, perPx * 38, chosen)) {
    // The list says the same to a keyboard and a screen reader.
    const el = document.createElement("div"); el.className = q === chosen ? "spot on" : "spot"; el.setAttribute("aria-hidden", "true");
    el.append(badgeImage(q.kind));
    el.addEventListener("click", (e) => { e.stopPropagation(); choose(q); });
    const m = new maplibregl.Marker({ element: el }).setLngLat([q.p[1], q.p[0]]).addTo(map);
    el.removeAttribute("aria-label"); el.removeAttribute("role"); el.removeAttribute("tabindex");
    nearPins.push(m);
  }
}
/** A place near the trail, from the list (the map goes there) or from its icon on the map. */
function choose(q, go) {
  if (!nearOpen) { nearOpen = true; wandered = false; }
  place = null; chosen = q;
  show(); map.resize();
  if (!go) q.row.scrollIntoView({ block: "nearest" });
  // The list may have taken the part of the map the icon was on.
  const v = view(), off = q.p[0] < v.s || q.p[0] > v.n || q.p[1] < v.w || q.p[1] > v.e;
  if (go || off) fit([q.p], go ? Math.max(14, map.getZoom()) : map.getZoom());
}
function openNear() { nearOpen = true; wandered = false; $("near-rows").scrollTop = 0; show(); map.resize(); $("near-title").focus({ preventScroll: true }); }
/** Back to the trail, and to the whole of it if a place was shown and the map is as we left it. */
function closeNear() {
  const back = chosen && !wandered; nearOpen = false; chosen = null;
  show(); map.resize();
  if (back) fit(picked.line);
  $("near-open").focus({ preventScroll: true });
}

/** The place icon the map drew nearest the click. */
function iconAt({ x, y }) {
  if (!map.getLayer("offroad-places")) return null;
  return best(map.queryRenderedFeatures([[x - FINGER, y - FINGER], [x + FINGER, y + FINGER]], { layers: ["offroad-places"] }).flatMap((f) => {
    const w = f.geometry.type === "Point" && iconPlace(f.properties);
    if (!w) return [];
    const at = map.project(f.geometry.coordinates);
    return [{ ...w, p: [f.geometry.coordinates[1], f.geometry.coordinates[0]], off: Math.hypot(at.x - x, at.y - y) }];
  }));
}
/** Says what an icon is. The trail, list or route under the card stays as it was. */
function openIcon(i) {
  place = { p: i.p, name: i.title, where: i.detail, icon: i.kind };
  show(); map.resize();
  const at = map.project([i.p[1], i.p[0]]), box = $("map"); // the card may have covered it
  if (at.y > box.clientHeight - 24 || at.x > box.clientWidth) fit([i.p], map.getZoom());
  $("place-name").focus({ preventScroll: true });
}

const level = (t) => t.d && t.d[0].toUpperCase() + t.d.slice(1);
const facts = (...parts) => parts.filter(Boolean).join(" · ");
const height = (m) => `${Math.round(miles ? m * 3.28084 : m)} ${miles ? "ft" : "m"}`;
const COUNTRY = { US: "USA", AU: "Australia", EU: "Europe", MX: "Mexico", XS: "South America" };

async function pick(t, fly) {
  try { await withLine(t); } catch { toast("That trail did not load. Try again."); return; }
  if (listing && !picked && !place) { left = { center: map.getCenter(), zoom: map.getZoom(), top: $("rows").scrollTop, id: t.id }; moved = false; }
  picked = t; place = null; nearOpen = false; chosen = null;
  show();
  if (fly) fit(t.line);
}

function fit(l, maxZoom = 14) {
  map.resize(); // the panel may just have changed the map's height
  const b = new maplibregl.LngLatBounds();
  for (const p of l) b.extend([p[1], p[0]]);
  const wide = innerWidth >= 760;
  // Far away, jump: flying there would load map all the way.
  const c = map.getCenter(), near = metres([c.lat, c.lng], l[0]) < 300000;
  map.fitBounds(b, { padding: { top: wide ? 70 : 120, bottom: wide ? 100 : 60, right: 80, left: wide ? 400 : 40 }, maxZoom, animate: near && !matchMedia("(prefers-reduced-motion: reduce)").matches });
}

// Places come from Photon (komoot's free search over OpenStreetMap). Only what
// is typed and roughly where the map is (to 0.1 degree) go there.
let turn = 0, searchTimer;
function rowsFor(list) {
  const box = $("found");
  box.replaceChildren(...list.map((r) => {
    const li = document.createElement("li");
    if (!r.go) { li.className = "none"; li.textContent = r.name; return li; }
    const b = document.createElement("button"), n = document.createElement("b"), s = document.createElement("span");
    b.type = "button"; n.textContent = r.name; s.textContent = r.sub; b.append(n, s); li.append(b);
    b.onclick = () => { closeSearch(); $("find").value = r.name; $("find").blur(); r.go(); };
    return li;
  }));
  box.hidden = !list.length;
}
function closeSearch() { turn++; clearTimeout(searchTimer); $("found").hidden = true; }
function goTo(p, name, where, box) {
  picked = null; left = null; nearOpen = false; chosen = null; place = { p, name, where };
  if (box) fit([[box[1], box[0]], [box[3], box[2]]]);
  else { const c = map.getCenter(); (metres([c.lat, c.lng], p) < 300000 ? map.easeTo : map.jumpTo).call(map, { center: [p[1], p[0]], zoom: 13 }); }
  show();
}
function search() {
  const q = $("find").value.trim(), me = ++turn;
  clearTimeout(searchTimer);
  if (q.length < 2) { rowsFor([]); return; }
  const at = /^(-?\d{1,2}(?:\.\d+)?)[,\s]+(-?\d{1,3}(?:\.\d+)?)$/.exec(q);
  if (at && Math.abs(at[1]) <= 85 && Math.abs(at[2]) <= 180) { rowsFor([{ name: q, sub: "Coordinates", go: () => goTo([+at[1], +at[2]], q, "Coordinates") }]); return; }
  const asked = words(q);
  const named = trails.filter((t) => asked.length && asked.every((w) => (t.hay ??= haystack(t.name, t.area, COUNTRY[t.cc])).includes(w)));
  // As in the app, a search looks in what the filter leaves. What it left out is said, with the way to it.
  const fits = named.filter((t) => admits(filter, t)), out = named.length - fits.length;
  const ours = fits.slice(0, 4)
    .map((t) => ({ name: t.name, sub: facts("Our trail", level(t), far(t.m), t.area), go: () => { place = null; pick(t, true); } }));
  if (out) ours.push({ name: "Clear filters", sub: `They hide ${out} ${out === 1 ? "trail" : "trails"} with this name`, go: () => { $("find").value = q; apply(ANY, true); search(); } });
  rowsFor([...ours, { name: "Looking for places…" }]);
  searchTimer = setTimeout(async () => {
    let more;
    try {
      const c = map.getCenter();
      const r = await fetch(`https://photon.komoot.io/api/?${new URLSearchParams({ q, limit: 6, lang: "en", lat: c.lat.toFixed(1), lon: c.lng.toFixed(1), zoom: 6, location_bias_scale: 0.9 })}`, { signal: AbortSignal.timeout(8000) });
      if (!r.ok) throw new Error(r.status);
      const seen = new Set();
      // A town near the map comes before a bigger one abroad; a nearby street does not.
      const local = (f) => f.properties.osm_key !== "highway" && c.distanceTo({ lng: f.geometry.coordinates[0], lat: f.geometry.coordinates[1] }) < 3e5 ? 0 : 1;
      more = (await r.json()).features.sort((a, b) => local(a) - local(b)).flatMap((f) => {
        const p = f.properties, name = p.name ?? [p.street, p.housenumber].filter(Boolean).join(" ");
        const sub = [...new Set([p.city, p.state, p.country])].filter((x) => x && x !== name).join(", "), k = `${name}|${sub}`;
        if (!name || seen.has(k)) return [];
        seen.add(k);
        const e = p.extent;
        return [{ name, sub, go: () => goTo([f.geometry.coordinates[1], f.geometry.coordinates[0]], name, sub, e && [e[0], e[3], e[2], e[1]]) }];
      });
      if (!more.length && !ours.length) more = [{ name: "Nothing found. Try another spelling." }];
    } catch { more = [{ name: "Place search did not answer. Try again." }]; }
    if (me === turn) rowsFor([...ours, ...more]);
  }, 350);
}

// ---- the list: the trails on the map now, filtered and in order

let filter = ANY, order = "nearest", listing = false;
let inView = [], listed = [];  // trails on the map; ids in the list, in order
let left = null, moved = false; // the list and map as they were when a trail was opened, and whether the visitor has moved the map since
let held = false, finger = false, scrolled = 0, later; // reasons to leave the list alone for a moment
const loaded = new Set(), lineIds = new Set(); // countries whose lines are in; trails whose line is drawn
const PAGE = 60; // rows made at a time

/** The part of the map the panel leaves open: its edges and its middle, [lat, lon]. */
function view() {
  const box = $("map"), x = innerWidth >= 760 ? $("panel").getBoundingClientRect().right - box.getBoundingClientRect().left : 0;
  const at = (a, b) => map.unproject([a, b]), w = box.clientWidth, h = box.clientHeight;
  const sw = at(x, h), ne = at(w, 0), mid = at((x + w) / 2, h / 2);
  return { w: sw.lng, s: sw.lat, e: ne.lng, n: ne.lat, mid: [mid.lat, mid.wrap().lng] };
}

/** The dots and lines the filter leaves. Every other list here reads the same two. */
function drawTrails() {
  const on = trails.filter((t) => admits(filter, t));
  set("trails", on.map((t) => feature({ type: "Point", coordinates: [t.at[1], t.at[0]] }, { id: t.id })));
  drawLines(on);
}
function drawLines(on = trails.filter((t) => admits(filter, t))) {
  const l = on.filter((t) => t.line && loaded.has(t.cc));
  lineIds.clear(); for (const t of l) lineIds.add(t.id);
  set("lines", l.map((t) => feature({ type: "LineString", coordinates: coords(t.line) }, { id: t.id })));
}

/** Counts what is on the map and brings the list level with it. `top`: a new
 * order or filter starts from the top; a moved map keeps the reader's row. */
function refresh(top = false) {
  if (held || !started) return;
  const v = view(), lines = map.getZoom() >= 7; // where the line layer starts
  inView = trails.filter((t) => admits(filter, t) && (dotIn(t.at, v) || (lines && lineIds.has(t.id) && lineIn(t.line, v))));
  showFilter();
  if (!listing || picked || place) return;
  clearTimeout(later);
  if (!top && (finger || performance.now() - scrolled < 250)) { later = setTimeout(refresh, 250); return; }
  const next = sorted(inView, order, v.mid, (t) => lineIds.has(t.id)), ids = next.map((t) => t.id);
  const n = next.length, say = n ? `${n} on the map${order === "nearest" && n > 1 ? ", nearest to its middle first" : ""}` : "No trails on the map";
  if ($("l-count").textContent !== say) $("l-count").textContent = say;
  showNone(!n);
  if (top || ids.join() !== listed.join()) fill(next, ids, top);
}

function fill(next, ids, top) {
  const box = $("rows"), ul = $("trails"), focus = ul.contains(document.activeElement) ? document.activeElement : null;
  const row = top || box.scrollTop < 4 ? null : [...ul.children].find((li) => li.offsetTop + li.offsetHeight > box.scrollTop);
  const id = row && keepPlace(listed, ids, row.dataset.id), gap = row ? row.offsetTop - box.scrollTop : 0;
  listed = ids;
  ul.replaceChildren(...next.slice(0, Math.max(PAGE, ids.indexOf(id) + PAGE)).map(rowOf));
  box.scrollTop = id ? byId.get(id).row.offsetTop - gap : 0;
  if (focus) (focus.isConnected ? focus : $("list-title")).focus({ preventScroll: true });
}
function more() {
  const box = $("rows"), ul = $("trails"), n = ul.children.length;
  if (n < listed.length && box.scrollHeight - box.scrollTop - box.clientHeight < 800) ul.append(...listed.slice(n, n + PAGE).map((id) => rowOf(byId.get(id))));
}
const byId = new Map();
/** A trail as Explore shows it in the app (PublicPlanTile): its picture, made by
 * ape-brain's planner_thumbs.py, then name, area, season, length and level. */
function rowOf(t) {
  if (t.row) return t.row;
  const li = t.row = document.createElement("li"), b = document.createElement("button");
  const put = (tag, text, name) => { const e = document.createElement(tag); if (text) e.textContent = text; if (name) e.className = name; b.append(e); return e; };
  li.dataset.id = t.id; b.type = "button";
  const img = put("img"); img.alt = ""; img.width = 400; img.height = 240; img.loading = "lazy"; img.decoding = "async";
  img.onerror = () => sketch(t, img);
  img.src = `data/thumbs/${t.id}.webp`;
  put("b", t.name);
  if (t.area) put("span", t.area);
  const s = season(t.s, t.src);
  if (s?.closed) put("span", s.text, "shut");
  put("span", facts(far(t.m), level(t)), "size");
  b.onclick = () => pick(t, true).then(() => { if (picked === t) $("trail-name").focus({ preventScroll: true }); });
  li.append(b);
  return li;
}
/** No picture yet (a new trail): its line on a plain plate. */
async function sketch(t, img) {
  img.onerror = null;
  try { await withLine(t); } catch { return; }
  const k = Math.cos(t.at[0] * Math.PI / 180), xy = t.line.map(([y, x]) => [x * k, -y]);
  const [xs, ys] = [0, 1].map((i) => xy.map((p) => p[i])), [x0, y0] = [Math.min(...xs), Math.min(...ys)];
  const w = Math.max(...xs) - x0, h = Math.max(...ys) - y0, z = Math.min(168 / (w || 1e-6), 92 / (h || 1e-6));
  const d = xy.map(([x, y]) => `${(100 + (x - x0 - w / 2) * z).toFixed(1)},${(60 + (y - y0 - h / 2) * z).toFixed(1)}`).join(" ");
  img.src = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="240" viewBox="0 0 200 120"><polyline points="${d}" fill="none" stroke="#D8452A" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/></svg>`)}`;
}

function showNone(none) {
  $("trails").hidden = none; $("none").hidden = !none;
  if (!none) return;
  const on = count(filter) > 0;
  // The app's words when a filter leaves nothing.
  const [title, text] = !trails.length ? ["Our trails did not load", "Reload the page to see them."]
    : on ? ["No routes match", "Try a longer length or another difficulty."] : ["No trails here", "Move the map, or go to the nearest ones."];
  $("none-title").textContent = title; $("none-text").textContent = text;
  $("none-clear").hidden = !on; $("none-near").hidden = !trails.some((t) => admits(filter, t));
}

/** What is on, over the map, with its way out. */
function showFilter() {
  const n = count(filter), none = !inView.length;
  $("filtered").hidden = !n; $("l-filter").textContent = n ? `Filter · ${n}` : "Filter";
  const said = listing && !picked && !place; // the open list says it, with more room
  $("f-none").hidden = !none || said; $("f-on").textContent = summary(filter, miles) + (none && !said ? "" : `\u00a0·\u00a0${inView.length}`);
}

function openList() { listing = true; left = null; show(); map.resize(); refresh(true); $("list-title").focus({ preventScroll: true }); }
function closeList() { listing = false; show(); map.resize(); refresh(); (items.length ? $("undo") : $("browse")).focus({ preventScroll: true }); }
/** Closes a trail or place. An icon's card goes back to what it was opened over. From the list, back to the list: the same rows, and
 * the map as it was unless the visitor has moved it since. */
function closeCard() {
  if (place && picked) { place = null; show(); map.resize(); $(nearOpen ? "near-title" : "trail-name").focus({ preventScroll: true }); return; }
  const was = left; picked = null; place = null; left = null; nearOpen = false; chosen = null;
  if (!listing) { show(); return; }
  held = true; show(); map.resize();
  if (was) { $("rows").scrollTop = was.top; if (!moved) map.jumpTo({ center: was.center, zoom: was.zoom }); }
  held = false; scrolled = 0; refresh();
  ((was && byId.get(was.id).row?.querySelector("button")) || $("list-title")).focus({ preventScroll: true });
}

/** Sets the filter. As in the app, when that leaves nothing on the map, the map
 * goes to the nearest that fit; not over a route being drawn. */
function apply(f, stay) {
  filter = f; drawTrails();
  if (picked && !admits(f, picked)) { moved = true; place = null; closeCard(); }
  refresh(true);
  if (!stay && !inView.length && !items.length && !picked && !place && goNearest()) toast("No trails like that near here. These are the closest to Moab, Utah.");
}
/** Brings the trails nearest `p` into view, or Moab's when `p` is unknown or has
 * none in reach. Says whether it was Moab's. */
function goNearest(p = view().mid, zoom = map.getZoom()) {
  const { near, moab } = nearestTo(trails.filter((t) => admits(filter, t)), p);
  if (!near.length) return false;
  held = true; // the list waits for the map to arrive
  if (moab) fit([MOAB, ...near], OPEN_ZOOM); else fit([p, ...near], zoom);
  const there = () => { held = false; refresh(true); };
  if (map.isMoving()) map.once("moveend", there); else there();
  return moab;
}

/** The visitor's place, asked for only on a tap. Rejects with why not: "off" or
 * "lost". Some browsers never answer when the question is waved away. */
const whereAmI = () => new Promise((ok, no) => {
  if (!navigator.geolocation) { no("lost"); return; }
  setTimeout(no, 20000, "lost");
  navigator.geolocation.getCurrentPosition(({ coords: c }) => ok([c.latitude, c.longitude]), (e) => no(e.code === 1 ? "off" : "lost"), { maximumAge: 600000, timeout: 15000 });
});
const NO_PLACE = {
  off: "Location is off for this site, so we can’t find trails near you.",
  lost: "We couldn’t find your location.",
};
/** "Show the nearest": to the visitor, not to the middle of the map. */
async function showNearest() {
  const b = $("none-near"), words = b.textContent, from = map.getCenter().toString();
  b.disabled = true; b.textContent = "Finding you…";
  let p = null, why = "";
  try { p = await whereAmI(); } catch (e) { why = NO_PLACE[e]; }
  b.disabled = false; b.textContent = words;
  // They went on without us: leave the map where they put it.
  if (!listing || picked || place || map.getCenter().toString() !== from) return;
  if (goNearest(p, OPEN_ZOOM)) toast(`${why || "We have no trails near you yet."} Here are trails around Moab, Utah.`);
}

// The filter sheet: nothing changes until "Show trails".
let draft = ANY;
function pills(box, all) {
  box.replaceChildren(...all.map(([label, on, go]) => {
    const b = document.createElement("button");
    b.type = "button"; b.textContent = label; b.setAttribute("aria-pressed", on);
    b.onclick = () => { go(); drawSheet(); [...box.children].find((x) => x.textContent === label).focus(); };
    return b;
  }));
}
function drawSheet() {
  const unit = miles ? "mi" : "km";
  pills($("f-length"), [["Any", !draft.band, () => { draft = { ...draft, band: null }; }],
    ...BANDS.map((b) => [(b.short ?? b)[unit], draft.band === b.id, () => { draft = { ...draft, band: b.id }; }])]);
  pills($("f-level"), [["Any", !draft.levels.length, () => { draft = { ...draft, levels: [] }; }],
    ...LEVELS.map(([id, name]) => [name, draft.levels.includes(id), () => { draft = { ...draft, levels: toggle(draft.levels, id) }; }])]);
  $("f-clear").hidden = !count(draft);
}
function openFilter() { draft = filter; drawSheet(); $("filter").showModal(); }
/** One tap, and the keyboard is not left on a button that is gone. */
function clearFilter() { apply(ANY); (listing && !picked && !place ? $("l-filter") : $("browse")).focus({ preventScroll: true }); }

// ---- to the phone

/** What to do with the saved file. The phone's share menu is no use here: Safari
 * hides apps that open files, and the Android app takes opened files only. */
const openIt = /Android/i.test(navigator.userAgent)
  ? "Saved. Open the file from your downloads and choose Dirt."
  : "Saved. Open the Files app, tap the route, then Share, then Dirt.";
/** On a computer: a code the phone's camera reads. The link is never sent anywhere. */
function showCode(link, next) {
  const m = qr(link), c = $("code"), g = c.getContext("2d");
  c.hidden = !m;
  if (m) {
    const n = m.length + 8, s = Math.max(3, Math.floor(528 / n));
    c.width = c.height = n * s; g.fillStyle = "#fff"; g.fillRect(0, 0, c.width, c.height); g.fillStyle = "#000";
    m.forEach((row, y) => row.forEach((on, x) => { if (on) g.fillRect((x + 4) * s, (y + 4) * s, s, s); }));
  }
  $("phone-next").textContent = next;
  $("phone-copy").textContent = "Copy the link instead";
  $("phone-copy").onclick = async () => { try { await navigator.clipboard.writeText(link); $("phone-copy").textContent = "Copied"; } catch { $("phone-copy").textContent = "Copy it from the address bar"; } };
  $("phone").showModal();
}

// ---- files

function save(name, text) {
  const a = document.createElement("a"), u = URL.createObjectURL(new Blob([text], { type: "application/gpx+xml" }));
  a.href = u; a.download = `${name.replace(/[^\p{L}\p{N} ._-]+/gu, " ").replace(/\s+/g, " ").trim() || "route"}.gpx`;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 10000);
}
const CREDIT = { AU: "Trail data © OpenStreetMap contributors; Victoria: State of Victoria (DEECA), CC BY 4.0" };

// ---- drawing

const coords = (l) => l.map((p) => [p[1], p[0]]);
const feature = (geometry, properties = {}) => ({ type: "Feature", geometry, properties });
const set = (id, features) => map.getSource(id)?.setData({ type: "FeatureCollection", features });

function show() {
  const r = whole(), on = items.length > 0;
  const card = !!picked || !!place, near = !!picked && !place && nearOpen, list = listing && !card;
  $("trail").hidden = !picked || !!place || near; $("place").hidden = !place; $("route").hidden = card || !on; $("start").hidden = card || on;
  $("list").hidden = !list; $("near").hidden = !near; $("sheet").hidden = list || near; $("panel").classList.toggle("listing", list);
  $("cta").hidden = card || list || r.line.length < 2;
  $("gpx").hidden = r.line.length < 2 || phone && !oneTap; // where a phone saves a file, the main button does it
  if (place) {
    $("place-name").textContent = place.name; $("place-where").textContent = place.where; $("place-where").hidden = !place.where;
    $("place-badge").hidden = !place.icon; if (place.icon) $("place-badge").src = badge(place.icon);
    const note = inService(place.p) && placeNote(place.p, limits);
    $("place-zone").hidden = note !== "zone"; $("place-closed").hidden = note !== "closed";
    $("place-add").hidden = !inService(place.p) || note === "closed"; $("place-add").textContent = on ? "Go here" : "Start here";
  }
  placePin?.remove(); placePin = place ? new maplibregl.Marker(place.icon ? { element: ring() } : { color: "#C97D00" }).setLngLat([place.p[1], place.p[0]]).addTo(map) : null;
  $("after").hidden = true;
  showNear();
  if (picked) {
    $("trail-name").textContent = picked.name;
    $("trail-facts").textContent = facts(level(picked), picked.area);
    $("t-km").textContent = far(picked.m);
    $("t-climb").parentElement.hidden = picked.up == null; $("t-climb").textContent = height(picked.up ?? 0);
    $("t-time").parentElement.hidden = !picked.min; $("t-time").textContent = `~${estimate(picked.min ?? 0)}`;
    const s = season(picked.s, picked.src);
    $("trail-season").hidden = !s; $("trail-season").classList.toggle("shut", !!s?.closed);
    $("t-season").textContent = s?.text ?? ""; $("t-season-by").textContent = s?.detail ?? "";
    $("t-credit").textContent = seasonCredit(picked.src);
    $("trail-zone").hidden = !picked.zoneM;
    $("trail-zone").textContent = "Crosses an army firing zone. Entry needs army coordination, weekends too.";
    $("trail-add").hidden = picked.cc !== "IL";
    $("trail-app").hidden = tap === "Click"; $("trail-send").hidden = tap !== "Click"; // the app is on the phone
    // The old path on purpose: no app version opens /dirt/plan/ yet.
    $("trail-app").href = `/offroad-gauges/plan/${picked.id}`;
  }
  $("r-km").textContent = dist(r.m);
  $("r-mix").hidden = !r.m;
  $("r-dirt").textContent = `Offroad ${dist(r.dirtM)}`;
  $("r-road").firstChild.data = `Road ${dist(r.m - r.dirtM)}`;
  $("r-time").textContent = r.m ? `about ${time(r.minutes)}` : "–";
  $("r-zone").hidden = !r.zoneM;
  $("r-zone").textContent = "Crosses an army firing zone. Entry needs army coordination, weekends too.";
  $("r-closed").hidden = !r.closedM;
  $("r-closed").textContent = "Part of this route is marked closed or private to motor vehicles. Check before you go.";
  $("r-hint").textContent = r.line.length < 2 ? `Now ${tap.toLowerCase()} where you want to go.` : `${tap} to go further. Drag the line or a point to change the way.`;
  $("undo").disabled = !past.length; $("back").hidden = !past.length; $("flip").disabled = r.line.length < 2;

  $("stops-title").textContent = `Points (${items.length})`;
  $("stops").replaceChildren(...items.map((it, i) => {
    const li = document.createElement("li"), s = document.createElement("span"), b = document.createElement("button");
    s.textContent = `${i + 1}. ${it.t ? it.t.name : i === 0 ? "Start" : i === items.length - 1 ? "End" : "On the way"}`;
    b.type = "button"; b.textContent = "Remove"; b.setAttribute("aria-label", `Remove point ${i + 1}`); b.onclick = () => remove(it);
    li.append(s, b); return li;
  }));

  set("route", r.parts.map((p) => feature({ type: "LineString", coordinates: coords(p.l) }, { i: p.i, kind: p.kind, dirt: p.dirt })));
  roadNumbers(r);
  set("picked", picked ? [feature({ type: "LineString", coordinates: coords(picked.high?.line ?? picked.line) })] : []);
  showHeights();

  for (const m of pins) m.remove();
  pins = [];
  items.forEach((it, i) => {
    if (it.t) return;
    const el = document.createElement("div"), via = i > 0 && i < items.length - 1;
    el.className = via ? "pin via" : "pin"; el.dataset.n = i === 0 ? "A" : "B";
    const m = new maplibregl.Marker({ element: el, draggable: true }).setLngLat([it.p[1], it.p[0]]).addTo(map);
    el.setAttribute("aria-label", i === 0 ? "Start" : via ? `Point ${i + 1}` : "End");
    el.addEventListener("click", (e) => e.stopPropagation());
    m.on("dragend", () => { const q = m.getLngLat(); movePoint(it, [q.lat, q.lng]); });
    pins.push(m);
  });

  const hash = items.length ? `#r=${items.map((i) => i.p ? i.p.map((v) => v.toFixed(5)).join(",") : `${i.rev ? "-" : "+"}${i.t.id}`).join(";")}` : "";
  if (started && location.hash !== hash) history.replaceState(null, "", location.pathname + location.search + hash);
}

/** Around the clicked icon, which stays in sight. */
function ring() { const e = document.createElement("div"); e.className = "ring"; return e; }

/** The numbers of the roads a route uses: on the line when zoomed out, and in words. */
let numbered = "";
async function roadNumbers(r) {
  const parts = r.parts.filter((p) => !p.dirt).map((p) => p.l), key = parts.map((l) => `${l[0]}${l.at(-1)}${l.length}`).join();
  if (key === numbered) return;
  numbered = key; set("numbers", []); $("r-roads").textContent = "";
  if (!parts.length) return;
  try {
    const all = await numbers(parts, osmTile);
    if (key !== numbered) return;
    set("numbers", all.map((n) => feature({ type: "Point", coordinates: [n.at[1], n.at[0]] }, { ref: n.ref, kind: n.kind })));
    const names = [...new Set(all.map((n) => n.ref))];
    $("r-roads").textContent = names.length ? ` · ${names.join(", ")}` : "";
  } catch (e) { console.warn("road numbers", e); numbered = ""; }
}

/** Pull the line somewhere else: a new point where it is dropped. */
function dragLine() {
  const box = (e) => [[e.point.x - 8, e.point.y - 8], [e.point.x + 8, e.point.y + 8]];
  const at = (e) => map.queryRenderedFeatures(box(e), { layers: ["route-line"] }).find((f) => f.properties.kind === "leg");
  map.on("mousemove", (e) => {
    if (e.originalEvent.buttons) return;
    $("map").classList.toggle("grab", !!at(e));
    $("map").classList.toggle("over", map.queryRenderedFeatures(box(e), { layers: ["trail-dots", "trail-lines"] }).length > 0 || (iconAt(e.point)?.off ?? 99) <= ICON);
  });
  const start = (e) => {
    if (e.points?.length > 1 || e.originalEvent.button || e.originalEvent.target !== map.getCanvas()) return;
    const f = at(e);
    if (!f) return;
    const from = e.point, i = f.properties.i, touch = e.type === "touchstart";
    let m = null;
    e.preventDefault(); // the map stays still
    const move = (v) => {
      if (!m && from.dist(v.point) < 6) return;
      if (!m) { const el = document.createElement("div"); el.className = "pin via"; m = new maplibregl.Marker({ element: el }).setLngLat(v.lngLat).addTo(map); }
      m.setLngLat(v.lngLat);
    };
    const end = () => {
      map.off(touch ? "touchmove" : "mousemove", move);
      removeEventListener(touch ? "touchend" : "mouseup", end); removeEventListener("touchcancel", end);
      if (!m) return;
      const q = m.getLngLat(); m.remove();
      dragged = performance.now();
      insertPoint(i, [q.lat, q.lng]);
    };
    map.on(touch ? "touchmove" : "mousemove", move);
    addEventListener(touch ? "touchend" : "mouseup", end); addEventListener("touchcancel", end);
  };
  map.on("mousedown", start); map.on("touchstart", start);
}
let dragged = -1e9, started = false;

async function onClick(e) {
  if (performance.now() - dragged < 400) return;
  const box = [[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]];
  const group = map.queryRenderedFeatures(box, { layers: ["trail-groups"] })[0];
  if (group) {
    const z = await map.getSource("trails").getClusterExpansionZoom(group.properties.cluster_id);
    moved = true;
    map.easeTo({ center: group.geometry.coordinates, zoom: z + 0.5 });
    return;
  }
  // As in the app: a trail's dot, an icon under the pointer, a trail's line, then an icon a finger only came near.
  const icon = iconAt(e.point), dot = map.queryRenderedFeatures(box, { layers: ["trail-dots"] }).length > 0;
  if (icon && icon.off <= ICON && !dot) { openIcon(icon); return; }
  // While a route is being drawn, a click beside a trail's line is a point; its dot still opens it.
  const f = map.queryRenderedFeatures(box, { layers: items.length ? ["trail-dots"] : ["trail-dots", "trail-lines"] })[0];
  const t = f && trails.find((q) => q.id === f.properties.id);
  if (t) { pick(t); return; }
  if (icon && tap === "Tap") { openIcon(icon); return; }
  // Beside an icon's card or the places' list, a click only puts it away.
  if (place?.icon) { closeCard(); return; }
  if (nearOpen) { closeNear(); return; }
  if (picked) { closeCard(); return; }
  place = null;
  addPoint([e.lngLat.lat, e.lngLat.lng]);
}

const ROAD = "#1F5FD0", DIRT = "#D9480F"; // the same two as .key in the CSS
const rings = (s) => s.outer.map((o) => [coords(o), ...s.holes.map(coords)]);
function addLayers(all) {
  const none = { type: "geojson", data: { type: "FeatureCollection", features: [] } };
  map.addSource("zones", { type: "geojson", data: { type: "FeatureCollection", features: [] }, attribution: "Firing zones © OpenStreetMap contributors" });
  map.addSource("lines", none);
  map.addSource("picked", none); map.addSource("spot", none); map.addSource("route", none);
  map.addSource("trails", { type: "geojson", cluster: true, clusterRadius: 38, clusterMaxZoom: 8, data: { type: "FeatureCollection", features: [] },
    attribution: "Trails: OpenStreetMap; Victoria: State of Victoria (DEECA), CC BY 4.0. Seasons: USDA Forest Service MVUM, BLM" });
  const red = "#E0281E", closed = ["==", ["get", "closed"], 1], round = { "line-cap": "round", "line-join": "round" };
  const below = map.getLayer("slot-below-labels") ? "slot-below-labels" : undefined;
  const add = (l) => map.addLayer(l, below);
  add({ id: "zone-fill", type: "fill", source: "zones", paint: { "fill-color": red, "fill-antialias": false, "fill-opacity": ["case", closed, .38, .06] } });
  add({ id: "zone-edge", type: "line", source: "zones", filter: ["!", closed], paint: { "line-color": red, "line-opacity": .5, "line-width": 1.2, "line-dasharray": [5, 3.3] } });
  add({ id: "closed-edge", type: "line", source: "zones", filter: closed, layout: round, paint: { "line-color": red, "line-width": 2.5 } });
  const width = (w) => ["interpolate", ["linear"], ["zoom"], 7, w * .6, 14, w];
  add({ id: "trail-lines", type: "line", source: "lines", minzoom: 7, layout: round, paint: { "line-color": "#7A4B00", "line-opacity": .75, "line-width": width(3.5) } });
  add({ id: "picked-case", type: "line", source: "picked", layout: round, paint: { "line-color": "#fff", "line-width": width(9) } });
  add({ id: "picked-line", type: "line", source: "picked", layout: round, paint: { "line-color": "#C97D00", "line-width": width(5.5) } });
  add({ id: "route-case", type: "line", source: "route", layout: round, paint: { "line-color": "#fff", "line-width": width(9) } });
  add({ id: "route-line", type: "line", source: "route", layout: round, paint: { "line-color": ["case", ["==", ["get", "dirt"], 1], DIRT, ROAD], "line-width": width(5.5) } });
  map.addLayer({ id: "trail-groups", type: "circle", source: "trails", filter: ["has", "point_count"], paint: { "circle-color": "#2E4034", "circle-radius": ["step", ["get", "point_count"], 14, 20, 18, 100, 24], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "trail-count", type: "symbol", source: "trails", filter: ["has", "point_count"], layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": ["noto_sans_bold"], "text-size": 13, "text-allow-overlap": true }, paint: { "text-color": "#fff" } });
  map.addLayer({ id: "trail-dots", type: "circle", source: "trails", filter: ["!", ["has", "point_count"]], paint: { "circle-color": "#C97D00", "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "spot", type: "circle", source: "spot", paint: { "circle-color": "#1F5A41", "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 3 } });
  // Road numbers, on every road that has one (the style had them on motorways only).
  const sign = (id, fill, edge) => {
    const c = document.createElement("canvas"); c.width = 40; c.height = 32;
    const g = c.getContext("2d"); g.fillStyle = fill; g.strokeStyle = edge; g.lineWidth = 3;
    g.beginPath(); g.roundRect(2, 2, 36, 28, 7); g.fill(); g.stroke();
    map.addImage(id, g.getImageData(0, 0, 40, 32), { pixelRatio: 2, stretchX: [[12, 28]], stretchY: [[12, 20]], content: [7, 5, 33, 27] });
  };
  sign("road-sign", "#fff", "#22291F"); sign("motorway-sign", "#1B4F9C", "#fff");
  if (map.getLayer("label-motorway-shield")) map.setLayoutProperty("label-motorway-shield", "visibility", "none");
  const big = ["==", ["get", "kind"], "motorway"];
  map.addLayer({ id: "road-numbers", type: "symbol", source: "versatiles-shortbread", "source-layer": "street_labels", minzoom: 9,
    filter: ["all", ["has", "ref"], ["!=", ["get", "ref"], ""]],
    layout: { "symbol-placement": "line", "symbol-spacing": 260, "text-rotation-alignment": "viewport", "icon-rotation-alignment": "viewport",
      "text-field": ["get", "ref"], "text-font": ["noto_sans_bold"], "text-size": 12,
      "icon-image": ["case", big, "motorway-sign", "road-sign"], "icon-text-fit": "both", "icon-text-fit-padding": [1, 3, 1, 3] },
    paint: { "text-color": ["case", big, "#fff", "#22291F"] } }, "trail-groups");
  map.addSource("numbers", none);
  map.addLayer({ id: "route-numbers", type: "symbol", source: "numbers", maxzoom: 12,
    layout: { "text-field": ["get", "ref"], "text-font": ["noto_sans_bold"], "text-size": 12, "symbol-sort-key": 0,
      "icon-image": ["case", big, "motorway-sign", "road-sign"], "icon-text-fit": "both", "icon-text-fit-padding": [1, 3, 1, 3], "icon-padding": 12 },
    paint: { "text-color": ["case", big, "#fff", "#22291F"] } });
  // Satellite: VersaTiles everywhere (about 15 m a pixel), the US Geological
  // Survey's sharper pictures over the US. Under the roads and names.
  const base = map.getStyle().layers.find((l) => l["source-layer"] === "streets" && l.type === "line")?.id;
  map.addSource("sat", { type: "raster", tiles: ["https://tiles.versatiles.org/tiles/satellite/{z}/{x}/{y}"], tileSize: 512, maxzoom: 12, attribution: '<a href="https://versatiles.org/sources/">VersaTiles satellite sources</a>' });
  map.addSource("sat-us", { type: "raster", tiles: ["https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"], tileSize: 256, minzoom: 11, maxzoom: 16, bounds: [-125, 24.4, -66.9, 49.4], attribution: "US imagery: USGS The National Map" });
  for (const id of ["sat", "sat-us"]) map.addLayer({ id, type: "raster", source: id, ...(id === "sat-us" ? { minzoom: 12 } : {}), layout: { visibility: "none" } }, base);
  const shade = map.getStyle().metadata?.["offroad:hillshade"];
  if (shade) for (const r of all) {
    if (!part(r, "terrain")) continue;
    const id = `height-${r.id}`;
    map.addSource(id, { type: "raster-dem", tiles: [`og://${r.id}/{z}/{x}/{y}`], bounds: r.bbox, minzoom: 0, maxzoom: 11, tileSize: 512, encoding: "terrarium", attribution: "Terrain: Mapterhorn, incl. Copernicus DEM" });
    map.addLayer({ ...shade, id: `shade-${r.id}`, source: id }, map.getStyle().metadata["offroad:hillshade-before"]);
  }
}

function layer(sat) {
  for (const l of map.getStyle().layers) if (l.id === "sat" || l.id === "sat-us" || l.id.startsWith("shade-"))
    map.setLayoutProperty(l.id, "visibility", l.id.startsWith("sat") === sat ? "visible" : "none");
  $("layer-sat").setAttribute("aria-pressed", sat); $("layer-map").setAttribute("aria-pressed", !sat);
}

/** Trail lines come in per country, once the map is close enough to see them. */
const drawn = new Set();
async function nearLines() {
  if (map.getZoom() < 7) return;
  // A trail can cross the map and start well outside it: look 3 degrees further (the furthest reaches 2.7).
  const b = map.getBounds().toArray().flat().map((v, i) => v + (i < 2 ? -3 : 3));
  let fresh = false;
  for (const cc of new Set(trails.filter((t) => t.at[1] > b[0] && t.at[1] < b[2] && t.at[0] > b[1] && t.at[0] < b[3]).map((t) => t.cc))) {
    if (drawn.has(cc)) continue;
    drawn.add(cc);
    try { await Promise.all(trails.filter((t) => t.cc === cc).map(withLine)); loaded.add(cc); fresh = true; } catch { drawn.delete(cc); }
  }
  if (fresh) { drawLines(); refresh(); }
}

/** Map tiles hold dirt tracks from zoom 13 (measured 2026-12-17). */
const closer = () => { const z = map.getZoom(); $("closer").hidden = z >= 13 || z < 8; };

// ---- start

const limitsReady = get("data/israel-limits.json").then((j) => (limits = Object.assign(limitsFrom(j), { json: j, shownZones: new Shapes(j.zones.filter((z) => !z.hidden)) }))).catch(() => null);

const asked = location.hash; // read before show() rewrites it
async function restore() {
  const m = /^#r=([-+0-9a-f.,;]+)$/.exec(asked);
  if (!m) return false;
  const next = [];
  for (const s of m[1].split(";").slice(0, 60)) {
    if (/^[+-][0-9a-f-]{36}$/.test(s)) {
      const t = trails.find((q) => q.id === s.slice(1) && q.cc === "IL");
      if (t) next.push({ t: await withLine(t), rev: s[0] === "-" });
    } else {
      const p = s.split(",").map(Number);
      if (p.length === 2 && p.every(Number.isFinite) && inService(p)) next.push({ p });
    }
  }
  if (!next.length) return false;
  await change(() => next);
  past = []; show();
  if (items.length) fit(whole().line.length ? whole().line : [first(items[0])]);
  return true;
}

/** Where the map opens. A visitor who already lets this site read their location starts
 * there; we never ask on load. Everyone else, any country, starts at Moab
 * (2026-12-22). */
const OPEN_ZOOM = 9.5;
async function opening() {
  const moab = { center: MOAB.toReversed(), zoom: OPEN_ZOOM };
  try {
    if ((await navigator.permissions.query({ name: "geolocation" })).state !== "granted") return moab;
    const { coords: c } = await new Promise((ok, no) => {
      setTimeout(no, 3000); // the map does not wait longer than this
      navigator.geolocation.getCurrentPosition(ok, no, { maximumAge: 600000, timeout: 3000 });
    });
    return { center: [c.longitude, c.latitude], zoom: OPEN_ZOOM };
  } catch { return moab; }
}

async function main() {
  const from = opening();
  $("where").textContent = `Drawing works in Israel for now. Our trails are on the map in the US, Mexico, South America, Australia and Europe.`;
  $("how").textContent = `${tap} the map where you want to start, then where you want to go. The route follows dirt roads in between.`;
  let style;
  try { style = await get("data/style.json"); } catch { toast("The map did not load. Reload the page to try again.", true); return; }
  style.glyphs = `${here}map/glyphs/{fontstack}/{range}.pbf`;
  style.sprite = [{ id: "base", url: `${here}map/sprites/base` }];
  const src = style.sources;
  for (const [name, kind, max] of [["versatiles-shortbread", "osm", 14], ["versatiles-landcover", "landcover", 10]])
    src[name] = { type: "vector", tiles: [`og://${kind}/{z}/{x}/{y}`], minzoom: 0, maxzoom: max, attribution: src[name].attribution };
  try {
    map = new maplibregl.Map({ container: "map", style, ...await from, maxZoom: 17, dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false });
  } catch { toast("This browser cannot draw the map (WebGL is off).", true); return; }
  globalThis.planner = { map, state: () => ({ items, sum: whole() }) };
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  const me = new maplibregl.GeolocateControl({ fitBoundsOptions: { maxZoom: 12 } });
  me.on("error", (e) => toast(e.code === 1 ? NO_PLACE.off : NO_PLACE.lost));
  map.addControl(me, "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: miles ? "imperial" : "metric" }), "bottom-right");
  let failed = 0;
  map.on("error", (e) => {
    if (e.error?.status === 404 || e.error?.name === "AbortError") return;
    console.warn(e.error?.message ?? e);
    if (e.sourceId === "versatiles-shortbread" && ++failed === 4) toast("Parts of the map did not load. Check your connection.");
  });
  const ready = get("data/trails.json").catch(() => { toast("Our trails did not load. Reload the page to see them."); return []; });
  await new Promise((r) => map.once("style.load", r));
  addLayers(await regions);
  map.addControl(new maplibregl.AttributionControl({ compact: true }), "bottom-right");
  // The credits start folded; "© OpenStreetMap" stays on the map.
  // MapLibre opens them by itself whenever a source adds its credit, so the fold is ours.
  const box = $("map"), b = box.querySelector(".maplibregl-ctrl-attrib-button");
  box.classList.add("quiet");
  b?.addEventListener("click", (e) => {
    if (!box.classList.contains("quiet")) return;
    box.classList.remove("quiet");
    // Open underneath already: MapLibre's own click would close them. After a drag they are closed, and it opens them.
    if (b.parentElement.classList.contains("maplibregl-compact-show")) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  show();
  limitsReady.then((l) => { if (place) show(); if (l) set("zones", [...l.json.zones.filter((z) => !z.hidden).map((z) => [z, 0]), ...l.json.closed.map((z) => [z, 1])]
    .map(([z, closed]) => feature({ type: "MultiPolygon", coordinates: rings(z) }, { closed }))); });
  trails = await ready;
  for (const t of trails) byId.set(t.id, t);
  drawTrails();
  map.on("movestart", (e) => { if (e.originalEvent || e.geolocateSource) moved = wandered = true; });
  map.on("click", onClick); map.on("moveend", () => { refresh(); nearLines(); drawNear(); }); map.on("zoom", closer); closer(); dragLine();
  await restore(); started = true; show(); refresh(); nearLines();
  $("browse").disabled = false;
}

$("find").addEventListener("input", search);
$("search").addEventListener("submit", (e) => { e.preventDefault(); const b = $("found").querySelector("button"); b ? b.click() : search(); });
$("search").addEventListener("keydown", (e) => {
  if (e.key === "Escape") { closeSearch(); return; }
  if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
  const all = [$("find"), ...$("found").querySelectorAll("button")], n = all[all.indexOf(document.activeElement) + (e.key === "ArrowDown" ? 1 : -1)];
  if (n) { n.focus(); e.preventDefault(); }
});
document.addEventListener("pointerdown", (e) => { if (!$("search").contains(e.target)) closeSearch(); });
$("layer-map").onclick = () => layer(false);
$("layer-sat").onclick = () => layer(true);
$("place-close").onclick = $("trail-close").onclick = closeCard;
$("near-open").onclick = openNear; $("near-close").onclick = closeNear;
$("browse").onclick = openList;
$("list-close").onclick = closeList;
$("order").replaceChildren(...ORDERS.map(([id, name]) => new Option(name, id)));
$("order").value = order; // a reload may have kept another
$("order").onchange = () => { order = $("order").value; refresh(true); };
$("rows").addEventListener("scroll", () => { scrolled = performance.now(); more(); }, { passive: true });
for (const [down, up] of [["touchstart", ["touchend", "touchcancel"]], ["mousedown", ["mouseup"]]]) {
  $("rows").addEventListener(down, () => { finger = true; }, { passive: true });
  for (const u of up) addEventListener(u, () => { finger = false; }, { passive: true });
}
$("l-filter").onclick = $("f-edit").onclick = openFilter;
$("f-x").onclick = $("none-clear").onclick = clearFilter;
$("none-near").onclick = showNearest;
$("f-close").onclick = () => $("filter").close();
$("filter").onclick = (e) => { if (e.target === $("filter")) $("filter").close(); }; // beside it
$("f-clear").onclick = () => { draft = ANY; drawSheet(); $("f-show").focus(); };
$("f-show").onclick = () => { $("filter").close(); apply(draft); };
$("place-add").onclick = () => { const p = place.p; place = null; addPoint(p); };
$("trail-add").onclick = async () => { const t = picked; picked = null; await addTrail(t); };
$("trail-gpx").onclick = async () => {
  const t = picked, high = await withHeights(t);
  save(t.name, gpx(t.name, high?.line ?? t.line, CREDIT[t.cc] ?? "Trail data © OpenStreetMap contributors", high?.ele));
};
$("undo").onclick = $("back").onclick = () => { queue = queue.then(() => { if (past.length) items = past.pop(); toast(""); show(); }); };
$("flip").onclick = reverse;
$("clear").onclick = () => { change(() => []).then(() => { toast("Route cleared."); }); };
const routeName = () => `Route ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${dist(whole().m)}`;
const after = (t) => { $("after").textContent = t; $("after").hidden = !t; };
const download = (say) => { const name = routeName(); save(name, gpx(name, whole().line)); after(say); };
$("gpx").onclick = () => download("Saved. Open the file with Dirt on your phone.");
/** One tap on a phone: the app version that reads offroadgauges://route. iPhone 1.7.1
 * (offroad-dashboard#635), live 2026-12-19; Android 1.7.1 (32) (offroad-dashboard#734),
 * on Play 2026-12-20. An older app opens and shows nothing, and a phone without the app
 * stays here, so the words below wait for whoever comes back. */
const phone = tap === "Tap", oneTap = phone;
$("send").textContent = oneTap ? "Open in Dirt" : phone ? "Save for Dirt" : "Send to my phone";
$("send").onclick = () => {
  if (!phone) return showCode(location.href, "On your phone, tap the green button under the map.");
  const l = whole().line;
  if (!oneTap || l.length > 10000) return download(openIt);
  after(""); location.href = routeLink(routeName(), l);
  setTimeout(() => { if (!document.hidden) after("Route not in the app? Install or update Dirt, or use Download GPX."); }, 4000);
};
$("trail-send").onclick = () => showCode(`https://apestudios.app/offroad-gauges/plan/${picked.id}`, "The trail opens in Dirt.");
$("phone-close").onclick = () => $("phone").close();
main();
