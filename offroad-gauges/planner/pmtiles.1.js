/* Reads PMTiles v3 files by byte range. Small on purpose: gzip or plain
 * archives, read only. A server that answers 200 is about to send the whole
 * file (71 GB for the planet map, seen once on 2026-12-16), so anything but a
 * 206 is aborted before its body is read. */

const HEADER = 127, FIRST = 16384;

export async function gunzip(buf) {
  const s = new Response(buf).body.pipeThrough(new DecompressionStream("gzip"));
  return new Response(s).arrayBuffer();
}

export async function readRange(url, offset, length, signal, tries = 2) {
  for (let i = 0; ; i++) {
    const stop = new AbortController();
    const onAbort = () => stop.abort();
    if (signal) {
      if (signal.aborted) throw new DOMException("Aborted", "AbortError");
      signal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      // no-store: Chrome reads one range of a cached file at a time, which made
      // the first view of the planet file take 5 s instead of about 1.
      const r = await fetch(url, { cache: "no-store", signal: stop.signal, headers: { Range: `bytes=${offset}-${offset + length - 1}` } });
      if (r.status !== 206) { stop.abort(); throw new Error(`range read answered ${r.status}`); }
      const b = await r.arrayBuffer();
      if (b.byteLength > length) throw new Error("range read too long");
      return b;
    } catch (e) {
      if (signal?.aborted || i + 1 >= tries) throw e;
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

/** PMTiles' Hilbert tile id. */
export function tileId(z, x, y) {
  let acc = (4 ** z - 1) / 3, tx = x, ty = y, d = 0;
  const n = 2 ** z;
  for (let s = n / 2; s >= 1; s /= 2) {
    const rx = (tx & s) ? 1 : 0, ry = (ty & s) ? 1 : 0;
    d += s * s * ((3 * rx) ^ ry);
    if (ry === 0) {
      if (rx === 1) { tx = n - 1 - tx; ty = n - 1 - ty; }
      [tx, ty] = [ty, tx];
    }
  }
  return acc + d;
}

function directory(buf) {
  const b = new Uint8Array(buf);
  let i = 0;
  const next = () => {
    let v = 0, m = 1;
    for (;;) { const c = b[i++]; v += (c & 127) * m; if (c < 128) return v; m *= 128; }
  };
  const n = next(), out = new Array(n);
  let id = 0;
  for (let k = 0; k < n; k++) out[k] = { id: (id += next()), run: 0, len: 0, off: 0 };
  for (let k = 0; k < n; k++) out[k].run = next();
  for (let k = 0; k < n; k++) out[k].len = next();
  for (let k = 0; k < n; k++) {
    const v = next();
    out[k].off = v === 0 && k > 0 ? out[k - 1].off + out[k - 1].len : v - 1;
  }
  return out;
}

function find(dir, id) {
  let lo = 0, hi = dir.length - 1, at = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (dir[mid].id <= id) { at = mid; lo = mid + 1; } else hi = mid - 1;
  }
  if (at < 0) return null;
  const e = dir[at];
  return e.run === 0 || id < e.id + e.run ? e : null;
}

export class PMTiles {
  constructor(url) { this.url = url; this.dirs = new Map(); }

  open() {
    return (this.opening ??= this.#open().catch((e) => { this.opening = null; throw e; }));
  }

  async #open() {
    const buf = await readRange(this.url, 0, FIRST);
    const v = new DataView(buf);
    if (buf.byteLength < HEADER || v.getUint32(0) !== 0x504d5469 || v.getUint8(7) !== 3) throw new Error("not a PMTiles v3 file");
    const n = (at) => Number(v.getBigUint64(at, true));
    const h = { root: [n(8), n(16)], leaves: n(40), data: n(56), dirZip: v.getUint8(97), tileZip: v.getUint8(98),
      minZoom: v.getUint8(100), maxZoom: v.getUint8(101) };
    if (![1, 2].includes(h.dirZip) || ![0, 1, 2].includes(h.tileZip)) throw new Error("unsupported compression");
    const [o, l] = h.root;
    const raw = o + l <= buf.byteLength ? buf.slice(o, o + l) : await readRange(this.url, o, l);
    this.root = directory(h.dirZip === 2 ? await gunzip(raw) : raw);
    return (this.header = h);
  }

  #leaf(e) {
    const key = e.off;
    if (!this.dirs.has(key)) {
      const h = this.header;
      this.dirs.set(key, readRange(this.url, h.leaves + e.off, e.len)
        .then(async (b) => directory(h.dirZip === 2 ? await gunzip(b) : b))
        .catch((x) => { this.dirs.delete(key); throw x; }));
    }
    return this.dirs.get(key);
  }

  /** Where a tile's bytes are, or null when the file does not hold it. */
  async locate(z, x, y) {
    const h = await this.open();
    if (z < h.minZoom || z > h.maxZoom) return null;
    const id = tileId(z, x, y);
    let dir = this.root;
    for (let depth = 0; depth < 4; depth++) {
      const e = find(dir, id);
      if (!e) return null;
      if (e.run > 0) return { off: h.data + e.off, len: e.len };
      dir = await this.#leaf(e);
    }
    return null;
  }

  async #plain(buf) { return this.header.tileZip === 2 ? gunzip(buf) : buf; }

  async tile(z, x, y, signal) {
    const at = await this.locate(z, x, y);
    return at ? this.#plain(await readRange(this.url, at.off, at.len, signal)) : null;
  }

  /** Many tiles with few requests: neighbours in the file are read together.
   *  Calls back with (index in `list`, ArrayBuffer or null). */
  async tiles(list, each, signal, gap = 32768, most = 2_000_000) {
    const found = await Promise.all(list.map(([z, x, y]) => this.locate(z, x, y)));
    const at = [];
    for (let i = 0; i < found.length; i++) found[i] ? at.push({ i, ...found[i] }) : each(i, null);
    at.sort((a, b) => a.off - b.off);
    const runs = [];
    for (const t of at) {
      const r = runs.at(-1);
      if (r && t.off - r.end <= gap && t.off + t.len - r.off <= most) { r.list.push(t); r.end = Math.max(r.end, t.off + t.len); }
      else runs.push({ off: t.off, end: t.off + t.len, list: [t] });
    }
    let k = 0;
    const work = async () => {
      while (k < runs.length) {
        const r = runs[k++];
        const buf = await readRange(this.url, r.off, r.end - r.off, signal);
        for (const t of r.list) each(t.i, await this.#plain(buf.slice(t.off - r.off, t.off - r.off + t.len)));
      }
    };
    await Promise.all(Array.from({ length: 6 }, work));
  }
}
