/* Draws a route between clicked points along mapped roads, in the browser
 * (website#72). Roads come from the region's `ways` file (offroad-dashboard
 * tools/ways, ADR-93): zoom 14 tiles of text, one edge a line,
 * `<class><flags><polyline>`; edges meet where their end points are equal and
 * an edge is written whole into every tile it touches.
 *
 * Points are [lat, lon]. Dirt first: a paved kilometre costs more than a dirt
 * one, so the line leaves the highway when a track goes the same way. */

export const ZOOM = 14;
const ROUNDABOUT = 1, CLOSED = 2, ONEWAY = 4;
/** What a metre costs, by class: track, minor road, main road, motorway. */
export const COST = { t: 1, r: 1.7, p: 3, m: 5 };
/** km/h, for "about" times. */
const SPEED = { t: 20, r: 35, p: 60, m: 85 };
/** Used only when there is no reasonable other way, and always warned about. */
const CLOSED_COST = 12, ZONE_COST = 10;
/** Roads joined to less than this are an island: a gated yard, a field loop. */
const ISLAND_M = 8000;
export const SNAP_M = 1500;
export const MAX_LEG_M = 90_000;

const RAD = Math.PI / 180;
export function metres(a, b) {
  const x = (b[1] - a[1]) * 111320 * Math.cos((a[0] + b[0]) / 2 * RAD), y = (b[0] - a[0]) * 110540;
  return Math.hypot(x, y);
}

export function decode(s) {
  const out = [];
  let i = 0, lat = 0, lon = 0;
  const next = () => {
    let r = 0, shift = 0;
    while (i < s.length) {
      const b = s.charCodeAt(i++) - 63;
      if (b < 0 || shift > 30) return NaN;
      r |= (b & 31) << shift; shift += 5;
      if (b < 32) return r & 1 ? ~(r >> 1) : r >> 1;
    }
    return NaN;
  };
  while (i < s.length) {
    const a = next(), b = next();
    if (Number.isNaN(a) || Number.isNaN(b)) break;
    out.push([(lat += a) / 1e5, (lon += b) / 1e5]);
  }
  return out;
}

// ---- places a route may not go, or is warned about

function inRing(p, r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    const a = r[i], b = r[j];
    if ((a[0] > p[0]) !== (b[0] > p[0]) && p[1] < (b[1] - a[1]) * (p[0] - a[0]) / (b[0] - a[0]) + a[1]) c = !c;
  }
  return c;
}

export class Shapes {
  /** list: [{outer: [ring], holes: [ring]}] */
  constructor(list) {
    this.grid = new Map();
    for (const s of list) {
      let a = 90, b = -90, c = 180, d = -180;
      for (const r of s.outer) for (const p of r) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); c = Math.min(c, p[1]); d = Math.max(d, p[1]); }
      const shape = { ...s, box: [a, b, c, d] };
      for (let y = Math.floor(a * 20); y <= Math.floor(b * 20); y++)
        for (let x = Math.floor(c * 20); x <= Math.floor(d * 20); x++) {
          const k = y * 10000 + x;
          this.grid.has(k) ? this.grid.get(k).push(shape) : this.grid.set(k, [shape]);
        }
    }
  }
  has(p) {
    const l = this.grid.get(Math.floor(p[0] * 20) * 10000 + Math.floor(p[1] * 20));
    return !!l && l.some((s) => p[0] >= s.box[0] && p[0] <= s.box[1] && p[1] >= s.box[2] && p[1] <= s.box[3] &&
      s.outer.some((r) => inRing(p, r)) && !s.holes.some((r) => inRing(p, r)));
  }
  /** Does a line go inside? Looks at most 50 m apart, as the phones do. */
  crosses(line) {
    for (let i = 1; i < line.length; i++) {
      const a = line[i - 1], b = line[i], n = Math.max(1, Math.ceil(metres(a, b) / 50));
      for (let k = 0; k < n; k++) if (this.has([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n])) return true;
    }
    return line.length > 0 && this.has(line.at(-1));
  }
}

/** Israel, the West Bank and the Golan: plan-day's SERVICE ring. */
export const SERVICE = [[31.22, 34.26], [29.48, 34.88], [29.50, 34.98], [30.40, 35.17], [30.95, 35.42],
  [31.30, 35.48], [31.80, 35.56], [32.40, 35.58], [32.66, 35.60], [32.72, 35.82], [33.00, 35.89],
  [33.32, 35.83], [33.34, 35.74], [33.25, 35.59], [33.11, 35.52], [33.11, 35.08], [32.80, 34.90],
  [31.62, 34.48], [31.52, 34.55], [31.38, 34.39], [31.25, 34.29]];
