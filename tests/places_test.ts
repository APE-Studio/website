// deno test --no-check --no-remote --allow-read tests/places_test.ts
// The cases are the iPhone app's own (NearPlacesTest.swift, MapPlaceTest.swift).
import { arrange, best, countText, iconPlace, KINDS, MAX_SHOWN, NEAR, spaced, whereText } from "../dirt/planner/places.1.js";
import { decode, limitsFrom, Shapes } from "../dirt/planner/route.2.js";

const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const close = (a: number, b: number, by: number) => { if (Math.abs(a - b) > by) throw new Error(`${a} is not ${b} ± ${by}`); };
const read = (f: string) => JSON.parse(Deno.readTextFileSync(new URL(`../dirt/planner/data/${f}`, import.meta.url)));

/** About 11 km due north, a point every kilometre or so. */
const line = Array.from({ length: 11 }, (_, i) => [31 + i * 0.01, 35]);
const row = (name: string, lat: number, east = 0, kind = "spring") => [kind, name, lat, 35 + east / (111320 * Math.cos(lat * Math.PI / 180))];
const none = new Shapes([]);
const names = (l: { name: string }[]) => l.map((q) => q.name);

Deno.test("driving order, distances, and the one 900 m away left out", () => {
  const got = arrange([row("1", 31.08, 300), row("2", 31.02), row("3", 31.05, 900)], line, none);
  eq(names(got), ["2", "1"]); eq(got.map((q) => q.rank), [1, 0]);
  close(got[0].along, 0.02 * 110570, 20); close(got[1].off, 300, 3);
  eq(names(arrange([row("1", 31.08), row("2", 31.02)], line.toReversed(), none)), ["1", "2"]);
});
Deno.test("no place inside a firing zone, and none at all when the zones did not load", () => {
  const zone = new Shapes([{ outer: [[[31.015, 34.9], [31.015, 35.1], [31.025, 35.1], [31.025, 34.9]]], holes: [] }]);
  eq(names(arrange([row("1", 31.02), row("2", 31.05)], line, zone)), ["2"]);
  eq(arrange([row("1", 31.02)], line, null), []); eq(arrange([row("1", 31.02)], line, undefined), []);
  // The page's own zones: the middle of firing zone 1390.
  const real = limitsFrom(read("israel-limits.json")).zones, at = [30.59443, 34.95744];
  eq(arrange([["viewpoint", "in", ...at]], [at, [30.6, 34.96]], real), []);
});
Deno.test("at most 25, the best ones; kinds the app has no icon for are dropped", () => {
  const many = Array.from({ length: 60 }, (_, i) => row(String(i), 31 + i * 0.001));
  const got = arrange(many, line, none);
  eq(got.length, MAX_SHOWN); eq(names(got), Array.from({ length: 25 }, (_, i) => String(i)));
  eq(arrange(many, [line[0]], none), []);
  eq(names(arrange([row("food", 31.01, 0, "cafe"), row("", 31.01), row("ok", 31.02)], line, none)), ["ok"]);
});
Deno.test("icons keep apart and the chosen one stays", () => {
  const all = arrange([row("1", 31.02), row("2", 31.0205), row("3", 31.06)], line, none);
  eq(names(spaced(all, 500)).sort(), ["1", "3"]);
  eq(names(spaced(all, 500, all.find((q) => q.name === "2"))).sort(), ["2", "3"]);
});
Deno.test("the app's words", () => {
  eq(whereText({ along: 4210, off: 12 }, false), "At 4.2 km · on the track");
  eq(whereText({ along: 4210, off: 123 }, false), "At 4.2 km · 120 m from the track");
  eq(whereText({ along: 4210, off: 123 }, true), "At 2.6 mi · 400 ft from the track");
  eq([1, 6].map(countText), ["1 place near the track", "6 places near the track"]);
});
Deno.test("an icon: English name, then local, then the kind, said once", () => {
  const of = (t: Record<string, string>) => { const p = iconPlace(t); return p && [p.title, p.detail]; };
  eq(of({ tourism: "viewpoint", name: "מצפה", name_en: "Lookout" }), ["Lookout", "Viewpoint"]);
  eq(of({ tourism: "viewpoint", name: "מצפה", name_en: "" }), ["מצפה", "Viewpoint"]);
  eq(of({ tourism: "picnic_site", name: " ", name_en: "" }), ["Picnic area", ""]);
  eq(of({ amenity: "toilets", name: "toilets" }), ["Toilets", ""]);
  eq(of({ amenity: "fuel", name: "Paz" }), ["Paz", "Fuel station"]);
  eq(of({ amenity: "bench" }), null);
});
Deno.test("every icon the map draws has its kind, in the style's order", () => {
  const icon = read("style.json").layers.find((l: { id: string }) => l.id === "offroad-places").layout["icon-image"], seen: string[] = [];
  for (let i = 1; i < icon.length - 1; i += 2) {
    const key = icon[i][1][1];
    for (const v of icon[i][2][1]) { const k = iconPlace({ [key]: v })!.kind; eq(`base:offroad-${k}-day`, icon[i + 1]); if (!seen.includes(k)) seen.push(k); }
  }
  eq(seen, KINDS.map((k) => k.id));
});
Deno.test("the nearest icon answers, and its twin with a name wins", () => {
  const hit = (name: string | null, lat: number, off: number, kind = "viewpoint") => ({ kind, name, p: [lat, 34.79662], off });
  const named = hit("Har HaGamal", 30.60288, 6), bare = hit(null, 30.60288, 6), next = hit("Other", 30.604, 20);
  eq(best([bare, named, next]), named);
  eq(best([hit(null, 30.60288, 5), next]), hit(null, 30.60288, 5));
  eq(best([hit(null, 30.60288, 5, "fuel"), named]), hit(null, 30.60288, 5, "fuel"));
  eq(best([]), null);
});
Deno.test("no word says a place is open, safe or has water now", () => {
  const said = [...Object.values(NEAR), ...KINDS.map((k) => k.title), countText(3), whereText({ along: 1, off: 1 }, false)].join(" ");
  if (/\b(open|safe|available|reachable|now)\b/i.test(said)) throw new Error(said);
});
Deno.test("every trail that says it has places has a file, and the page shows some of it", () => {
  const zones = limitsFrom(read("israel-limits.json")).zones, trails = read("trails.json").filter((t: { pl?: number }) => t.pl);
  const files = [...Deno.readDirSync(new URL("../dirt/planner/data/places", import.meta.url))].map((f) => f.name.slice(0, -5)).sort();
  eq(trails.map((t: { id: string }) => t.id).sort(), files);
  for (const t of trails) {
    const rows = read(`places/${t.id}.json`), got = arrange(rows, decode(read(`heights/${t.id}.json`).l), zones);
    if (got.length !== Math.min(rows.length, MAX_SHOWN)) throw new Error(`${t.name}: ${got.length} of ${rows.length}`);
  }
});
