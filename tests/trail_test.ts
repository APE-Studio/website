// deno test --no-check --no-remote --allow-read tests/trail_test.ts
// The season cases are the iPhone app's own (OpenSeasonTest.swift), same dates.
import { estimate, haystack, placeNote, season, seasonCredit, windows, words } from "../dirt/planner/trail.1.js";
import { limitsFrom, Shapes } from "../dirt/planner/route.1.js";

const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const on = (dates: string | null, y: number, m: number, d: number, source: string | null = "USFS") => season(dates, source, new Date(y, m - 1, d, 12));
const open = (r: string) => ({ text: `Open ${r}`, closed: false, detail: "Season for full-size vehicles, set by the USDA Forest Service." });
const shut = (opens: string, r: string) => ({ text: `Closed now · opens ${opens}`, closed: true, detail: `Open ${r} to full-size vehicles, set by the USDA Forest Service.` });

Deno.test("the first and last day are in season, the days beside them are not", () => {
  const r = "Jul 15 – Oct 30", s = "07/15-10/30";
  eq(on(s, 2026, 7, 14), shut("Jul 15", r)); eq(on(s, 2026, 7, 15), open(r));
  eq(on(s, 2026, 10, 30), open(r)); eq(on(s, 2026, 10, 31), shut("Jul 15", r));
  eq(season(s, "USFS", new Date(2026, 9, 30, 23, 59, 59))!.closed, false);
  eq(season(s, "USFS", new Date(2026, 9, 31, 0, 0, 0))!.closed, true);
});
Deno.test("a window over the new year", () => {
  const r = "May 16 – Mar 14", s = "05/16-03/14";
  for (const [y, m, d] of [[2026, 12, 7], [2026, 12, 31], [2027, 1, 1], [2027, 3, 14], [2027, 5, 16]]) eq(on(s, y, m, d), open(r));
  eq(on(s, 2027, 3, 15), shut("May 16", r)); eq(on(s, 2027, 5, 15), shut("May 16", r));
});
Deno.test("several windows, the current or next one first", () => {
  const g = "01/01-03/30,07/16-09/30,12/02-12/31", winter = "Dec 2 – Mar 30", summer = "Jul 16 – Sep 30";
  eq(on(g, 2026, 12, 7), open(`${winter}, ${summer}`)); eq(on(g, 2027, 2, 1), open(`${winter}, ${summer}`));
  eq(on(g, 2027, 8, 1), open(`${summer}, ${winter}`)); eq(on(g, 2027, 4, 1), shut("Jul 16", `${summer}, ${winter}`));
  eq(on(g, 2027, 10, 1), shut("Dec 2", `${winter}, ${summer}`)); eq(on(g, 2027, 12, 1), shut("Dec 2", `${winter}, ${summer}`));
  eq(windows("01/01-03/31,07/16-12/31"), [{ a: 716, b: 331 }]);
});
Deno.test("February 29 is the last day of February", () => {
  const s = "05/28-02/29";
  eq(on(s, 2026, 12, 7), open("May 28 – Feb 28")); eq(on(s, 2027, 2, 28), open("May 28 – Feb 28"));
  eq(on(s, 2027, 3, 1), shut("May 28", "May 28 – Feb 29")); eq(on(s, 2028, 2, 29), open("May 28 – Feb 29"));
  eq(on(s, 2028, 3, 1), shut("May 28", "May 28 – Feb 28"));
});
Deno.test("no dates never reads as open, and no season says nothing", () => {
  for (const s of [null, "summer", "13/01-02/02", "02/30-03/01", "05/01"]) eq(on(s, 2026, 12, 7)!.text, "Seasonal closures. Check with the Forest Service");
  eq(on(null, 2026, 12, 7, "BLM"), { text: "Seasonal closures. Check with BLM", closed: false, detail: "BLM gives no dates for this trail." });
  eq(on(null, 2026, 12, 7, null), null); eq(season(undefined, undefined), null); eq(on("01/01-12/31", 2026, 12, 7), null);
  eq([seasonCredit("USFS"), seasonCredit("BLM"), seasonCredit(undefined)], ["Season: USDA Forest Service MVUM.", "Season: BLM.", ""]);
});
Deno.test("search ignores punctuation, accents and case", () => {
  const finds = (q: string, ...name: string[]) => words(q).every((w: string) => haystack(...name).includes(w));
  for (const q of ["hells revenge", "hell's revenge", "Hell’s", "hell s revenge", "REVENGE utah", "revenge, hells"]) eq(finds(q, "Hell's Revenge", "Utah"), true);
  eq(finds("ein avdat negev", "Ein-Avdat", "Négev"), true); eq(finds("black bear", "Black-Bear Pass"), true);
  eq(finds("hells canyon", "Hell's Revenge", "Utah"), false); eq(words(" '- "), []);
});
Deno.test("driving time as the app prints it", () => eq([35, 60, 65, 995].map(estimate), ["35m", "1h", "1h 05m", "16h 35m"]));
Deno.test("a place in a firing zone warns; a closed area and a hidden zone do not", async () => {
  const j = JSON.parse(await Deno.readTextFile(new URL("../dirt/planner/data/israel-limits.json", import.meta.url)));
  const l = { ...limitsFrom(j), shownZones: new Shapes(j.zones.filter((z: { hidden?: number }) => !z.hidden)) };
  eq(placeNote([31.9, 35.2], l), "closed"); eq(placeNote([30.61, 34.8], l), null); eq(placeNote([38.57, -109.55], l), null); eq(placeNote([30.61, 34.8], null), null);
  eq(j.zones.some((z: { hidden?: number }) => z.hidden), true);
  const mid = (z: { outer: number[][][] }) => { const r = z.outer[0]; for (let i = 2; i < r.length; i++) { const p = [0, 1].map((k) => (r[0][k] + r[i - 1][k] + r[i][k]) / 3); if (new Shapes([z as never]).has(p)) return p; } };
  eq(placeNote(mid(j.zones.find((z: { hidden?: number }) => !z.hidden))!, l), "zone");
  eq(placeNote(mid(j.zones.find((z: { hidden?: number }) => z.hidden))!, l), "closed");
});