export const inService = (p) => inRing(p, SERVICE);

// ---- the graph

export function tileOf(p, z = ZOOM) {
  const n = 2 ** z;
  return [Math.floor((p[1] + 180) / 360 * n), Math.floor((1 - Math.asinh(Math.tan(p[0] * RAD)) / Math.PI) / 2 * n)];
}

const key = (p) => Math.round(p[0] * 1e5) * 1e8 + Math.round(p[1] * 1e5);
const cell = (lat, lon) => Math.floor(lat * 250) * 1e6 + Math.floor(lon * 250);

export class Roads {
  /** source: a PMTiles; limits: {noRoute: Shapes, zones: Shapes} */
  constructor(source, limits) {
    this.source = source; this.limits = limits;
    this.loaded = new Map(); this.seen = new Set(); this.nodes = new Map(); this.cells = new Map();
    this.up = new Map(); this.size = new Map();
  }

  add(text) {
    for (const line of text.split("\n")) {
      if (line.length < 4 || this.seen.has(line)) continue;
      this.seen.add(line);
      const cls = line[0], flags = line.charCodeAt(1) - 48, pts = decode(line.slice(2));
      if (!(cls in COST) || pts.length < 2 || !(flags >= 0 && flags < 8)) continue;
      if (!pts.every(inService) || this.limits.noRoute.crosses(pts)) continue;
      const cum = [0];
      for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + metres(pts[i - 1], pts[i]));
      const e = { cls, pts, cum, len: cum.at(-1), closed: !!(flags & CLOSED), oneway: !!(flags & (ONEWAY | ROUNDABOUT)), zone: this.limits.zones.crosses(pts) };
      e.rate = COST[cls] * (e.closed ? CLOSED_COST : 1) * (e.zone ? ZONE_COST : 1);
      const a = key(pts[0]), b = key(pts.at(-1));
      this.#join(a, b, e.len);
      e.a = a; e.b = b;
      this.#out(a, e, true);
      if (!e.oneway) this.#out(b, e, false);
      const cells = new Set();
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1], q = pts[i], n = Math.max(1, Math.ceil((cum[i] - cum[i - 1]) / 150));
        for (let k = 0; k <= n; k++) cells.add(cell(p[0] + (q[0] - p[0]) * k / n, p[1] + (q[1] - p[1]) * k / n));
      }
      for (const c of cells) this.cells.has(c) ? this.cells.get(c).push(e) : this.cells.set(c, [e]);
    }
  }
  #root(n) {
    let r = n;
    for (let u; (u = this.up.get(r)) !== undefined;) r = u;
    while (n !== r) { const u = this.up.get(n); this.up.set(n, r); n = u; }
    return r;
  }
  #join(a, b, len) {
    let x = this.#root(a), y = this.#root(b);
    const sx = this.size.get(x) ?? 0, sy = this.size.get(y) ?? 0;
    if (x === y) { this.size.set(x, sx + len); return; }
    if (sx < sy) [x, y] = [y, x];
    this.up.set(y, x); this.size.set(x, sx + sy + len);
  }
  #island(e) { return this.size.get(this.#root(e.a)) < ISLAND_M; }
  #out(n, e, fwd) { this.nodes.has(n) ? this.nodes.get(n).push([e, fwd]) : this.nodes.set(n, [[e, fwd]]); }

  /** Every road in the box that holds the points, grown by `pad` metres. */
  async load(points, pad, signal) {
    let a = 90, b = -90, c = 180, d = -180;
    for (const p of points) { a = Math.min(a, p[0]); b = Math.max(b, p[0]); c = Math.min(c, p[1]); d = Math.max(d, p[1]); }
    const dy = pad / 110540, dx = pad / (111320 * Math.cos(a * RAD));
    const [x0, y0] = tileOf([b + dy, c - dx]), [x1, y1] = tileOf([a - dy, d + dx]);
    const want = [], wait = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const k = x * 20000 + y;
      this.loaded.has(k) ? wait.push(this.loaded.get(k)) : want.push([ZOOM, x, y]);
    }
    if (want.length) {
      const text = new TextDecoder();
      const job = this.source.tiles(want, (_, buf) => { if (buf) this.add(text.decode(buf)); }, signal);
      const keys = want.map(([, x, y]) => x * 20000 + y);
      for (const k of keys) this.loaded.set(k, job);
      job.catch(() => { for (const k of keys) this.loaded.delete(k); });
      wait.push(job);
    }
    await Promise.all(wait);
  }

  /** The nearest place on a road: {e, at (metres along), p, d}. A closed road
   *  counts as 150 m further and an island as 600 m, so a click near both takes
   *  the road that goes somewhere. */
  snap(p, max = SNAP_M) {
    let best = null;
    const r = Math.ceil(max / 350), cy = Math.floor(p[0] * 250), cx = Math.floor(p[1] * 250), done = new Set();
    const kx = 111320 * Math.cos(p[0] * RAD), ky = 110540;
    for (let ring = 0; ring <= r; ring++) {
      if (best && best.score < (ring - 1) * 370) break;
      for (let y = -ring; y <= ring; y++) for (let x = -ring; x <= ring; x++) {
        if (Math.max(Math.abs(x), Math.abs(y)) !== ring) continue;
        for (const e of this.cells.get((cy + y) * 1e6 + cx + x) ?? []) {
          if (done.has(e)) continue;
          done.add(e);
          const extra = (e.closed ? 150 : 0) + (this.#island(e) ? 600 : 0);
          for (let i = 1; i < e.pts.length; i++) {
            const a = e.pts[i - 1], b = e.pts[i];
            const bx = (b[1] - a[1]) * kx, by = (b[0] - a[0]) * ky, px = (p[1] - a[1]) * kx, py = (p[0] - a[0]) * ky;
            const l2 = bx * bx + by * by, t = l2 ? Math.min(1, Math.max(0, (px * bx + py * by) / l2)) : 0;
            const d = Math.hypot(px - bx * t, py - by * t), score = d + extra;
            if (d <= max && (!best || score < best.score))
              best = { e, at: e.cum[i - 1] + t * (e.cum[i] - e.cum[i - 1]), p: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t], d, score };
          }
        }
      }
    }
    return best;
  }

  /** Cheapest way between two snapped places, or null. */
  path(from, to) {
    const goal = to.p, done = new Set(), best = new Map(), heap = new Heap();
    let end = null, endCost = Infinity;
    const push = (n, cost, prev, e, fwd, a, b) => {
      if (done.has(n) || cost >= (best.get(n)?.cost ?? Infinity)) return;
      best.set(n, { cost, prev, e, fwd, a, b });
      const p = fwd ? e.pts.at(-1) : e.pts[0];
      heap.push(cost + metres(p, goal), n);
    };
    const finish = (cost, prev, e, fwd, a, b) => { if (cost < endCost) { endCost = cost; end = { prev, e, fwd, a, b }; } };
    const S = from.e, T = to.e;
    if (S === T && (to.at >= from.at || !S.oneway)) finish(Math.abs(to.at - from.at) * S.rate, null, S, to.at >= from.at, from.at, to.at);
    push(S.b, (S.len - from.at) * S.rate, null, S, true, from.at, S.len);
    if (!S.oneway) push(S.a, from.at * S.rate, null, S, false, from.at, 0);
    for (let top; (top = heap.pop());) {
      const [score, n] = top;
      if (score >= endCost) break;
      if (done.has(n)) continue;
      done.add(n);
      const c = best.get(n).cost;
      if (n === T.a) finish(c + to.at * T.rate, n, T, true, 0, to.at);
      if (n === T.b && !T.oneway) finish(c + (T.len - to.at) * T.rate, n, T, false, T.len, to.at);
      for (const [e, fwd] of this.nodes.get(n) ?? []) push(fwd ? e.b : e.a, c + e.len * e.rate, n, e, fwd, fwd ? 0 : e.len, fwd ? e.len : 0);
    }
    if (!end) return null;
    const steps = [end];
    for (let n = end.prev; n !== null && n !== undefined;) { const s = best.get(n); steps.push(s); n = s.prev; }
    return steps.reverse();
  }

  /** One leg: {line, km by class, closedM, zoneM, minutes}, or {error}. */
  async leg(a, b, signal) {
    for (const p of [a, b]) {
      if (!inService(p)) return { error: "outside" };
      if (this.limits.noRoute.has(p)) return { error: "no_route_area" };
    }
    const gap = metres(a, b);
    if (gap > MAX_LEG_M) return { error: "too_far" };
    let found = null, s, t;
    for (const pad of [Math.max(2500, gap * 0.25), Math.max(9000, gap * 0.7)]) {
      await this.load([a, b], pad, signal);
      s = this.snap(a); t = this.snap(b);
      if (s && t && (found = this.path(s, t))) break;
    }
    if (!s || !t) return { error: "no_road", which: s ? 1 : 0 };
    return found ? summary(found, s, t) : { error: "no_way" };
  }
}

