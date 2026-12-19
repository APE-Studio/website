/* Draws a trail's height chart (website#81), the app's ElevationSheet: height
 * over distance, the line in the colour of its slope. `moved` gets the metres
 * along the trail under the pointer, or null. */
import { forChart, gradeText, sampleAt, stretches, ticks, units } from "./heights.1.js";

const TOP = 8, BOTTOM = 20, RIGHT = 8;
const svg = (tag, at, text) => {
  const e = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const k in at) e.setAttribute(k, at[k]);
  if (text != null) e.textContent = text;
  return e;
};

/** box: the chart's own element, a slider for the keyboard. Returns {stop}. */
export function chart(box, p, miles, moved) {
  const u = units(miles), all = forChart(p), runs = stretches(all);
  const low = u.height(p.low), high = u.height(p.high), pad = Math.max((high - low) * 0.15, miles ? 30 : 10);
  const floor = low - pad, roof = high + pad, end = u.far(p.length);
  let at = null, by = "", x, y, wide = 0, tall = 0, left = 0, mark;

  function draw() {
    wide = box.clientWidth; tall = box.clientHeight;
    if (!wide || !tall) return;
    const rows = ticks(floor, roof, 4, 1), names = rows.map((v) => `${v} ${u.h}`);
    left = Math.max(...names.map((s) => s.length)) * 6.2 + 8;
    x = (m) => left + u.far(m) / end * (wide - left - RIGHT);
    y = (m) => TOP + (roof - u.height(m)) / (roof - floor) * (tall - TOP - BOTTOM);
    const s = svg("svg", { width: wide, height: tall, "aria-hidden": "true" });
    const base = tall - BOTTOM, d = (list) => list.map((q) => `${x(q.d).toFixed(1)} ${y(q.h).toFixed(1)}`).join("L");
    rows.forEach((v, i) => {
      const Y = TOP + (roof - v) / (roof - floor) * (base - TOP);
      s.append(svg("line", { class: "grid", x1: left, x2: wide - RIGHT, y1: Y, y2: Y }), svg("text", { x: left - 6, y: Y + 4, "text-anchor": "end" }, names[i]));
    });
    for (const v of ticks(0, end, 4)) {
      const X = left + v / end * (wide - left - RIGHT), last = X > wide - 24;
      s.append(svg("text", { x: last ? wide : X, y: tall - 4, "text-anchor": last ? "end" : "middle" }, `${v} ${u.d}`));
    }
    s.append(svg("path", { class: "under", d: `M${x(all[0].d)} ${base}L${d(all)}L${x(all.at(-1).d)} ${base}Z` }));
    for (const r of runs) s.append(svg("path", { class: `slope b${r.band}`, d: `M${d(r.samples)}` }));
    mark = svg("g", { class: "here" });
    mark.append(svg("line", { y1: TOP, y2: base }), svg("circle", { r: 5 }));
    s.append(mark);
    box.replaceChildren(s);
    place();
  }

  function place() {
    const q = at === null ? null : sampleAt(p, at);
    if (mark) {
      mark.style.display = q ? "" : "none";
      if (q) { mark.setAttribute("transform", `translate(${x(q.d)} 0)`); mark.lastChild.setAttribute("cy", y(q.h)); }
    }
    box.setAttribute("aria-valuenow", Math.round((at ?? 0) / p.length * 100));
    box.setAttribute("aria-valuetext", q ? `${u.farText(at)}, ${u.heightText(q.h)}, ${gradeText(q.grade)} ${q.grade >= 0 ? "up" : "down"}` : "Use the arrow keys to move along the trail");
  }
  function go(d, how) {
    at = d === null ? null : Math.min(Math.max(0, d), p.length); by = how;
    place(); moved(at, at === null ? null : sampleAt(p, at));
  }

  const under = (e) => go((e.clientX - box.getBoundingClientRect().left - left) / (wide - left - RIGHT) * p.length, e.pointerType);
  const on = {
    pointerdown: under,
    pointermove: (e) => { if (e.pointerType === "mouse" || e.buttons) under(e); },
    // A finger's spot stays, so it can be read on the map; a mouse takes its own away.
    pointerleave: (e) => { if (e.pointerType === "mouse") go(null, ""); },
    blur: () => { if (by === "key") go(null, ""); },
    keydown: (e) => {
      const n = p.length / 100, now = at ?? 0;
      const to = { ArrowRight: now + n, ArrowUp: now + n, ArrowLeft: now - n, ArrowDown: now - n, PageUp: now + n * 10, PageDown: now - n * 10, Home: 0, End: p.length, Escape: null }[e.key];
      if (to === undefined || e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault(); go(to, "key");
    },
  };
  for (const k in on) box.addEventListener(k, on[k]);
  const size = new ResizeObserver(() => { if (box.clientWidth !== wide || box.clientHeight !== tall) draw(); });
  size.observe(box);
  draw();
  return { stop() { size.disconnect(); for (const k in on) box.removeEventListener(k, on[k]); box.replaceChildren(); } };
}
