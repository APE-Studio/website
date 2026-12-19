/* Road numbers along a route, for the zooms where the map's own tiles do not
 * name smaller roads yet (below 12). Reads `street_labels` of the zoom 12 tiles. */
const Z = 12, RAD = Math.PI / 180;
const tx = (lon) => (lon + 180) / 360 * 2 ** Z, ty = (lat) => (1 - Math.asinh(Math.tan(lat * RAD)) / Math.PI) / 2 * 2 ** Z;

class Pbf {
  constructor(b) { this.b = b; this.p = 0; }
  get more() { return this.p < this.b.length; }
  int() { let r = 0, m = 1, c; do { c = this.b[this.p++]; r += (c & 127) * m; m *= 128; } while (c > 127); return r; }
  bytes() { const n = this.int(); return this.b.subarray(this.p, this.p += n); }
  skip(w) { if (w === 0) this.int(); else if (w === 2) this.bytes(); else this.p += w === 1 ? 8 : 4; }
}
const text = (b) => new TextDecoder().decode(b);

/** [{ref, kind, lines: [[x, y], …]}] in tile units of the whole world at zoom 12. */
export function refs(buf, X, Y) {
  const out = [], t = new Pbf(new Uint8Array(buf));
  while (t.more) {
    const k = t.int(); if (k !== 26) { t.skip(k & 7); continue; }
    const l = new Pbf(t.bytes()), keys = [], vals = [], feats = []; let name = "", size = 4096;
    while (l.more) {
      const f = l.int();
      if (f === 10) name = text(l.bytes());
      else if (f === 18) feats.push(l.bytes());
      else if (f === 26) keys.push(text(l.bytes()));
      else if (f === 34) { const v = new Pbf(l.bytes()); let s = null; while (v.more) { const h = v.int(); if (h === 10) s = text(v.bytes()); else v.skip(h & 7); } vals.push(s); }
      else if (f === 40) size = l.int();
      else l.skip(f & 7);
    }
    if (name !== "street_labels") continue;
    for (const raw of feats) {
      const f = new Pbf(raw), at = {}; let geo = null;
      while (f.more) {
        const h = f.int();
        if (h === 18) { const g = new Pbf(f.bytes()); while (g.more) { const a = keys[g.int()]; at[a] = vals[g.int()]; } }
        else if (h === 34) geo = new Pbf(f.bytes());
        else f.skip(h & 7);
      }
      if (!at.ref || !geo) continue;
      let x = 0, y = 0, line = null; const lines = [];
      while (geo.more) {
        const c = geo.int(), op = c & 7;
        for (let n = c >> 3; n > 0 && op !== 7; n--) {
          const a = geo.int(), b = geo.int(); x += a % 2 ? -(a + 1) / 2 : a / 2; y += b % 2 ? -(b + 1) / 2 : b / 2;
          if (op === 1) lines.push(line = []);
          line.push([X + x / size, Y + y / size]);
        }
      }
      out.push({ ref: at.ref, kind: at.kind, lines });
    }
  }
  return out;
}

/** Numbered places on the road parts of a route: [{ref, kind, at: [lat, lon]}]. */
export async function numbers(parts, read) {
  const spots = [];
  for (const line of parts) {
    let m = 0; const cum = [0];
    for (let i = 1; i < line.length; i++) cum.push(m += Math.hypot((line[i][0] - line[i - 1][0]) * 110540, (line[i][1] - line[i - 1][1]) * 111320 * Math.cos(line[i][0] * RAD)));
    if (m < 150) continue;
    const n = Math.ceil(m / 1500);
    for (let k = 0; k < n; k++) { const want = m * (k + 0.5) / n; let i = 1; while (i < cum.length - 1 && cum[i] < want) i++;
      const t = (want - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); const s = [0, 1].map((j) => line[i - 1][j] + (line[i][j] - line[i - 1][j]) * t);
      s.way = Math.atan2(ty(line[i][0]) - ty(line[i - 1][0]), tx(line[i][1]) - tx(line[i - 1][1])); spots.push(s); }
  }
  const tiles = new Map();
  for (const s of spots) { const X = Math.floor(tx(s[1])), Y = Math.floor(ty(s[0])); tiles.set(`${X}/${Y}`, [X, Y]); }
  if (tiles.size > 60) return [];
  const all = (await Promise.all([...tiles.values()].map(async ([X, Y]) => { const b = await read(Z, X, Y); return b ? refs(b, X, Y) : []; }))).flat();
  const out = [];
  for (const s of spots) {
    const x = tx(s[1]), y = ty(s[0]), near = 45 / (40075017 * Math.cos(s[0] * RAD) / 2 ** Z); // 45 m
    let best = null, low = near;
    for (const r of all) for (const l of r.lines) for (let i = 1; i < l.length; i++) {
      const [ax, ay] = l[i - 1], bx = l[i][0] - ax, by = l[i][1] - ay, q = bx * bx + by * by, t = q ? Math.min(1, Math.max(0, ((x - ax) * bx + (y - ay) * by) / q)) : 0;
      const d = Math.hypot(x - ax - bx * t, y - ay - by * t);
      // Along it, not across it: a road over a bridge is not the one driven.
      if (d < low && Math.abs(Math.sin(Math.atan2(by, bx) - s.way)) < 0.5) { low = d; best = r; }
    }
    if (best) out.push({ ref: best.ref, kind: best.kind, at: s });
  }
  return out;
}