function piece(e, a, b) {
  const back = a > b, [lo, hi] = back ? [b, a] : [a, b], out = [];
  const at = (m) => {
    let i = 1;
    while (i < e.cum.length - 1 && e.cum[i] < m) i++;
    const l = e.cum[i] - e.cum[i - 1], t = l ? (m - e.cum[i - 1]) / l : 0, p = e.pts[i - 1], q = e.pts[i];
    return [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  };
  out.push(at(lo));
  for (let i = 0; i < e.pts.length; i++) if (e.cum[i] > lo + 0.01 && e.cum[i] < hi - 0.01) out.push(e.pts[i]);
  out.push(at(hi));
  return back ? out.reverse() : out;
}

function summary(steps, s, t) {
  const r = { line: [], parts: [], m: 0, dirtM: 0, closedM: 0, zoneM: 0, minutes: 0, from: s.p, to: t.p };
  for (const { e, a, b } of steps) {
    const len = Math.abs(b - a);
    if (len < 0.01 && steps.length > 1) continue;
    const pts = piece(e, a, b);
    r.line.push(...(r.line.length ? pts.slice(1) : pts));
    // Runs of road and of dirt, for the two colours.
    const dirt = e.cls === "t", run = r.parts.at(-1);
    if (run?.dirt === dirt) run.line.push(...pts.slice(1)); else r.parts.push({ dirt, line: pts });
    r.m += len; r.minutes += len / 1000 / SPEED[e.cls] * 60;
    if (e.cls === "t") r.dirtM += len;
    if (e.closed) r.closedM += len;
    if (e.zone) r.zoneM += len;
  }
  return r;
}

class Heap {
  #h = [];
  push(c, v) {
    const h = this.#h; let i = h.length; h.push([c, v]);
    while (i) { const p = (i - 1) >> 1; if (h[p][0] <= c) break; h[i] = h[p]; i = p; }
    h[i] = [c, v];
  }
  pop() {
    const h = this.#h, top = h[0], x = h.pop();
    if (h.length) {
      let i = 0;
      for (;;) {
        let k = 2 * i + 1; if (k >= h.length) break;
        if (k + 1 < h.length && h[k + 1][0] < h[k][0]) k++;
        if (h[k][0] >= x[0]) break;
        h[i] = h[k]; i = k;
      }
      h[i] = x;
    }
    return top;
  }
}

// ---- files

const xml = (s) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, "");
/** Same shape as the app's own export (PlanGPX), so the app imports it.
 * `ele`: metres, one per point; without it the file has no heights. */
