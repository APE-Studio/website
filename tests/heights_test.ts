// deno test --no-check --no-remote --allow-read tests/heights_test.ts
// The numbers in "the app's own numbers" came out of ElevationProfile.swift at
// ios/1.7.1-80, compiled and run over the same heights (website#81).
import { band, forChart, gradeText, pointAt, profile, sampleAt, stretches, ticks, units, unpack } from "../dirt/planner/heights.1.js";
import { decode, gpx, metres } from "../dirt/planner/route.2.js";

const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const ok = (v: unknown, m = "not true") => { if (!v) throw new Error(m); };
const read = async (p: string) => JSON.parse(await Deno.readTextFile(new URL(`../dirt/planner/data/${p}`, import.meta.url)));
/** A line due north, a point every `gap` metres. */
const north = (n: number, gap = 20) => Array.from({ length: n }, (_, i) => [38 + i * gap / 111195, -109]);

Deno.test("no heights, a mismatch, a short line and one flat height give no chart", () => {
  const l = north(50), up = l.map((_, i) => i);
  eq([profile(l, null), profile(l, up.slice(1)), profile(north(5), up.slice(0, 5)), profile(l, l.map(() => 700)), profile([], [])], [null, null, null, null, null]);
  ok(profile(l, up)); eq(unpack({ l: "_p~iF~ps|U", h: "??" }), null);
});
Deno.test("bands are in degrees, not percent", () => {
  const at = (deg: number) => Math.tan(deg * Math.PI / 180);
  eq([0.3, at(19.9), at(20.1), -at(29.9), at(30.1), -at(60)].map(band), [0, 0, 1, 1, 2, 2]);
});
Deno.test("the chart's colours meet, and both ends are kept", () => {
  const l = north(3000), ele = l.map((_, i) => i < 1000 ? 0 : i < 1100 ? (i - 1000) * 9 : i < 2000 ? 900 : 900 - Math.min(100, i - 2000) * 14);
  const p = profile(l, ele)!, s = forChart(p), r = stretches(s);
  eq(s.length, 400); eq([s[0], s.at(-1)], [p.samples[0], p.samples.at(-1)]); eq(new Set(r.map((x) => x.band)).size, 3);
  for (let i = 1; i < r.length; i++) eq(r[i].samples[0], r[i - 1].samples.at(-1));
});
Deno.test("a long flat stretch stays flat, also across a gap with no points", () => {
  const l = [...north(50), ...north(50).map((p) => [p[0] + 0.12, p[1]])], p = profile(l, l.map((_, i) => i < 50 ? 10 : 10 + (i - 50)))!;
  for (const s of p.samples.filter((s) => s.d > 100 && s.d < 13000)) ok(s.h === 10 && s.grade === 0, `${s.d} ${s.h}`);
});
Deno.test("a spot along the trail", () => {
  const l = north(50), p = profile(l, l.map((_, i) => i))!;
  eq(pointAt(p, l, -5), l[0]); eq(pointAt(p, l, 1e9), l.at(-1)); ok(metres(pointAt(p, l, 490), l[0]) - 490 < 5);
  eq([sampleAt(p, -5), sampleAt(p, 1e9)], [p.samples[0], p.samples.at(-1)]);
});
Deno.test("axis numbers are round and units are the app's", () => {
  eq(ticks(3870, 5130, 4, 1), [4000, 4500, 5000]); eq(ticks(0, 6.8, 4), [0, 2, 4, 6]); eq(ticks(-9.6, 10.4, 4, 1), [-5, 0, 5, 10]); eq(ticks(0, 0.3, 4), [0, 0.1, 0.2, 0.3]);
  eq([units(true).heightText(1000), units(true).farText(10000), units(false).heightText(-0.2), units(false).heightText(-2.5), gradeText(-0.184)], ["3281 ft", "6.2 mi", "0 m", "-3 m", "18%"]);
});

/** What the app's GPXReader keeps: an <ele> inside its trkpt, a finite number under 10,000. */
function appReads(file: string) {
  const line: number[][] = [], ele: (number | null)[] = [];
  for (const m of file.matchAll(/<trkpt lat="([-\d.]+)" lon="([-\d.]+)">(.*?)<\/trkpt>/gs)) {
    line.push([+m[1], +m[2]]);
    const e = /^<ele>\s*(-?\d+(?:\.\d+)?)\s*<\/ele>$/.exec(m[3]); ele.push(e && Math.abs(+e[1]) < 10000 ? +e[1] : null);
  }
  return { line, ele };
}
Deno.test("a trail's GPX gives the same chart back; without heights the file is as before", async () => {
  const { line, ele } = unpack(await read("heights/94571e80-19c4-4ed1-bf90-1a8df1b78dd8.json"))!;
  const back = appReads(gpx("31 Mile Road", line, "c", ele));
  eq(back, { line, ele }); eq(profile(back.line, back.ele), profile(line, ele));
  ok(!gpx("a", line).includes("<ele>")); ok(!gpx("a", line, "c", ele.slice(1)).includes("<ele>")); eq(gpx("a", line, "c", null), gpx("a", line, "c"));
});
const APP = [
  ["d50eb061-6c4b-436c-949b-74c6685e6b63", "1360.466", "1453.029", "0.23216"], // Hell's Revenge
  ["c6e66dcf-2ea7-4120-91a2-1a5cb923adbd", "2078.460", "2589.379", "0.53200"], // Blind Canyon Road
  ["0610bdc2-9d8f-4506-8d8f-1a2cb496e20a", "0.000", "44.292", "0.08406"], // Balbunya Beach
  ["c2fe9cd1-cf48-41bd-a200-51ec47d6d943", "859.675", "1465.593", "0.42846"], // Escarpment Track
  ["a701b386-3d82-44aa-8a18-6c890df41c4f", "956.156", "1551.711", "0.28901"], // Charouleau Gap
];
Deno.test("the app's own numbers", async () => {
  for (const [id, low, high, steepest] of APP) {
    const { line, ele } = unpack(await read(`heights/${id}.json`))!, p = profile(line, ele)!;
    eq([p.low.toFixed(3), p.high.toFixed(3), p.steepest.toFixed(5)], [low, high, steepest]);
  }
});
Deno.test("every shipped trail: heights on its own line, climb as in the list", async () => {
  const trails = await read("trails.json"), lines: Record<string, Record<string, string>> = {};
  for (const t of trails) {
    if (t.up == null) continue;
    const all = unpack(await read(`heights/${t.id}.json`)), drawn = decode((lines[t.cc] ??= await read(`lines-${t.cc.toLowerCase()}.json`))[t.id]);
    ok(all, t.name);
    const p = profile(all!.line, all!.ele);
    ok(p && Math.abs(p.up - t.up) < 0.001, t.name);
    // The drawn line is this one with points left out.
    const has = new Set(all!.line.map(String)); ok(drawn.every((q: number[]) => has.has(String(q))), t.name);
    eq([drawn[0], drawn.at(-1)], [all!.line[0], all!.line.at(-1)]);
  }
});
