// deno test --no-check --no-remote --allow-read tests/planner_test.ts
import { PMTiles, readRange, tileId } from "../offroad-gauges/planner/pmtiles.1.js";
import { decode, gpx, limitsFrom, metres, Roads, Shapes } from "../offroad-gauges/planner/route.1.js";

const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const ok = (v: unknown, m = "not true") => { if (!v) throw new Error(m); };

function enc(pts: number[][]) {
  let s = "", pa = 0, po = 0;
  const one = (v: number) => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { s += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } s += String.fromCharCode(v + 63); };
  for (const [a, o] of pts) { const x = Math.round(a * 1e5), y = Math.round(o * 1e5); one(x - pa); one(y - po); pa = x; po = y; }
  return s;
}
// A small world near Mitzpe Ramon; 0.01 degrees is about 1 km.
const P = (y: number, x: number) => [30.6 + y * 0.01, 34.8 + x * 0.01];
const road = (kind: string, ...pts: number[][]) => kind + enc(pts);
const none = { noRoute: new Shapes([]), zones: new Shapes([]) };
function world(lines: string[], limits = none) {
  const src = { tiles: (l: number[][], each: (i: number, b: ArrayBuffer | null) => void) => { l.forEach((_, i) => each(i, i ? null : new TextEncoder().encode(lines.join("\n")).buffer)); return Promise.resolve(); } };
  return new Roads(src, limits);
}
const box = (y0: number, x0: number, y1: number, x1: number) => new Shapes([{ outer: [[P(y0, x0), P(y0, x1), P(y1, x1), P(y1, x0)]], holes: [] }]);
// Straight highway from (0,0) to (0,10); a dirt track beside it through (1,5).
const highway = road("m0", P(0, 0), P(0, 10)), track = road("t0", P(0, 0), P(1, 5), P(0, 10));