export function gpx(name, line, credit = "© OpenStreetMap contributors · planned route", ele = null) {
  const high = ele?.length === line.length ? (i) => `<ele>${ele[i].toFixed(1)}</ele>` : () => "";
  const pts = line.map((p, i) => `<trkpt lat="${p[0].toFixed(6)}" lon="${p[1].toFixed(6)}">${high(i)}</trkpt>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="Dirt" xmlns="http://www.topografix.com/GPX/1/1">\n<metadata><name>${xml(name)}</name><desc>${xml(credit)}</desc></metadata>\n<trk><name>${xml(name)}</name><trkseg>\n${pts}\n</trkseg></trk></gpx>\n`;
}

export function limitsFrom(json) {
  return {
    noRoute: new Shapes(json.no_route.map(([outer, ...holes]) => ({ outer: [outer], holes }))),
    zones: new Shapes(json.zones),
  };
}

/** The link that opens a line in the iPhone app: an encoded polyline, 5 decimals. */
export function routeLink(name, line) {
  let l = "", y = 0, x = 0;
  const put = (v) => { v = v < 0 ? ~(v << 1) : v << 1; while (v >= 32) { l += String.fromCharCode((32 | (v & 31)) + 63); v >>= 5; } l += String.fromCharCode(v + 63); };
  for (const [lat, lon] of line) { const a = Math.round(lat * 1e5), b = Math.round(lon * 1e5); put(a - y); put(b - x); y = a; x = b; }
  return `offroadgauges://route?n=${encodeURIComponent(name)}&l=${encodeURIComponent(l)}`;
}
