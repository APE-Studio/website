/* What the planner says about a trail or a place, the same as the iPhone app:
 * open season (OpenSeason.swift), search (ExploreSearch.swift), driving time
 * (formatEstimate) and the firing-zone answer (PlaceDrive). Pure, so
 * tests/trail_test.ts pins it. */

const MONTH = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const leap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;

// A day is month * 100 + day, so days compare as numbers.
const JAN1 = 101, DEC31 = 1231;
/** February 29 is February 28 in a year without one. */
const inYear = (md, y) => md === 229 && !leap(y) ? 228 : md;
const label = (md, y) => { const d = inYear(md, y); return `${MONTH[Math.floor(d / 100) - 1]} ${d % 100}`; };

function monthDay(s) {
  const p = /^(\d\d)\/(\d\d)$/.exec(s), m = p && +p[1], d = p && +p[2];
  return p && m >= 1 && m <= 12 && d >= 1 && d <= DAYS[m - 1] ? m * 100 + d : null;
}

/** "MM/DD-MM/DD", or several with commas, as [{a, b}]; null for anything else. */
export function windows(text) {
  if (!text?.trim()) return null;
  let out = [];
  for (const part of text.split(",")) {
    const ends = part.trim().split("-").map(monthDay);
    if (ends.length !== 2 || ends.includes(null)) return null;
    out.push({ a: ends[0], b: ends[1] });
  }
  // One that ends on December 31 and one that starts on January 1 are one window.
  const i = out.find((w) => w.b === DEC31 && w.a !== JAN1), j = out.find((w) => w.a === JAN1 && w.b !== DEC31);
  if (i && j) out = [...out.filter((w) => w !== i && w !== j), { a: i.a, b: j.b }];
  return out.sort((v, w) => v.a - w.a);
}

/** {text, closed, detail} for the visitor's own `today`, or null with no season
 * (or one that is all year). Dates we cannot read never count as open. */
export function season(dates, source, today = new Date()) {
  if (dates == null && source == null) return null;
  const blm = source === "BLM", by = blm ? "BLM" : "the USDA Forest Service", all = windows(dates);
  if (!all) return blm
    ? { text: "Seasonal closures. Check with BLM", closed: false, detail: "BLM gives no dates for this trail." }
    : { text: "Seasonal closures. Check with the Forest Service", closed: false, detail: "The Forest Service gives no dates for this trail." };
  if (all.length === 1 && all[0].a === JAN1 && all[0].b === DEC31) return null;
  const year = today.getFullYear(), t = (today.getMonth() + 1) * 100 + today.getDate();
  // Each window's run that is on now, or its next one: `y` is the year it starts in.
  const runs = all.map(({ a, b }) => {
    const s = inYear(a, year), e = inYear(b, year), wraps = b < a;
    const on = wraps ? t >= s || t <= e : s <= t && t <= e;
    const y = on ? (wraps && t <= e ? year - 1 : year) : s > t ? year : year + 1;
    return { on, y, start: inYear(a, y), opens: label(a, y), range: `${label(a, y)} – ${label(b, wraps ? y + 1 : y)}` };
  }).sort((v, w) => v.y - w.y || v.start - w.start);
  const ranges = runs.map((r) => r.range).join(", ");
  return runs[0].on
    ? { text: `Open ${ranges}`, closed: false, detail: `Season for full-size vehicles, set by ${by}.` }
    : { text: `Closed now · opens ${runs[0].opens}`, closed: true, detail: `Open ${ranges} to full-size vehicles, set by ${by}.` };
}

/** The Forest Service's season data is CC BY: a trail that shows it names it. */
export const seasonCredit = (source) => ({ USFS: "Season: USDA Forest Service MVUM.", BLM: "Season: BLM." })[source] ?? "";

/** Lower case, no accents, punctuation as spaces. */
const fold = (s) => s.normalize("NFKD").replace(/\p{Mn}/gu, "").toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim();
export const words = (q) => fold(q).split(" ").filter(Boolean);
/** What `words` are looked for in. A name with an apostrophe goes in twice, so
 * "hells", "hell's" and "hell s" all find Hell's Revenge. */
export const haystack = (...parts) => {
  const s = parts.filter(Boolean).join(" ");
  return `${fold(s)} ${fold(s.replace(/['’‘ʼ`´]/g, ""))}`;
};

/** Minutes as the app prints them: 35m, 2h, 1h 05m. */
export function estimate(min) {
  const h = Math.floor(min / 60), m = min % 60;
  return h === 0 ? `${m}m` : m === 0 ? `${h}h` : `${h}h ${String(m).padStart(2, "0")}m`;
}

/** "zone" in an army firing zone, "closed" where we give no directions, else null.
 * A hidden zone lies on a closed area and answers as one; where a firing zone
 * and a closed area overlap, the warning wins. */
export function placeNote(p, limits) {
  if (!limits) return null;
  return limits.shownZones.has(p) ? "zone" : limits.noRoute.has(p) || limits.zones.has(p) ? "closed" : null;
}
