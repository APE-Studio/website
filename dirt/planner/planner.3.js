/* The web planner's page (website#72). Routing is route.2.js, file reading
 * pmtiles.1.js. The plan lives in the address after #, which browsers never
 * send to a server; nothing is stored. */
import { PMTiles } from "./pmtiles.1.js";
import { decode, gpx, inService, limitsFrom, metres, Roads, routeLink, Shapes } from "./route.2.js";
import { numbers } from "./numbers.1.js";
import { qr } from "./qr.1.js";
import { band, gradeText, pointAt, profile, units, unpack } from "./heights.1.js";
import { chart } from "./chart.1.js";
import { estimate, haystack, placeNote, season, seasonCredit, words } from "./trail.1.js";

const FILES = "https://lzyjffhxkwlbhahsqzko.supabase.co/storage/v1/object/public/maps";
const PLANET = { osm: `${FILES}/planet/osm-2026-10-27.pmtiles`, landcover: `${FILES}/planet/landcover-2026-11-02.pmtiles` };
const here = new URL(".", import.meta.url).href;
const $ = (id) => document.getElementById(id);
const get = async (p) => { const r = await fetch(p, { cache: "no-cache" }); if (!r.ok) throw new Error(`${p}: ${r.status}`); return r.json(); };

const israel = Intl.DateTimeFormat().resolvedOptions().timeZone === "Asia/Jerusalem";
const miles = !israel && /^en-(US|GB)$/.test(navigator.language);
const dist = (m) => { const v = m / (miles ? 1609.344 : 1000); return `${v < 10 ? v.toFixed(1) : Math.round(v)} ${miles ? "mi" : "km"}`; };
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
      else if (next && !(why = await work(next))) { past.push(items); items = next; }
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
      sum.m += it.t.m; sum.dirtM += it.t.m; sum.minutes += it.t.m / 1000 * 3; sum.zoneM += it.t.zoneM;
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

const level = (t) => t.d && t.d[0].toUpperCase() + t.d.slice(1);
const facts = (...parts) => parts.filter(Boolean).join(" · ");
const height = (m) => `${Math.round(miles ? m * 3.28084 : m)} ${miles ? "ft" : "m"}`;
const COUNTRY = { US: "USA", AU: "Australia", EU: "Europe" };

async function pick(t, fly) {
  try { await withLine(t); } catch { toast("That trail did not load. Try again."); return; }
  picked = t; place = null;
  show();
  if (fly) fit(t.line);
}