Deno.test("polyline decodes", () => eq(decode(enc([[30.6, 34.8], [30.61234, 34.79999]])), [[30.6, 34.8], [30.61234, 34.79999]]));
Deno.test("tile ids follow the PMTiles curve", () => eq([tileId(0, 0, 0), tileId(1, 0, 0), tileId(1, 0, 1), tileId(1, 1, 1), tileId(1, 1, 0), tileId(2, 0, 0)], [0, 1, 2, 3, 4, 5]));
Deno.test("dirt is taken over the highway beside it", async () => {
  const r = await world([highway, track]).leg(P(0, 0), P(0, 10));
  eq(Math.round(r.dirtM / r.m * 100), 100);
});
Deno.test("a closed track loses to the open road, and is reported when it is the only way", async () => {
  const shut = track.replace("t0", "t2");
  eq((await world([highway, shut]).leg(P(0, 0), P(0, 10))).closedM, 0);
  ok((await world([shut]).leg(P(0, 0), P(0, 10))).closedM > 9000);
});
Deno.test("a firing zone is gone around, and reported when there is no other way", async () => {
  const zones = box(0.5, 4, 1.5, 6);
  eq((await world([highway, track], { ...none, zones }).leg(P(0, 0), P(0, 10))).zoneM, 0);
  ok((await world([track], { ...none, zones }).leg(P(0, 0), P(0, 10))).zoneM > 0);
});
Deno.test("never through a no-route area, not even as the only way", async () => {
  const noRoute = box(0.5, 4, 1.5, 6);
  eq((await world([highway, track], { ...none, noRoute }).leg(P(0, 0), P(0, 10))).dirtM, 0);
  ok((await world([track], { ...none, noRoute }).leg(P(0, 0), P(0, 10))).error);
  eq((await world([track], { ...none, noRoute }).leg(P(1, 5), P(0, 10))).error, "no_route_area");
});
Deno.test("one-way roads are not driven backwards", async () => {
  const w = [road("r4", P(0, 0), P(0, 10)), road("r0", P(0, 0), P(3, 5)), road("r0", P(3, 5), P(0, 10))];
  ok((await world(w).leg(P(0, 1), P(0, 9))).m < 8000);
  ok((await world(w).leg(P(0, 9), P(0, 1))).m > 9000);
});
Deno.test("points in the middle of one road", async () => {
  const r = await world([track]).leg(P(0.2, 1), P(0.8, 4));
  ok(Math.abs(r.m - metres(P(0.2, 1), P(0.8, 4))) < 60); eq(r.line.length, 2);
  const back = await world([track]).leg(P(0.8, 4), P(0.2, 1));
  ok(Math.abs(back.m - r.m) < 1);
});
Deno.test("a click beside an island takes the road that goes somewhere", async () => {
  const r = await world([road("t0", P(0, 0), P(0, 10)), road("t0", P(0.2, 1), P(0.2, 2))]).leg(P(0.15, 1.5), P(0, 9));
  ok(!r.error && r.m > 6000);
});
Deno.test("says why it cannot", async () => {
  const w = world([track]);
  eq((await w.leg([40, -100], P(0, 0))).error, "outside");
  eq((await w.leg(P(0, 0), P(0, 10 + 90))).error, "outside");
  eq((await w.leg(P(5, 5), P(0, 0))).error, "no_road");
  eq((await w.leg([29.6, 34.95], [33.2, 35.7])).error, "too_far");
});
Deno.test("gpx is escaped and has every point", () => {
  const g = gpx('A <b> & "c"', [[30.6, 34.8], [30.61, 34.81]]);
  ok(g.includes("A &lt;b&gt; &amp; &quot;c&quot;")); eq(g.match(/<trkpt /g)!.length, 2);
});
Deno.test("the shipped limits hold Ramallah, not Mitzpe Ramon", async () => {
  const l = limitsFrom(JSON.parse(await Deno.readTextFile(new URL("../offroad-gauges/planner/data/israel-limits.json", import.meta.url))));
  ok(l.noRoute.has([31.9, 35.2])); ok(!l.noRoute.has([30.61, 34.8]));
});
Deno.test("a whole-file answer is dropped unread", async () => {
  const real = globalThis.fetch; let sent = 0;
  globalThis.fetch = ((_: string, o: RequestInit) => {
    const body = new ReadableStream({ pull(c) { sent += 65536; if (o.signal!.aborted) c.error(new Error("aborted")); else c.enqueue(new Uint8Array(65536)); } }, { highWaterMark: 0 });
    return Promise.resolve(new Response(body, { status: 200 }));
  }) as typeof fetch;
  try {
    let threw = false;
    try { await readRange("http://x/", 0, 10); } catch { threw = true; }
    ok(threw); ok(sent <= 131072, `${sent} bytes`);
    threw = false;
    try { await new PMTiles("http://x/").open(); } catch { threw = true; }
    ok(threw);
  } finally { globalThis.fetch = real; }
});

Deno.test("a QR code has its three corners and grows with the text", async () => {
  const { qr } = await import("../offroad-gauges/planner/qr.1.js");
  const m = qr("https://apestudios.app/offroad-gauges/planner/")!;
  const ring = (x: number, y: number) => m[y][x] && m[y + 6][x + 6] && !m[y + 1][x + 1] && m[y + 3][x + 3];
  if (!ring(0, 0) || !ring(m.length - 7, 0) || !ring(0, m.length - 7)) throw new Error("corners");
  if (qr("a".repeat(3000)) !== null || qr("a".repeat(2000))!.length <= m.length) throw new Error("size");
});

Deno.test("the app link carries the line as an encoded polyline", async () => {
  const { routeLink } = await import("../offroad-gauges/planner/route.1.js");
  const u = routeLink("A & b", [[38.5, -120.2], [40.7, -120.95], [43.252, -126.453]]); // Google's own example
  if (u !== "offroadgauges://route?n=A%20%26%20b&l=" + encodeURIComponent("_p~iF~ps|U_ulLnnqC_mqNvxq`@")) throw new Error(u);
});
