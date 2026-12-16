// deno run -A tests/planner_live.ts : real legs over the live Israel file.
import { PMTiles } from "../offroad-gauges/planner/pmtiles.1.js";
import { limitsFrom, Roads } from "../offroad-gauges/planner/route.1.js";
const limits = limitsFrom(JSON.parse(await Deno.readTextFile(new URL("../offroad-gauges/planner/data/israel-limits.1.json", import.meta.url))));
const url = "https://lzyjffhxkwlbhahsqzko.supabase.co/storage/v1/object/public/maps/regions/israel/israel-ways-20261214.pmtiles";
const legs: Record<string, number[][]> = {
  "OffWays pair, Beersheba to Meitar": [[31.2106, 34.7964], [31.3751, 34.9612]],
  "Mitzpe Ramon to the crater floor": [[30.6100, 34.8010], [30.5800, 34.8900]],
  "Judean Desert, Arad to Dead Sea side": [[31.2560, 35.2100], [31.3150, 35.3400]],
  "Golan": [[32.9900, 35.7000], [33.0600, 35.7700]],
  "Ben Shemen forest": [[31.9500, 34.9400], [31.9400, 35.0000]],
  "long, Arava": [[29.9177, 34.9982], [30.5000, 35.1500]],
  "in Ramallah": [[31.9000, 35.2000], [31.9400, 35.0000]],
  "in the sea": [[32.0, 34.60], [31.95, 34.94]],
};
for (const [name, [a, b]] of Object.entries(legs)) {
  const roads = new Roads(new PMTiles(url), limits), t = performance.now();
  const r = await roads.leg(a, b);
  console.log(name, "|", r.error ?? `${(r.m / 1000).toFixed(1)} km, dirt ${Math.round(r.dirtM / r.m * 100)}%, ${Math.round(r.minutes)} min, closed ${Math.round(r.closedM)} m, zone ${Math.round(r.zoneM)} m, ${r.line.length} pts`,
    "|", Math.round(performance.now() - t), "ms,", roads.seen.size, "edges");
}
