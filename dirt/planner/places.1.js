/* Places, the same as the iPhone app: the ones near a trail (NearPlaces.swift)
 * and a place icon clicked on the map (MapPlace.swift). Pure, so
 * tests/places_test.ts pins it. Nothing here may say that a place is open,
 * safe or has water: the map does not know. */

/** The icons the map draws, in the order its style tries them (`offroad-places`
 * in data/style.json), so the card names the icon that was clicked. */
export const KINDS = [
  ["viewpoint", "tourism", ["viewpoint"], "Viewpoint"],
  ["historic", "historic", ["archaeological_site", "ruins", "battlefield"], "Historic site"],
  ["castle", "historic", ["castle", "fort"], "Castle or fort"],
  ["monument", "historic", ["monument"], "Monument"],
  ["campsite", "tourism", ["camp_site"], "Campsite"],
  ["caravan", "tourism", ["caravan_site"], "Caravan site"],
  ["picnic", "tourism", ["picnic_site"], "Picnic area"],
  ["water", "amenity", ["drinking_water"], "Drinking water"],
  ["well", "man_made", ["water_well"], "Water well"],
  ["fuel", "amenity", ["fuel"], "Fuel station"],
  ["shelter", "amenity", ["shelter"], "Shelter"],
  ["toilets", "amenity", ["toilets"], "Toilets"],
].map(([id, key, values, title]) => ({ id, key, values, title }));

/** An icon's tags as {kind, title, detail}: its English name, else the local one,
 * else only the kind. The kind is not said twice. Null for a kind with no icon. */
export function iconPlace(tags) {
  const k = KINDS.find((x) => x.values.includes(tags[x.key]));
  if (!k) return null;
  const name = [tags.name_en, tags.name].map((s) => String(s ?? "").trim()).find(Boolean) ?? null;
  const own = name && name.toLowerCase() !== k.title.toLowerCase() ? name : null;
  return { kind: k.id, name, title: own ?? k.title, detail: own ? k.title : "" };
}

const ground = (a, b) => Math.hypot((a[0] - b[0]) * 110570, (a[1] - b[1]) * 111320 * Math.cos(a[0] * Math.PI / 180));

/** The icon nearest the click, of [{kind, name, p, off}]. The map's data can hold
 * one place twice, with its name and without: the one with the name answers. */
export function best(hits) {
  const by = hits.toSorted((a, b) => a.off - b.off), near = by[0];
  if (!near || near.name) return near ?? null;
  return by.find((h) => h.name && h.kind === near.kind && ground(h.p, near.p) < 5) ?? near;
}

/** The icon's radius: inside it the click is on the icon. A finger may miss it by a little more. */
export const ICON = 17, FINGER = 22;

// ---- near a trail

export const NEAR = { viewpoint: "Viewpoint", arch: "Rock arch", spring: "Spring", cave: "Cave", history: "Historic site", campsite: "Campsite", picnic: "Picnic area" };
const MAX_OFF = 500, ON_TRACK = 30;
export const MAX_SHOWN = 25;

/** The nearest point of the line, in metres along it and away from it. */
export function nearest(p, line) {
  const ky = 110570, kx = 111320 * Math.cos(p[0] * Math.PI / 180);
  let along = 0, out = { along: 0, off: Infinity };
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], b = line[i], ax = (a[1] - p[1]) * kx, ay = (a[0] - p[0]) * ky, dx = (b[1] - a[1]) * kx, dy = (b[0] - a[0]) * ky;
    const len = Math.hypot(dx, dy), t = len === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (len * len)));
    const d = Math.hypot(ax + dx * t, ay + dy * t);
    if (d < out.off) out = { along: along + len * t, off: d };
    along += len;
  }
  return out;
}

/** The places to show for a line, in driving order. `rows` is a trail's file,
 * [[kind, name, lat, lon]], best first, and that order stays as `rank`. None
 * inside an army firing zone; with no zones read, none at all. */
export function arrange(rows, line, zones) {
  if (!zones || line.length < 2) return [];
  const out = [];
  for (const [kind, name, lat, lon] of rows) {
    if (out.length >= MAX_SHOWN) break;
    const p = [lat, lon];
    if (!NEAR[kind] || !name || zones.has(p)) continue;
    const spot = nearest(p, line);
    if (spot.off > MAX_OFF + 20) continue; // the server measures to a line simplified by 10 m
    out.push({ kind, name, p, ...spot, rank: out.length });
  }
  return out.sort((a, b) => a.along - b.along || a.rank - b.rank);
}

/** The ones with room on the map: best first, each `gap` metres from those already in. The chosen one always stays. */
export function spaced(places, gap, keep = null) {
  const kept = [], rank = (q) => q === keep ? -1 : q.rank;
  for (const q of places.toSorted((a, b) => rank(a) - rank(b))) if (kept.every((k) => ground(q.p, k.p) >= gap)) kept.push(q);
  return kept;
}

export const countText = (n) => n === 1 ? "1 place near the track" : `${n} places near the track`;

/** "At 4.2 km · 120 m from the track", "At 4.2 km · on the track". */
export function whereText(q, miles) {
  const at = `At ${(q.along / (miles ? 1609.344 : 1000)).toFixed(1)} ${miles ? "mi" : "km"}`;
  if (q.off < ON_TRACK) return `${at} · on the track`;
  return `${at} · ${miles ? `${Math.round(q.off * 3.28084 / 50) * 50} ft` : `${Math.round(q.off / 10) * 10} m`} from the track`;
}
