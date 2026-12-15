// Who can see whom, between the coarse nav nodes (every other 32-unit cell = a 64-unit lattice).
//
// For every ordered pair (i, j) of coarse nodes, with both players standing:
//   head[i][j]   the eye of i (floor + 64) sees the head of j (floor + 64). Symmetric.
//   chest[i][j]  the eye of i sees the chest of j (floor + CHEST). Only tested where the head is visible, so
//                head-but-not-chest = a head-only angle (head glitch, parapet, box edge) seen from i.
// Stored as row bitsets: row i = W words, bit j set if visible.
//
// About 2k nodes = 2M pairs; each is a segment test against every box, so it runs in slices (the page stays
// responsive, with a progress callback) and the result is cached in IndexedDB by map id + a hash of the boxes.
const EYE = 64, CHEST = 46;
const VERSION = 1;

export class Visibility {
  constructor(nav, world, mapId) {
    this.nav = nav; this.world = world; this.mapId = mapId;
    this.ids = nav.coarse();                    // coarse index -> nav node id
    this.N = this.ids.length;
    this.W = (this.N + 31) >>> 5;
    this.index = new Int32Array(nav.count).fill(-1); // nav node id -> coarse index
    this.ids.forEach((n, k) => { this.index[n] = k; });
    this.ready = false;
  }

  // ------------------------------------------------------------------ queries
  sees(i, j) { return (this.head[i * this.W + (j >>> 5)] >>> (j & 31)) & 1; }
  seesChest(i, j) { return (this.chest[i * this.W + (j >>> 5)] >>> (j & 31)) & 1; }
  row(i) { return this.head.subarray(i * this.W, (i + 1) * this.W); }
  pos(k) { return this.nav.pos(this.ids[k]); }

  // coarse index for any nav node (its own if coarse, else the nearest coarse node on the same floor)
  coarseOf(n) {
    if (!this.rep) this.buildRep();
    return this.rep[n];
  }
  buildRep() {
    const nav = this.nav, rep = new Int32Array(nav.count).fill(-1);
    for (let n = 0; n < nav.count; n++) {
      if (this.index[n] >= 0) { rep[n] = this.index[n]; continue; }
      let best = -1, bd = Infinity;
      const c = nav.cellOf[n], ix = c % nav.nx, iz = (c / nav.nx) | 0;
      for (let dz = -2; dz <= 2; dz++) for (let dx = -2; dx <= 2; dx++) {
        const jx = ix + dx, jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= nav.nx || jz >= nav.nz) continue;
        for (const m of nav.cells[jz * nav.nx + jx]) {
          const k = this.index[m]; if (k < 0) continue;
          const dy = Math.abs(nav.y[m] - nav.y[n]); if (dy > 40) continue;
          const d = (nav.x[m] - nav.x[n]) ** 2 + (nav.z[m] - nav.z[n]) ** 2 + dy * dy * 4;
          if (d < bd) { bd = d; best = k; }
        }
      }
      rep[n] = best;
    }
    this.rep = rep;
  }

  // ------------------------------------------------------------------ build
  hash() {
    let h = 2166136261 >>> 0;
    const mix = (v) => { h ^= Math.round(v * 8) & 0xffffffff; h = Math.imul(h, 16777619) >>> 0; };
    for (const b of this.world.boxes) { mix(b.min.x); mix(b.min.y); mix(b.min.z); mix(b.max.x); mix(b.max.y); mix(b.max.z); }
    mix(this.N); mix(VERSION);
    return h.toString(16);
  }

  // load from cache or compute. onProgress(fraction). Resolves to this.
  async build(onProgress = () => {}) {
    const key = `${this.mapId}:${this.hash()}`;
    const cached = await idbGet(key).catch(() => null);
    if (cached && cached.N === this.N) {
      this.head = new Uint32Array(cached.head); this.chest = new Uint32Array(cached.chest);
      this.ready = true; this.fromCache = true; onProgress(1);
      return this;
    }
    const t0 = performance.now();
    this.compute(onProgress);
    await this.computing;
    this.buildMs = performance.now() - t0;
    idbPut(key, { N: this.N, head: this.head.buffer, chest: this.chest.buffer }).catch(() => {});
    return this;
  }

  compute(onProgress) {
    const N = this.N, W = this.W, nav = this.nav;
    this.head = new Uint32Array(N * W); this.chest = new Uint32Array(N * W);
    const px = new Float64Array(N), py = new Float64Array(N), pz = new Float64Array(N);
    for (let k = 0; k < N; k++) { const n = this.ids[k]; px[k] = nav.x[n]; py[k] = nav.y[n]; pz[k] = nav.z[n]; }
    // boxes, flattened, biggest first (walls stop most rays: earlier exit). The floor slabs never block a ray
    // between two points that are 46+ units above floors, so leave out boxes whose top is below every node.
    let minY = Infinity; for (let k = 0; k < N; k++) minY = Math.min(minY, py[k]);
    const boxes = this.world.boxes.filter(b => b.max.y > minY + 1)
      .sort((a, b) => vol(b) - vol(a));
    const B = new Float64Array(boxes.length * 6);
    boxes.forEach((b, i) => B.set([b.min.x, b.min.y, b.min.z, b.max.x, b.max.y, b.max.z], i * 6));
    const nb = boxes.length;
    const blocked = (ax, ay, az, bx, by, bz) => segHitsAny(B, nb, ax, ay, az, bx, by, bz);

    let i = 0;
    this.computing = new Promise((resolve) => {
      const slice = () => {
        const until = performance.now() + 30;
        while (i < N && performance.now() < until) {
          const ex = px[i], ey = py[i] + EYE, ez = pz[i];
          for (let j = i + 1; j < N; j++) {
            if (!blocked(ex, ey, ez, px[j], py[j] + EYE, pz[j])) {
              this.head[i * W + (j >>> 5)] |= 1 << (j & 31);
              this.head[j * W + (i >>> 5)] |= 1 << (i & 31);
              if (!blocked(ex, ey, ez, px[j], py[j] + CHEST, pz[j])) this.chest[i * W + (j >>> 5)] |= 1 << (j & 31);
              if (!blocked(px[j], py[j] + EYE, pz[j], ex, py[i] + CHEST, ez)) this.chest[j * W + (i >>> 5)] |= 1 << (i & 31);
            }
          }
          // a node sees itself
          this.head[i * W + (i >>> 5)] |= 1 << (i & 31); this.chest[i * W + (i >>> 5)] |= 1 << (i & 31);
          i++;
        }
        // rows get shorter as i grows: report the fraction of pairs done
        onProgress(1 - ((N - i) * (N - i)) / (N * N));
        if (i < N) setTimeout(slice, 0);
        else { this.ready = true; resolve(); }
      };
      slice();
    });
  }
}