function fit(l) {
  map.resize(); // the panel may just have changed the map's height
  const b = new maplibregl.LngLatBounds();
  for (const p of l) b.extend([p[1], p[0]]);
  const wide = innerWidth >= 760;
  // Far away, jump: flying there would load map all the way.
  const c = map.getCenter(), near = metres([c.lat, c.lng], l[0]) < 300000;
  map.fitBounds(b, { padding: { top: wide ? 70 : 120, bottom: wide ? 100 : 60, right: 80, left: wide ? 400 : 40 }, maxZoom: 14, animate: near && !matchMedia("(prefers-reduced-motion: reduce)").matches });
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
  picked = null; place = { p, name, where };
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
  const ours = trails.filter((t) => asked.length && asked.every((w) => (t.hay ??= haystack(t.name, t.area, COUNTRY[t.cc])).includes(w))).slice(0, 4)
    .map((t) => ({ name: t.name, sub: facts("Our trail", level(t), dist(t.m), t.area), go: () => { place = null; pick(t, true); } }));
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
  const card = !!picked || !!place;
  $("trail").hidden = !picked; $("place").hidden = !place; $("route").hidden = card || !on; $("start").hidden = card || on;
  $("cta").hidden = card || r.line.length < 2;
  if (place) {
    $("place-name").textContent = place.name; $("place-where").textContent = place.where;
    const note = inService(place.p) && placeNote(place.p, limits);
    $("place-zone").hidden = note !== "zone"; $("place-closed").hidden = note !== "closed";
    $("place-add").hidden = !inService(place.p) || note === "closed"; $("place-add").textContent = on ? "Go here" : "Start here";
  }
  placePin?.remove(); placePin = place ? new maplibregl.Marker({ color: "#C97D00" }).setLngLat([place.p[1], place.p[0]]).addTo(map) : null;
  $("after").hidden = true;
  if (picked) {
    $("trail-name").textContent = picked.name;
    $("trail-facts").textContent = facts(level(picked), picked.area);
    $("t-km").textContent = dist(picked.m);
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
    $("map").classList.toggle("over", map.queryRenderedFeatures(box(e), { layers: ["trail-dots", "trail-lines"] }).length > 0);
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
    map.easeTo({ center: group.geometry.coordinates, zoom: z + 0.5 });
    return;
  }
  // While a route is being drawn, a click beside a trail's line is a point; its dot still opens it.
  const f = map.queryRenderedFeatures(box, { layers: items.length ? ["trail-dots"] : ["trail-dots", "trail-lines"] })[0];
  const t = f && trails.find((q) => q.id === f.properties.id);
  if (t) { pick(t); return; }
  if (picked) { picked = null; show(); return; }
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
  const b = map.getBounds().toArray().flat();
  for (const cc of new Set(trails.filter((t) => t.at[1] > b[0] && t.at[1] < b[2] && t.at[0] > b[1] && t.at[0] < b[3]).map((t) => t.cc))) {
    if (drawn.has(cc)) continue;
    drawn.add(cc);
    try { await Promise.all(trails.filter((t) => t.cc === cc).map(withLine)); } catch { drawn.delete(cc); }
  }
  set("lines", trails.filter((t) => t.line && drawn.has(t.cc)).map((t) => feature({ type: "LineString", coordinates: coords(t.line) }, { id: t.id })));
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

async function main() {
  $("where").textContent = `Drawing works in Israel for now. Our trails are on the map in the US, Australia and Europe.`;
  $("how").textContent = `${tap} the map where you want to start, then where you want to go. The route follows dirt roads in between.`;
  let style;
  try { style = await get("data/style.json"); } catch { toast("The map did not load. Reload the page to try again.", true); return; }
  style.glyphs = `${here}map/glyphs/{fontstack}/{range}.pbf`;
  style.sprite = [{ id: "base", url: `${here}map/sprites/base` }];
  const src = style.sources;
  for (const [name, kind, max] of [["versatiles-shortbread", "osm", 14], ["versatiles-landcover", "landcover", 10]])
    src[name] = { type: "vector", tiles: [`og://${kind}/{z}/{x}/{y}`], minzoom: 0, maxzoom: max, attribution: src[name].attribution };
  try {
    map = new maplibregl.Map({ container: "map", style, center: israel ? [35.0, 31.4] : [-109, 38.6], zoom: israel ? 7.3 : 4.6, maxZoom: 17, dragRotate: false, pitchWithRotate: false, touchPitch: false, attributionControl: false });
  } catch { toast("This browser cannot draw the map (WebGL is off).", true); return; }
  globalThis.planner = { map, state: () => ({ items, sum: whole() }) };
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.GeolocateControl({ fitBoundsOptions: { maxZoom: 12 } }), "top-right");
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
  // A phone starts with the credits folded; "© OpenStreetMap" stays on the map.
  // MapLibre opens them by itself whenever a source adds its credit, so the fold is ours.
  if (innerWidth < 760) {
    const box = $("map"), b = box.querySelector(".maplibregl-ctrl-attrib-button");
    box.classList.add("quiet");
    b?.addEventListener("click", (e) => { if (box.classList.contains("quiet")) { box.classList.remove("quiet"); e.preventDefault(); e.stopImmediatePropagation(); } }, true);
  }
  show();
  limitsReady.then((l) => { if (place) show(); if (l) set("zones", [...l.json.zones.filter((z) => !z.hidden).map((z) => [z, 0]), ...l.json.closed.map((z) => [z, 1])]
    .map(([z, closed]) => feature({ type: "MultiPolygon", coordinates: rings(z) }, { closed }))); });
  trails = await ready;
  set("trails", trails.map((t) => feature({ type: "Point", coordinates: [t.at[1], t.at[0]] }, { id: t.id })));
  map.on("click", onClick); map.on("moveend", nearLines); map.on("zoom", closer); closer(); dragLine();
  await restore(); started = true; show(); nearLines();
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
$("place-close").onclick = () => { place = null; show(); };
$("place-add").onclick = () => { const p = place.p; place = null; addPoint(p); };
$("trail-close").onclick = () => { picked = null; show(); };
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
/** iPhone, one tap: the app version that reads offroadgauges://route (offroad-dashboard#635).
 * Turn it on once that version is live: an older app opens and shows nothing. `?app` tries it. */
const APP_OPENS_ROUTES = false;
const phone = tap === "Tap", oneTap = phone && !/Android/i.test(navigator.userAgent) && (APP_OPENS_ROUTES || new URLSearchParams(location.search).has("app"));
$("gpx").hidden = phone && !oneTap; // the main button does the same there
$("send").textContent = oneTap ? "Open in Dirt" : phone ? "Save for Dirt" : "Send to my phone";
$("send").onclick = () => {
  if (!phone) return showCode(location.href, "On your phone, tap the green button under the map.");
  const l = whole().line;
  if (!oneTap || l.length > 10000) return download(openIt);
  after(""); location.href = routeLink(routeName(), l);
  setTimeout(() => { if (!document.hidden) after("Did the app not open? Install Dirt, or use Download GPX."); }, 4000);
};
$("trail-send").onclick = () => showCode(`https://apestudios.app/offroad-gauges/plan/${picked.id}`, "The trail opens in Dirt.");
$("phone-close").onclick = () => $("phone").close();
main();
