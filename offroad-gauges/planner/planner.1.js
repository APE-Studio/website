/* The web planner's page (website#72). Routing is route.1.js, file reading
 * pmtiles.1.js. The plan lives in the address after #, which browsers never
 * send to a server; nothing is stored. */
import { PMTiles } from "./pmtiles.1.js";
import { decode, gpx, inService, limitsFrom, metres, Roads } from "./route.1.js";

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

maplibregl.addProtocol("og", async ({ url }, stop) => {
  const [kind, z, x, y] = url.slice(5).split("/").map((v, i) => i ? +v : v);
  let data = null;
  if (kind === "osm") {
    const r = await regionOf(z, x, y);
    if (r) data = await file(part(r, "map")).tile(z, x, y, stop.signal).catch((e) => { if (stop.signal.aborted) throw e; return null; });
  }
  if (PLANET[kind]) data ??= await file(PLANET[kind]).tile(z, x, y, stop.signal);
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
let trails = [], lines = {}, roads = null, limits = null, map, pins = [], picked = null;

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
  const put = (l, kind, i) => { sum.line.push(...l); sum.parts.push({ l, kind, i }); };
  items.forEach((it, i) => {
    if (i) {
      const r = legs.get(legKey(items[i - 1], it));
      put(r.line, "leg", i);
      for (const k of ["m", "dirtM", "closedM", "zoneM", "minutes"]) sum[k] += r[k];
    }
    if (it.t) {
      put(line(it), "trail", i);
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

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const day = (s) => { const [m, d] = s.split("/").map(Number); return `${d} ${MONTH[m - 1]}`; };
const season = (s) => /^\d\d\/\d\d-\d\d\/\d\d$/.test(s) ? `Open season ${s.split("-").map(day).join(" to ")}` : s ? `Open season ${s}` : "";
const facts = (t) => [t.d && t.d[0].toUpperCase() + t.d.slice(1), dist(t.m), t.area].filter(Boolean).join(" · ");

async function pick(t, fly) {
  try { await withLine(t); } catch { toast("That trail did not load. Try again."); return; }
  picked = t;
  if (fly) fit(t.line);
  show();
}

function fit(l) {
  const b = new maplibregl.LngLatBounds();
  for (const p of l) b.extend([p[1], p[0]]);
  const wide = innerWidth >= 760;
  // Far away, jump: flying there would load map all the way.
  const c = map.getCenter(), near = metres([c.lat, c.lng], l[0]) < 300000;
  map.fitBounds(b, { padding: { top: 60, bottom: 60, right: 60, left: wide ? 400 : 60 }, maxZoom: 14, animate: near && !matchMedia("(prefers-reduced-motion: reduce)").matches });
}

function search() {
  const q = $("find").value.trim().toLowerCase(), box = $("found");
  box.replaceChildren();
  if (!q) return;
  const words = q.split(/\s+/);
  const hit = trails.filter((t) => words.every((w) => `${t.name} ${t.area ?? ""}`.toLowerCase().includes(w))).slice(0, 8);
  for (const t of hit) {
    const li = document.createElement("li"), b = document.createElement("button"), n = document.createElement("b"), s = document.createElement("span");
    b.type = "button"; n.textContent = t.name; s.textContent = facts(t); b.append(n, s); li.append(b); box.append(li);
    b.onclick = () => pick(t, true);
  }
  if (!hit.length) { const li = document.createElement("li"); li.className = "none"; li.textContent = "No trail with that name."; box.append(li); }
}

// ---- files

function save(name, text) {
  const a = document.createElement("a"), u = URL.createObjectURL(new Blob([text], { type: "application/gpx+xml" }));
  a.href = u; a.download = `${name.replace(/[^\p{L}\p{N} ._-]+/gu, " ").trim() || "route"}.gpx`;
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
  $("trail").hidden = !picked; $("route").hidden = !!picked || !on; $("start").hidden = !!picked || on;
  $("cta").hidden = !!picked || r.line.length < 2;
  $("after").hidden = true;
  if (picked) {
    $("trail-name").textContent = picked.name;
    $("trail-facts").textContent = [facts(picked), season(picked.s)].filter(Boolean).join(". ");
    $("trail-zone").hidden = !picked.zoneM;
    $("trail-zone").textContent = "Crosses an army firing zone. Entry needs army coordination, weekends too.";
    $("trail-add").hidden = picked.cc !== "IL";
    $("trail-app").hidden = tap === "Click"; // the app is on the phone, not the computer
    $("trail-app").href = `/offroad-gauges/plan/${picked.id}`;
  }
  $("r-km").textContent = dist(r.m);
  $("r-dirt").textContent = r.m ? `${Math.round(r.dirtM / r.m * 100)}%` : "–";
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

  set("route", r.parts.map((p) => feature({ type: "LineString", coordinates: coords(p.l) }, { i: p.i, kind: p.kind })));
  set("picked", picked ? [feature({ type: "LineString", coordinates: coords(picked.line) })] : []);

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
  addPoint([e.lngLat.lat, e.lngLat.lng]);
}

const rings = (s) => s.outer.map((o) => [coords(o), ...s.holes.map(coords)]);
function addLayers(all) {
  const none = { type: "geojson", data: { type: "FeatureCollection", features: [] } };
  map.addSource("zones", { type: "geojson", data: { type: "FeatureCollection", features: [] }, attribution: "Firing zones © OpenStreetMap contributors" });
  map.addSource("lines", none);
  map.addSource("picked", none); map.addSource("route", none);
  map.addSource("trails", { type: "geojson", cluster: true, clusterRadius: 38, clusterMaxZoom: 8, data: { type: "FeatureCollection", features: [] },
    attribution: "Trails: OpenStreetMap; Victoria: State of Victoria (DEECA), CC BY 4.0" });
  const red = "#E0281E", closed = ["==", ["get", "closed"], 1], round = { "line-cap": "round", "line-join": "round" };
  const below = map.getLayer("slot-below-labels") ? "slot-below-labels" : undefined;
  const add = (l) => map.addLayer(l, below);
  add({ id: "zone-fill", type: "fill", source: "zones", paint: { "fill-color": red, "fill-opacity": ["case", closed, .38, .12] } });
  add({ id: "zone-edge", type: "line", source: "zones", filter: ["!", closed], paint: { "line-color": red, "line-opacity": .7, "line-width": 1.2, "line-dasharray": [5, 3.3] } });
  add({ id: "closed-edge", type: "line", source: "zones", filter: closed, layout: round, paint: { "line-color": red, "line-width": 2.5 } });
  const width = (w) => ["interpolate", ["linear"], ["zoom"], 7, w * .6, 14, w];
  add({ id: "trail-lines", type: "line", source: "lines", minzoom: 7, layout: round, paint: { "line-color": "#7A4B00", "line-opacity": .75, "line-width": width(3.5) } });
  add({ id: "picked-case", type: "line", source: "picked", layout: round, paint: { "line-color": "#fff", "line-width": width(9) } });
  add({ id: "picked-line", type: "line", source: "picked", layout: round, paint: { "line-color": "#C97D00", "line-width": width(5.5) } });
  add({ id: "route-case", type: "line", source: "route", layout: round, paint: { "line-color": "#fff", "line-width": width(9) } });
  add({ id: "route-line", type: "line", source: "route", layout: round, paint: { "line-color": "#1F5FD0", "line-width": width(5.5) } });
  map.addLayer({ id: "trail-groups", type: "circle", source: "trails", filter: ["has", "point_count"], paint: { "circle-color": "#2E4034", "circle-radius": ["step", ["get", "point_count"], 14, 20, 18, 100, 24], "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  map.addLayer({ id: "trail-count", type: "symbol", source: "trails", filter: ["has", "point_count"], layout: { "text-field": ["get", "point_count_abbreviated"], "text-font": ["noto_sans_bold"], "text-size": 13, "text-allow-overlap": true }, paint: { "text-color": "#fff" } });
  map.addLayer({ id: "trail-dots", type: "circle", source: "trails", filter: ["!", ["has", "point_count"]], paint: { "circle-color": "#C97D00", "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2 } });
  const shade = map.getStyle().metadata?.["offroad:hillshade"];
  if (shade) for (const r of all) {
    if (!part(r, "terrain")) continue;
    const id = `height-${r.id}`;
    map.addSource(id, { type: "raster-dem", tiles: [`og://${r.id}/{z}/{x}/{y}`], bounds: r.bbox, minzoom: 0, maxzoom: 11, tileSize: 512, encoding: "terrarium", attribution: "Terrain: Mapterhorn, incl. Copernicus DEM" });
    map.addLayer({ ...shade, id: `shade-${r.id}`, source: id }, map.getStyle().metadata["offroad:hillshade-before"]);
  }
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

const limitsReady = get("data/israel-limits.json").then((j) => (limits = Object.assign(limitsFrom(j), { json: j }))).catch(() => null);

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
  limitsReady.then((l) => l && set("zones", [...l.json.zones.filter((z) => !z.hidden).map((z) => [z, 0]), ...l.json.closed.map((z) => [z, 1])]
    .map(([z, closed]) => feature({ type: "MultiPolygon", coordinates: rings(z) }, { closed }))));
  trails = await ready;
  set("trails", trails.map((t) => feature({ type: "Point", coordinates: [t.at[1], t.at[0]] }, { id: t.id })));
  map.on("click", onClick); map.on("moveend", nearLines); map.on("zoom", closer); closer(); dragLine();
  await restore(); started = true; show(); nearLines(); search();
}

$("find").addEventListener("input", search);
$("trail-close").onclick = () => { picked = null; show(); };
$("trail-add").onclick = async () => { const t = picked; picked = null; await addTrail(t); };
$("trail-gpx").onclick = () => save(picked.name, gpx(picked.name, picked.line, CREDIT[picked.cc] ?? "Trail data © OpenStreetMap contributors"));
$("undo").onclick = $("back").onclick = () => { queue = queue.then(() => { if (past.length) items = past.pop(); toast(""); show(); }); };
$("flip").onclick = reverse;
$("clear").onclick = () => { change(() => []).then(() => { toast("Route cleared."); }); };
$("gpx").onclick = () => {
  const name = `Route ${new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short" })}, ${dist(whole().m)}`;
  save(name, gpx(name, whole().line)); $("after").hidden = false;
};
main();