const vol = (b) => (b.max.x - b.min.x) * (b.max.y - b.min.y) * (b.max.z - b.min.z);

// does the segment a->b pass through any box? (slab test, endpoints excluded by a small margin)
function segHitsAny(B, nb, ax, ay, az, bx, by, bz) {
  const dx = bx - ax, dy = by - ay, dz = bz - az;
  const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
  const t0 = 1e-4, t1 = 1 - 1e-4;
  for (let k = 0, o = 0; k < nb; k++, o += 6) {
    let lo = t0, hi = t1, u, v;
    if (dx !== 0) { u = (B[o] - ax) * ix; v = (B[o + 3] - ax) * ix; if (u > v) { const w = u; u = v; v = w; } if (u > lo) lo = u; if (v < hi) hi = v; if (lo > hi) continue; }
    else if (ax <= B[o] || ax >= B[o + 3]) continue;
    if (dy !== 0) { u = (B[o + 1] - ay) * iy; v = (B[o + 4] - ay) * iy; if (u > v) { const w = u; u = v; v = w; } if (u > lo) lo = u; if (v < hi) hi = v; if (lo > hi) continue; }
    else if (ay <= B[o + 1] || ay >= B[o + 4]) continue;
    if (dz !== 0) { u = (B[o + 2] - az) * iz; v = (B[o + 5] - az) * iz; if (u > v) { const w = u; u = v; v = w; } if (u > lo) lo = u; if (v < hi) hi = v; if (lo > hi) continue; }
    else if (az <= B[o + 2] || az >= B[o + 5]) continue;
    return true;
  }
  return false;
}

// ------------------------------------------------------------------ tiny IndexedDB key/value store
const DB = 'duel-trainer', STORE = 'kv';
function openDb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
  });
}
export async function idbGet(key) {
  const db = await openDb();
  return new Promise((res, rej) => { const q = db.transaction(STORE).objectStore(STORE).get(key); q.onsuccess = () => res(q.result); q.onerror = () => rej(q.error); });
}
export async function idbPut(key, val) {
  const db = await openDb();
  return new Promise((res, rej) => { const t = db.transaction(STORE, 'readwrite'); t.objectStore(STORE).put(val, key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
}
export async function idbDel(key) {
  const db = await openDb();
  return new Promise((res, rej) => { const t = db.transaction(STORE, 'readwrite'); t.objectStore(STORE).delete(key); t.oncomplete = () => res(); t.onerror = () => rej(t.error); });
}
