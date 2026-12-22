/* Which trails the planner shows and in what order, the same as the iPhone app:
 * the length and difficulty filter (PlanMapFilter.swift, KmBand) and Explore's
 * orders (ExploreOrder). Pure, so tests/filter_test.ts pins it. */
import { metres } from "./route.2.js";

/** In km: the first number is in the band, the second is not. The mile words
 * are the same edges, to one decimal. `short` is what fits a filter button. */
export const BANDS = [
  { id: "lt25", from: 0, to: 25, km: "<25 km", mi: "<15.5 mi" },
  { id: "25_60", from: 25, to: 60, km: "25–60 km", mi: "15.5–37.3 mi", short: { km: "25–60", mi: "15.5–37.3" } },
  { id: "60plus", from: 60, to: Infinity, km: "60+ km", mi: "37.3+ mi" },
];
export const LEVELS = [["easy", "Easy"], ["medium", "Medium"], ["hard", "Hard"]];
export const ORDERS = [["nearest", "Nearest first"], ["length", "Shortest first"], ["difficulty", "Easiest first"]];

/** A filter is {band: an id or null, levels: [ids]}. No levels means any. */
export const ANY = { band: null, levels: [] };
export const count = (f) => (f.band ? 1 : 0) + (f.levels.length ? 1 : 0);

/** A trail with no difficulty is unknown, so any difficulty pick leaves it out. */
export function admits(f, t) {
  const b = BANDS.find((x) => x.id === f.band), km = t.m / 1000;
  return (!b || (km >= b.from && km < b.to)) && (!f.levels.length || f.levels.includes(t.d));
}

/** Picks or drops a level. All three are the same as any. */
export function toggle(levels, d) {
  const next = LEVELS.map(([id]) => id).filter((id) => levels.includes(id) !== (id === d));
  return next.length === LEVELS.length ? [] : next;
}

/** "Easy, Hard · 25–60 km" */
export function summary(f, miles) {
  const b = BANDS.find((x) => x.id === f.band);
  return [LEVELS.filter(([id]) => f.levels.includes(id)).map(([, name]) => name).join(", "), b?.[miles ? "mi" : "km"]].filter(Boolean).join(" · ");
}

const byId = (a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
const rank = (t) => { const i = LEVELS.findIndex(([id]) => id === t.d); return i < 0 ? LEVELS.length : i; };
/** Metres from `p` to the closest point of the trail's line, or to its start
 * when the map has no line for it. */
export const away = (t, p, hasLine) => {
  if (!hasLine(t)) return metres(p, t.at);
  let best = Infinity;
  for (const q of t.line) best = Math.min(best, metres(p, q));
  return best;
};
/** Ties go by id, so one view always has one order. */
export function sorted(trails, order, middle, hasLine = () => false) {
  if (order === "length") return [...trails].sort((a, b) => a.m - b.m || byId(a, b));
  if (order === "difficulty") return [...trails].sort((a, b) => rank(a) - rank(b) || a.m - b.m || byId(a, b));
  return trails.map((t) => ({ t, d: away(t, middle, hasLine) })).sort((a, b) => a.d - b.d || byId(a.t, b.t)).map((x) => x.t);
}

// A view is {w, e, s, n}. The map repeats round the world, so it can run past 180.
const turns = (x0, x1, v) => [-360, 0, 360].filter((k) => x1 + k >= v.w && x0 + k <= v.e);
export const dotIn = ([y, x], v) => y >= v.s && y <= v.n && turns(x, x, v).length > 0;

/** Whether any part of a line of [lat, lon] lies in the view. */
export function lineIn(line, v) {
  let s = Infinity, n = -Infinity, w = Infinity, e = -Infinity;
  for (const [y, x] of line) { s = Math.min(s, y); n = Math.max(n, y); w = Math.min(w, x); e = Math.max(e, x); }
  if (n < v.s || s > v.n) return false;
  return turns(w, e, v).some((k) => {
    for (let i = 0; i < line.length; i++) {
      const [y, x] = line[i], [y0, x0] = line[i && i - 1];
      // What is left of the piece once each side of the view has cut it.
      let a = 0, b = 1;
      for (const [d, room] of [[x0 - x, x0 + k - v.w], [x - x0, v.e - x0 - k], [y0 - y, y0 - v.s], [y - y0, v.n - y0]]) {
        if (d === 0) { if (room < 0) b = -1; } else if (d < 0) a = Math.max(a, room / d); else b = Math.min(b, room / d);
      }
      if (a <= b) return true;
    }
    return false;
  });
}

/** The starts to bring into view when none is: the nearest, and up to two more
 * within one and a half times its distance. */
export function nearestFew(trails, p) {
  const all = trails.map((t) => [metres(p, t.at), t.at]).sort((a, b) => a[0] - b[0]);
  return all.slice(0, 3).filter(([d]) => d <= all[0][0] * 1.5).map(([, at]) => at);
}

/** Where a list that changed should keep the reader: the row they were on, or
 * the next one down that is still listed, else the top. */
export function keepPlace(before, after, at) {
  const left = new Set(after);
  return before.slice(Math.max(0, before.indexOf(at))).find((id) => left.has(id)) ?? null;
}

/** The town the planner falls back on, [lat, lon]. */
export const MOAB = [38.6, -109.55];
/** Further than a long day's drive is not "near": from Israel the nearest trail
 * we show is in England, 3,564 km away (website#108). */
export const REACH = 1e6;
/** Where "Show the nearest" goes from `p`: {near: the starts to show, moab: true
 * when `p` is unknown or has nothing in reach, and they are Moab's instead}. */
export function nearestTo(trails, p) {
  const near = p ? nearestFew(trails, p) : [];
  if (near.length && metres(p, near[0]) <= REACH) return { near, moab: false };
  return { near: nearestFew(trails, MOAB), moab: true };
}
