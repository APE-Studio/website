// deno test --no-check --no-remote --allow-read tests/filter_test.ts
// Bands, levels and orders: the iPhone app's own cases (PlanMapFilterTest, ExploreSortTest).
import { admits, ANY, BANDS, count, dotIn, keepPlace, LEVELS, lineIn, MOAB, nearestFew, nearestTo, ORDERS, sorted, summary, toggle } from "../dirt/planner/filter.2.js";

const eq = (a: unknown, b: unknown) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} != ${JSON.stringify(b)}`); };
const t = (id: string, km: number, d?: string, at = [0, 0]) => ({ id, m: km * 1000, d, at });
const ids = (l: { id: string }[]) => l.map((x) => x.id);

Deno.test("no filter lets everything in, even without a difficulty", () => {
  eq(count(ANY), 0); eq(admits(ANY, t("a", 3)), true);
});
Deno.test("a band holds its first km and not its last", () => {
  const f = { band: "25_60", levels: [] };
  eq([24.9, 25, 59.9, 60].map((km) => admits(f, t("a", km, "easy"))), [false, true, true, false]);
  eq([0.4, 25, 60, 900].map((km) => BANDS.filter((b) => admits({ band: b.id, levels: [] }, t("a", km))).map((b) => b.id)), [["lt25"], ["25_60"], ["60plus"], ["60plus"]]);
});
Deno.test("a trail with no difficulty is out once one is picked", () => {
  const f = { band: null, levels: ["easy", "hard"] };
  eq([admits(f, t("a", 9, "easy")), admits(f, t("b", 9, "medium")), admits(f, t("c", 9))], [true, false, false]);
});
Deno.test("count and words", () => {
  const f = { band: "lt25", levels: ["hard", "easy"] };
  eq(count(f), 2); eq(summary(f, false), "Easy, Hard · <25 km"); eq(summary(f, true), "Easy, Hard · <15.5 mi");
  eq(summary(ANY, true), "");
  eq(BANDS.map((b) => b.mi), ["<15.5 mi", "15.5–37.3 mi", "37.3+ mi"]); eq(LEVELS.map((l) => l[1]), ["Easy", "Medium", "Hard"]);
  eq(ORDERS.map((o) => o[1]), ["Nearest first", "Shortest first", "Easiest first"]);
});
Deno.test("levels toggle in order; all three are any", () => {
  eq(toggle([], "hard"), ["hard"]); eq(toggle(["hard"], "easy"), ["easy", "hard"]);
  eq(toggle(["hard"], "hard"), []); eq(toggle(["easy", "hard"], "medium"), []);
});
Deno.test("shortest first, ties by id", () => {
  eq(ids(sorted([t("c", 30, "easy"), t("b", 5, "hard"), t("a", 30), t("d", 0.4, "medium")], "length")), ["d", "b", "a", "c"]);
});
Deno.test("easiest first by level, then length, then id; no difficulty last", () => {
  eq(ids(sorted([t("h1", 4, "hard"), t("n", 1), t("m", 9, "medium"), t("e2", 20, "easy"), t("e1", 8, "easy"), t("h0", 4, "hard")], "difficulty")), ["e1", "e2", "m", "h0", "h1", "n"]);
});
Deno.test("nearest is to the closest point of a line, or the start without one", () => {
  const far = { ...t("far", 9, "easy", [10, 10]), line: [[10, 10], [0.1, 0.1]] }, near = t("near", 9, "easy", [1, 1]), tie = t("a", 1, "easy", [1, 1]);
  eq(ids(sorted([near, far, tie], "nearest", [0, 0], (x: { line?: unknown }) => !!x.line)), ["far", "a", "near"]);
  eq(ids(sorted([near, far, tie], "nearest", [0, 0])), ["a", "near", "far"]);
});
Deno.test("what is in the view", () => {
  const v = { w: -10, e: 10, s: -10, n: 10 };
  eq([dotIn([0, 0], v), dotIn([11, 0], v), dotIn([0, 11], v)], [true, false, false]);
  eq(lineIn([[-20, 0], [20, 0]], v), true); // across, no point inside
  eq(lineIn([[0, 11], [11, 0]], v), true); // cuts a corner
  eq(lineIn([[0, 25], [25, 0]], v), false); // its box touches the view, it does not
  eq(lineIn([[5, 5], [6, 6]], v), true); eq(lineIn([[20, 0], [30, 0]], v), false);
  eq(dotIn([0, -175], { w: 170, e: 190, s: -5, n: 5 }), true); // past the date line
  eq(lineIn([[0, -175], [1, -174]], { w: 170, e: 190, s: -5, n: 5 }), true);
});
Deno.test("the nearest start, and others about as near", () => {
  const all = [t("a", 1, "easy", [0, 10]), t("b", 1, "easy", [0, 12]), t("c", 1, "easy", [0, 40]), t("d", 1, "easy", [0, 14])];
  eq(nearestFew(all, [0, 0]), [[0, 10], [0, 12], [0, 14]]); eq(nearestFew(all.slice(2, 3), [0, 0]), [[0, 40]]); eq(nearestFew([], [0, 0]), []);
});
Deno.test("the reader keeps their row, or the next one still there", () => {
  eq(keepPlace(["a", "b", "c", "d"], ["d", "b", "x"], "b"), "b"); eq(keepPlace(["a", "b", "c", "d"], ["d", "a"], "b"), "d");
  eq(keepPlace(["a", "b"], ["a"], "b"), null);
});
Deno.test("on the real list: every trail has a level and is in one band, both ways in", async () => {
  const all = JSON.parse(await Deno.readTextFile(new URL("../dirt/planner/data/trails.json", import.meta.url)));
  for (const x of all) eq([BANDS.filter((b) => admits({ band: b.id, levels: [] }, x)).length, LEVELS.filter(([d]) => admits({ band: null, levels: [d] }, x)).length], [1, 1]);
  for (const b of BANDS) for (const [d] of LEVELS) if (!all.some((x: unknown) => admits({ band: b.id, levels: [d] }, x))) throw new Error(`${b.id} ${d}: none`);
});
Deno.test("show the nearest: by the visitor, or Moab when unknown or too far", () => {
  const moab = t("m", 9, "hard", MOAB), england = t("e", 9, "easy", [52.6, 0]), all = [england, moab];
  eq(nearestTo(all, [51.5, -0.1]), { near: [england.at], moab: false });
  eq(nearestTo(all, [32.1, 34.8]), { near: [MOAB], moab: true }); // Israel: England is 3,500 km away
  eq(nearestTo(all, null), { near: [MOAB], moab: true });
  eq(nearestTo([england], null), { near: [england.at], moab: true }); // a filter that leaves none at Moab
  eq(nearestTo([], null), { near: [], moab: true });
});
