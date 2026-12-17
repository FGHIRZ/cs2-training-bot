// Navigation grid built from the map's collision boxes.
//
// The map is cut into square cells (CELL units). Each cell can hold several walkable surfaces ("layers"): the floor
// under a bridge and the bridge deck, a tunnel floor under its roof... Every surface where a standing player hull
// fits is a node. Nodes connect to the 8 neighbouring cells when the height change is a step (stairs work),
// plus one-way drop-downs off ledges. A* finds paths; smooth() removes needless corners.
//
// Nodes are plain indices; positions in this.x / this.y / this.z (y = floor height).

export const CELL = 32;
const HULL_R = 16;            // MOVE.hullRadius (config.js)
const STAND_H = 72, CROUCH_H = 54;
const STEP = 18;              // MOVE.stepHeight (config.js)
const MAX_DROP = 260;         // highest ledge a bot will drop off
const DROP_COST = 48;         // extra cost so drops are used when they really save time
const MAX_JUMP = 64;          // crouch-jump: apex ~57 (jumpImpulse^2 / 2g) + the crouch tuck (config.js MOVE)
const JUMP_COST = 64;         // jumps are slower and noisy: only when they open a real shortcut or spot
export const EDGE_WALK = 0, EDGE_DROP = 1, EDGE_JUMP = 2;
const SCAN_TOP = 600;
const NUDGE = [[0, 0], [4, 0], [-4, 0], [0, 4], [0, -4], [4, 4], [4, -4], [-4, 4], [-4, -4]];
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

