/* A trail's heights as the iPhone app shows them (website#81). `profile` is
 * ElevationProfile.swift line for line: an even grid, averaged over 100 m of
 * ground, slope over 50 m. Change one, change both. Pure, so
 * tests/heights_test.ts pins it. */
import { decode } from "./route.2.js";

/** Swift's rounded(): halves go away from zero. */
export const round = (v) => Math.sign(v) * Math.round(Math.abs(v));

/** data/heights/<id>.json: `l` the whole line, `h` a height per point in
 * tenths of a metre, each the step from the one before, as a polyline's. */
export function unpack({ l, h }) {
  const line = decode(l), ele = [];
  let i = 0, at = 0;
  while (i < h.length) {
    let r = 0, shift = 0, b;
    do { b = h.charCodeAt(i++) - 63; r |= (b & 31) << shift; shift += 5; } while (b >= 32);
    ele.push((at += r & 1 ? ~(r >> 1) : r >> 1) / 10);
  }
  return ele.length === line.length && ele.every(Number.isFinite) ? { line, ele } : null;
}

function ground(a, b) {
  const y = Math.sin((b[0] - a[0]) * Math.PI / 180 / 2), x = Math.sin((b[1] - a[1]) * Math.PI / 180 / 2);
  const h = y * y + Math.cos(a[0] * Math.PI / 180) * Math.cos(b[0] * Math.PI / 180) * x * x;
  return 2 * 6371008.8 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** null where the app draws no chart: no heights, under 200 m, or all one height. */
export function profile(line, ele) {
  if (!ele || ele.length !== line.length || line.length < 2) return null;
  const dist = [0];
  for (let i = 1; i < line.length; i++) dist.push(dist[i - 1] + ground(line[i - 1], line[i]));
  const total = dist.at(-1);
  if (!(total >= 200 && Math.max(...ele) - Math.min(...ele) > 0.5)) return null;
  const step = Math.max(10, total / 2000), n = Math.floor(total / step) + 1, sum = [0];
  for (let k = 0, j = 0; k < n; k++) {
    const d = Math.min(k * step, total);
    while (j < dist.length - 2 && dist[j + 1] < d) j++;
    const span = dist[j + 1] - dist[j];
    sum.push(sum[k] + (ele[j] + (ele[j + 1] - ele[j]) * (span > 0 ? (d - dist[j]) / span : 0)));
  }
  const around = (k, half) => [Math.max(0, k - half), Math.min(n - 1, k + half)];
  const half = Math.max(1, round(100 / step / 2)), near = Math.max(1, round(50 / step / 2)), smooth = [];
  for (let k = 0; k < n; k++) { const [a, b] = around(k, half); smooth.push((sum[b + 1] - sum[a]) / (b - a + 1)); }
  const samples = smooth.map((h, k) => {
    const [a, b] = around(k, near), run = (b - a) * step;
    return { d: Math.min(k * step, total), h, grade: run > 0 ? (smooth[b] - smooth[a]) / run : 0 };
  });
  let up = 0, down = 0, from = smooth[0];
  for (const v of smooth) {
    const by = v - from;
    if (by >= 3) { up += by; from = v; } else if (by <= -3) { down -= by; from = v; }
  }
  return { samples, up, down, steepest: Math.max(...samples.map((s) => Math.abs(s.grade))),
    low: Math.min(...smooth), high: Math.max(...smooth), length: total, dist };
}

/** The app's slope bands, in degrees and not percent: 0 under 20°, 1 to 30°, 2 from there. */
export function band(grade) {
  const deg = Math.atan(Math.abs(grade)) * 180 / Math.PI;
  return deg >= 30 ? 2 : deg >= 20 ? 1 : 0;
}

/** At most `limit` samples for the chart, both ends kept. */
export function forChart({ samples }, limit = 400) {
  if (samples.length <= limit) return samples;
  const stride = (samples.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, i) => samples[round(i * stride)]);
}

/** Stretches of one band; each starts on the last sample of the one before, so the line has no gap. */
export function stretches(samples) {
  const out = [];
  samples.forEach((s, i) => {
    const b = band(s.grade);
    if (out.at(-1)?.band === b) out.at(-1).samples.push(s);
    else out.push({ band: b, samples: i ? [samples[i - 1], s] : [s] });
  });
  return out;
}

/** The sample nearest `d` metres along. */
export function sampleAt({ samples }, d) {
  const step = samples.length > 1 ? samples[1].d - samples[0].d : 0;
  return samples[Math.min(Math.max(0, step > 0 ? round(d / step) : 0), samples.length - 1)];
}

/** Where on the line `d` metres along is, as [lat, lon]. */
export function pointAt({ dist }, line, d) {
  if (d <= 0) return line[0];
  const i = dist.findIndex((v) => v >= d);
  if (i < 0) return line.at(-1);
  const span = dist[i] - dist[i - 1], t = span > 0 ? (d - dist[i - 1]) / span : 0, a = line[i - 1], b = line[i];
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** The app's words and units (ElevationUnits, gradeText). */
export function units(miles) {
  const height = (m) => miles ? m * 3.28084 : m, far = (m) => miles ? m * 0.000621371 : m / 1000;
  return { height, far, h: miles ? "ft" : "m", d: miles ? "mi" : "km",
    heightText: (m) => `${round(height(m)) || 0} ${miles ? "ft" : "m"}`, farText: (m) => `${far(m).toFixed(1)} ${miles ? "mi" : "km"}` };
}
export const gradeText = (g) => `${round(Math.abs(g) * 100)}%`;

/** Round numbers from lo to hi, about `n` of them. */
export function ticks(lo, hi, n, least = 0) {
  const raw = (hi - lo) / n, ten = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(least, [1, 2, 5, 10].map((k) => k * ten).find((s) => s >= raw * 0.999)), out = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + step * 1e-9; k++) out.push(+(k * step).toFixed(6));
  return out;
}