export class NavGrid {
  constructor(world) {
    this.world = world;
    // map bounds from the boxes
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const b of world.boxes) { x0 = Math.min(x0, b.min.x); z0 = Math.min(z0, b.min.z); x1 = Math.max(x1, b.max.x); z1 = Math.max(z1, b.max.z); }
    this.ox = Math.floor(x0 / CELL) * CELL; this.oz = Math.floor(z0 / CELL) * CELL;
    this.nx = Math.ceil((x1 - this.ox) / CELL); this.nz = Math.ceil((z1 - this.oz) / CELL);
  }

  // ---------------------------------------------------------------- build
  // seeds: world points ({x, z}) known to be playable (spawns, duel positions); they pick the playable region
  build(seeds = []) {
    this.seeds = seeds;
    const w = this.world, xs = [], ys = [], zs = [], crouchOnly = [], cellOf = [];
    this.cells = Array.from({ length: this.nx * this.nz }, () => []); // cell -> node ids, highest first
    for (let iz = 0; iz < this.nz; iz++) for (let ix = 0; ix < this.nx; ix++) {
      const x = this.ox + (ix + 0.5) * CELL, z = this.oz + (iz + 0.5) * CELL;
      let y = SCAN_TOP;
      for (let guard = 0; guard < 8; guard++) {
        const h = w.raycast({ x, y, z }, { x: 0, y: -1, z: 0 });
        if (!h) break;
        // a body stands on the highest surface under its whole footprint (stairs: the next riser within a step)
        let top = y - h.t;
        for (let k = 0; k < 4; k++) {
          const under = w.overlaps(x - HULL_R, top + 0.01, z - HULL_R, x + HULL_R, top + STEP, z + HULL_R);
          if (!under || under.max.y <= top) break;
          top = under.max.y;
        }
        // a standing hull must fit above the step height (the hull may stand on a step inside its footprint)
        const free = (hgt) => !w.overlaps(x - HULL_R, top + STEP + 0.1, z - HULL_R, x + HULL_R, top + hgt, z + HULL_R);
        if (free(CROUCH_H)) {
          const id = xs.length;
          // Cell centres next to a wall sit exactly one hull radius from it; float noise then makes a body there
          // snag on the face. Nudge the node a few units away from any box a slightly fat hull would touch.
          let nxp = x, nzp = z;
          for (const [ox, oz] of NUDGE) {
            const px = x + ox, pz = z + oz, r = HULL_R + 3;
            if (!w.overlaps(px - r, top + 0.5, pz - r, px + r, top + CROUCH_H, pz + r)
              && w.raycast({ x: px, y: top + 1, z: pz }, { x: 0, y: -1, z: 0 }, 2)) { nxp = px; nzp = pz; break; }
          }
          xs.push(nxp); ys.push(top); zs.push(nzp); crouchOnly.push(!free(STAND_H)); cellOf.push(iz * this.nx + ix);
          this.cells[iz * this.nx + ix].push(id);
        }
        y = h.box.min.y - 0.01; // continue below the box we hit
        if (y < -1024) break;
      }
    }
    this.x = Float32Array.from(xs); this.y = Float32Array.from(ys); this.z = Float32Array.from(zs);
    this.crouchOnly = crouchOnly; this.cellOf = Int32Array.from(cellOf);
    this.count = xs.length;
    this.buildEdges();
    return this;
  }

  cellIndex(x, z) {
    const ix = Math.floor((x - this.ox) / CELL), iz = Math.floor((z - this.oz) / CELL);
    if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) return -1;
    return iz * this.nx + ix;
  }

  // can a hull move straight from node a to node b (adjacent cells) without hitting a wall?
  passable(a, b) {
    const w = this.world, y = Math.max(this.y[a], this.y[b]);
    const mx = (this.x[a] + this.x[b]) / 2, mz = (this.z[a] + this.z[b]) / 2;
    return !w.overlaps(mx - HULL_R, y + STEP + 0.1, mz - HULL_R, mx + HULL_R, y + CROUCH_H, mz + HULL_R);
  }

  buildEdges() {
    const adj = Array.from({ length: this.count }, () => []);
    const step = (a, ix, iz) => { // nodes in cell (ix, iz) reachable from a by a step
      if (ix < 0 || iz < 0 || ix >= this.nx || iz >= this.nz) return [];
      return this.cells[iz * this.nx + ix].filter(b => Math.abs(this.y[b] - this.y[a]) <= STEP && this.passable(a, b));
    };
    for (let a = 0; a < this.count; a++) {
      const c = this.cellOf[a], ix = c % this.nx, iz = (c / this.nx) | 0;
      for (const [dx, dz] of DIRS) {
        let targets = step(a, ix + dx, iz + dz);
        if (dx && dz) { // diagonal: both straight neighbours must be walkable at a similar height
          if (!step(a, ix + dx, iz).length || !step(a, ix, iz + dz).length) targets = [];
        }
        for (const b of targets) adj[a].push(b, Math.hypot(this.x[b] - this.x[a], this.z[b] - this.z[a]) + Math.abs(this.y[b] - this.y[a]), EDGE_WALK);
        // drop-downs and jump-ups (straight directions only)
        if (!dx || !dz) {
          const nix = ix + dx, niz = iz + dz;
          if (nix < 0 || niz < 0 || nix >= this.nx || niz >= this.nz) continue;
          for (const b of this.cells[niz * this.nx + nix]) {
            const drop = this.y[a] - this.y[b];
            if (drop > STEP && drop <= MAX_DROP && this.dropClear(a, b)) adj[a].push(b, CELL + DROP_COST, EDGE_DROP);
            else if (-drop > STEP && -drop <= MAX_JUMP && !this.crouchOnly[b] && this.jumpClear(a, b)) adj[a].push(b, CELL + JUMP_COST, EDGE_JUMP);
          }
        }
      }
    }
    // flatten into CSR arrays: neighbours of a are nbr[start[a] .. start[a+1]), with costs in cost[]
    this.start = new Int32Array(this.count + 1);
    let n = 0;
    for (let a = 0; a < this.count; a++) { this.start[a] = n; n += adj[a].length / 3; }
    this.start[this.count] = n;
    this.nbr = new Int32Array(n); this.cost = new Float32Array(n); this.kind = new Uint8Array(n);
    for (let a = 0, k = 0; a < this.count; a++) for (let i = 0; i < adj[a].length; i += 3, k++) {
      this.nbr[k] = adj[a][i]; this.cost[k] = adj[a][i + 1]; this.kind[k] = adj[a][i + 2];
    }
    this.markMain();
  }

  // The playable region: the largest set of nodes that can all reach each other (strongly connected, so a bot that
  // drops into it can always walk out). Wall tops and closed-off ledges are left out of paths, coarse nodes and the meta.
  markMain() {
    const N = this.count, fwd = new Uint8Array(N), back = new Uint8Array(N);
    // reverse adjacency for the backward flood
    const rc = new Int32Array(N + 1);
    for (let k = 0; k < this.nbr.length; k++) rc[this.nbr[k] + 1]++;
    for (let i = 0; i < N; i++) rc[i + 1] += rc[i];
    const rn = new Int32Array(this.nbr.length), fill = rc.slice(0, N);
    for (let a = 0; a < N; a++) for (let k = this.start[a]; k < this.start[a + 1]; k++) rn[fill[this.nbr[k]]++] = a;
    const flood = (mark, nb, st, seed) => { const q = [seed]; mark[seed] = 1; while (q.length) { const c = q.pop(); for (let k = st(c); k < st(c + 1); k++) { const n = nb[k]; if (!mark[n]) { mark[n] = 1; q.push(n); } } } };
    const component = (s) => {
      fwd.fill(0); back.fill(0);
      flood(fwd, this.nbr, (i) => this.start[i], s); flood(back, rn, (i) => rc[i], s);
      const m = new Uint8Array(N); let cnt = 0;
      for (let i = 0; i < N; i++) if (fwd[i] && back[i]) { m[i] = 1; cnt++; }
      return { m, cnt };
    };
    // seed nodes: the lowest surface under each seed point (spawns stand on the floor, not on a roof above it)
    const seedNodes = [];
    for (const p of this.seeds) {
      const c = this.cellIndex(p.x, p.z); if (c < 0) continue;
      const list = this.cells[c]; if (list.length) seedNodes.push(list[list.length - 1]);
    }
    let main = new Uint8Array(N), cnt = 0;
    for (const s of seedNodes) {
      if (main[s]) continue;
      const r = component(s);
      for (let i = 0; i < N; i++) if (r.m[i] && !main[i]) { main[i] = 1; cnt++; }
    }
    if (!seedNodes.length) { // no hints: the biggest component among the lowest surfaces
      let minY = Infinity; for (let i = 0; i < N; i++) minY = Math.min(minY, this.y[i]);
      for (let s = 0; s < N; s += 61) if (this.y[s] <= minY + 1 && !main[s]) { const r = component(s); if (r.cnt > cnt) { main = r.m; cnt = r.cnt; } }
    }
    this.main = main;
    this.mainCount = cnt;
  }

  // edge index from a to b (or -1)
  edge(a, b) { for (let k = this.start[a]; k < this.start[a + 1]; k++) if (this.nbr[k] === b) return k; return -1; }

  // jumping from a up onto b: over the ledge (midpoint) the hull must fit from b's height up (nothing next to the
  // landing spot that is taller than b), and above a there must be room for the jump itself
  jumpClear(a, b) {
    const w = this.world, mx = (this.x[a] + this.x[b]) / 2, mz = (this.z[a] + this.z[b]) / 2, r = HULL_R;
    if (w.overlaps(mx - r, this.y[b] + 0.5, mz - r, mx + r, this.y[b] + CROUCH_H, mz + r)) return false;
    return !w.overlaps(this.x[a] - r, this.y[a] + STEP + 0.1, this.z[a] - r, this.x[a] + r, this.y[b] + CROUCH_H, this.z[a] + r);
  }

  // walking off a ledge from a into the lower cell of b: the space above b, up to a's height + hull, must be open
  dropClear(a, b) {
    const w = this.world, mx = (this.x[a] + this.x[b]) / 2, mz = (this.z[a] + this.z[b]) / 2;
    if (w.overlaps(mx - HULL_R, this.y[a] + STEP + 0.1, mz - HULL_R, mx + HULL_R, this.y[a] + CROUCH_H, mz + HULL_R)) return false;
    return !w.overlaps(this.x[b] - HULL_R, this.y[b] + STEP + 0.1, this.z[b] - HULL_R, this.x[b] + HULL_R, this.y[a] + CROUCH_H, this.z[b] + HULL_R);
  }

  // ---------------------------------------------------------------- queries
  pos(i, out = { x: 0, y: 0, z: 0 }) { out.x = this.x[i]; out.y = this.y[i]; out.z = this.z[i]; return out; }

  // node under a world position: same cell, the highest surface not above the position (+ a step), else nearby cells
  nearest(p) {
    for (let r = 0; r <= 4; r++) {
      let best = -1, bd = Infinity;
      const c = this.cellIndex(p.x, p.z); if (c < 0) return -1;
      const ix = c % this.nx, iz = (c / this.nx) | 0;
      for (let dz = -r; dz <= r; dz++) for (let dx = -r; dx <= r; dx++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) !== r) continue;
        const jx = ix + dx, jz = iz + dz;
        if (jx < 0 || jz < 0 || jx >= this.nx || jz >= this.nz) continue;
        for (const n of this.cells[jz * this.nx + jx]) {
          if (!this.main[n] || this.y[n] > p.y + STEP + 1) continue;
          const d = (this.x[n] - p.x) ** 2 + (this.z[n] - p.z) ** 2 + ((this.y[n] - p.y) * 2) ** 2;
          if (d < bd) { bd = d; best = n; }
        }
      }
      if (best >= 0) return best;
    }
    return -1;
  }

  // A* from node a to node b. extraCost(n) (optional) adds cost for entering node n (danger, etc).
  // Returns the node list, or null if unreachable.
  findPath(a, b, extraCost = null) {
    if (a < 0 || b < 0) return null;
    const N = this.count, g = this.gBuf ||= new Float32Array(N), from = this.fromBuf ||= new Int32Array(N);
    const stamp = this.stampBuf ||= new Uint32Array(N), closed = this.closedBuf ||= new Uint32Array(N);
    this.gen = (this.gen || 0) + 1;
    const gen = this.gen, heap = new MinHeap();
    const h = (n) => Math.hypot(this.x[n] - this.x[b], this.z[n] - this.z[b]);
    g[a] = 0; from[a] = -1; stamp[a] = gen; heap.push(a, h(a));
    while (heap.size) {
      const cur = heap.pop();
      if (cur === b) break;
      if (closed[cur] === gen) continue; // stale heap entry
      closed[cur] = gen;
      for (let k = this.start[cur]; k < this.start[cur + 1]; k++) {
        const n = this.nbr[k];
        const ng = g[cur] + this.cost[k] + (extraCost ? extraCost(n) : 0);
        if (stamp[n] !== gen || ng < g[n]) { stamp[n] = gen; g[n] = ng; from[n] = cur; heap.push(n, ng + h(n)); }
      }
    }
    if (stamp[b] !== gen) return null;
    const path = [];
    for (let n = b; n !== -1; n = from[n]) path.push(n);
    return path.reverse();
  }

  // Straight walk check between two nodes: sample along the segment every 8 units. At each sample the floor under the
  // hull's centre and its four corners must be a node within a step of the previous height (no gaps or drops), and a
  // slightly fattened hull must not touch any box (no clipped corners).
  walkable(a, b) {
    const w = this.world, len = Math.hypot(this.x[b] - this.x[a], this.z[b] - this.z[a]);
    const n = Math.max(1, Math.ceil(len / 8)), R = HULL_R + 2;
    let prevY = this.y[a];
    for (let i = 1; i <= n; i++) {
      const t = i / n, x = this.x[a] + (this.x[b] - this.x[a]) * t, z = this.z[a] + (this.z[b] - this.z[a]) * t;
      let y = null;
      for (const [ox, oz] of [[0, 0], [R, R], [R, -R], [-R, R], [-R, -R]]) {
        const c = this.cellIndex(x + ox, z + oz); if (c < 0) return false;
        let ok = false;
        for (const m of this.cells[c]) if (this.main[m] && Math.abs(this.y[m] - prevY) <= STEP) { ok = true; if (!ox) y = this.y[m]; break; }
        if (!ok) return false;
      }
      if (w.overlaps(x - R, Math.max(y, prevY) + STEP + 0.1, z - R, x + R, Math.max(y, prevY) + CROUCH_H, z + R)) return false;
      prevY = y;
    }
    return Math.abs(prevY - this.y[b]) <= STEP;
  }

  // string-pull a node path: keep only the corners needed to walk it in straight lines
  smooth(path) {
    if (!path || path.length < 3) return path;
    const out = [path[0]];
    let i = 0;
    while (i < path.length - 1) {
      let j = path.length - 1;
      // drops and jumps are one-way and can't be checked by walkable(): never skip over them
      while (j > i + 1 && !(this.walkable(path[i], path[j]) && !this.hasDrop(path, i, j))) j--;
      out.push(path[j]); i = j;
    }
    return out;
  }
  hasDrop(path, i, j) {
    for (let k = i; k < j; k++) if (Math.abs(this.y[path[k]] - this.y[path[k + 1]]) > STEP) return true;
    return false;
  }

  // ---------------------------------------------------------------- coarse nodes (every other cell, for visibility/meta)
  coarse() {
    if (this.coarseIds) return this.coarseIds;
    const ids = [];
    for (let i = 0; i < this.count; i++) {
      const c = this.cellOf[i], ix = c % this.nx, iz = (c / this.nx) | 0;
      if (ix % 2 === 0 && iz % 2 === 0 && this.main[i] && !this.crouchOnly[i]) ids.push(i);
    }
    return (this.coarseIds = Int32Array.from(ids));
  }

  // nodes reachable from a (flood fill), as a Uint8Array mask
  reachable(a) {
    const seen = new Uint8Array(this.count), q = [a]; seen[a] = 1;
    while (q.length) {
      const cur = q.pop();
      for (let k = this.start[cur]; k < this.start[cur + 1]; k++) { const n = this.nbr[k]; if (!seen[n]) { seen[n] = 1; q.push(n); } }
    }
    return seen;
  }
}

// small binary min-heap of (id, priority)
export class MinHeap {
  constructor() { this.ids = []; this.pr = []; }
  get size() { return this.ids.length; }
  push(id, p) {
    const I = this.ids, P = this.pr; let i = I.length; I.push(id); P.push(p);
    while (i > 0) { const par = (i - 1) >> 1; if (P[par] <= p) break; I[i] = I[par]; P[i] = P[par]; i = par; }
    I[i] = id; P[i] = p;
  }
  pop() {
    const I = this.ids, P = this.pr, top = I[0], lastI = I.pop(), lastP = P.pop();
    if (I.length) {
      let i = 0; const n = I.length;
      for (;;) {
        let c = 2 * i + 1; if (c >= n) break;
        if (c + 1 < n && P[c + 1] < P[c]) c++;
        if (P[c] >= lastP) break;
        I[i] = I[c]; P[i] = P[c]; i = c;
      }
      I[i] = lastI; P[i] = lastP;
    }
    return top;
  }
}
