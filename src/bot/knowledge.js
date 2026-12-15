// What a bot believes about where the enemy is: a probability over the coarse nav spots (meta/visibility).
//
// Two ways the belief moves:
//   fronts  before any contact, the enemy is somewhere along its likely routes (attackers walking from their spawn
//           to each entry, at a running pace). Each route has a weight; a route whose current front the bot can
//           see empty loses most of its weight (they didn't come that way, or not yet).
//   spread  after a contact (seen, heard) or for an enemy that sits still (a defender on site), the mass stays where
//           it is and seeps to neighbouring spots over time (the enemy may have moved).
// Every update the bot "clears" what it can see: spots in its line of sight and field of view lose their mass.
// Sounds: gunshots (up to 3000 u) and running footsteps (up to 1100 u) are contacts at the noise's position,
// blurred for footsteps.
//
// Crosshair placement (aimSpot): from where the bot stands, every visible spot next to hidden ones is scored by the
// threat that would come into view through it (hidden mass, flowing to its nearest visible edge, discounted by
// distance), plus any threat on visible spots it hasn't looked at yet. The bot pre-aims the best one at head height.
// Those visible spots that hidden threat would come through are the peek points.
//
// Memory of what it has checked (used by the clear behaviour, see behaviors/clear.js):
//   seenAt   when each spot was last in the bot's view (the map it has cleared with its own eyes)
//   checks   peek points the crosshair sat on for a moment with nothing there. A checked angle scores less for a few
//            seconds (RECHECK), so the crosshair moves on to the next one: sweeping. The penalty fades, so angles
//            the bot leaves open behind it come back as places to re-check.
const FOV_COS = Math.cos(50 * Math.PI / 180);
const CLEAR_RANGE = 2200;
const STEP_T = 0.1;
const SPREAD = 0.35;              // share of a spot's mass that moves to its neighbours per STEP_T
const SHOT_HEAR = 3000, STEP_HEAR = 1100, STEP_SPEED = 150;
const RECHECK = 4;                // seconds for a checked angle to count fully again
const SAME_ANGLE = Math.cos(9 * Math.PI / 180);

export class Knowledge {
  constructor(meta) {
    this.vis = meta.vis; this.nav = meta.vis.nav;
    const N = (this.N = this.vis.N);
    this.p = new Float32Array(N); this.tmp = new Float32Array(N);
    this.px = new Float32Array(N); this.py = new Float32Array(N); this.pz = new Float32Array(N);
    for (let k = 0; k < N; k++) { const q = this.vis.pos(k); this.px[k] = q.x; this.py[k] = q.y; this.pz[k] = q.z; }
    this.adj = adjacency(this.vis);
    this.fronts = null;
    this.nextStep = 0; this.nextStepSound = 0;
    this.owner = new Int32Array(N); this.depth = new Int16Array(N); this.score = new Float32Array(N);
    this.seenAt = new Float32Array(N).fill(-1e9);
    this.checks = [];
  }

  // ------------------------------------------------------------------ priors
  setStatic(w) { this.fronts = null; this.p.set(w); this.normalize(); }
  // routes: [{ nodes: nav ids, cum: distances, w }]; the front moves at `speed` from time t0
  setFronts(routes, t0, speed = 220) {
    this.fronts = routes.map(r => ({ ...r, coarse: Int32Array.from(r.nodes, n => this.vis.coarseOf(n)) }));
    this.t0 = t0; this.speed = speed;
    this.normalizeFronts();
  }
  normalizeFronts() {
    let s = 0; for (const f of this.fronts) s += f.w;
    if (s < 1e-6) { for (const f of this.fronts) f.w = 1 / this.fronts.length; return; }
    for (const f of this.fronts) f.w /= s;
  }
  // contact at a world position: most of the belief collapses there, blurred by `blur` units
  contact(pos, blur = 64, keep = 0.1) {
    const k = this.nearestSpot(pos); if (k < 0) return;
    this.toSpread();
    const p = this.p;
    for (let i = 0; i < this.N; i++) p[i] *= keep;
    const sp = this.tmp; sp.fill(0);
    let tot = 0;
    for (let i = 0; i < this.N; i++) {
      const d2 = (this.px[i] - pos.x) ** 2 + (this.pz[i] - pos.z) ** 2;
      if (d2 > (blur * 3) ** 2 || Math.abs(this.py[i] - this.py[k]) > 80) continue;
      sp[i] = Math.exp(-d2 / (2 * blur * blur)); tot += sp[i];
    }
    if (tot < 1e-9) { sp[k] = 1; tot = 1; }
    for (let i = 0; i < this.N; i++) p[i] += (1 - keep) * sp[i] / tot;
    this.normalize();
  }
  // the enemy is somewhere in these spots (e.g. the bomb site after a plant)
  contactSpots(w, keep = 0.15) {
    this.toSpread();
    let s = 0; for (let i = 0; i < this.N; i++) s += w[i];
    for (let i = 0; i < this.N; i++) this.p[i] = this.p[i] * keep + (1 - keep) * (s ? w[i] / s : 0);
    this.normalize();
  }
  toSpread() { if (this.fronts) { this.p.set(this.frontMass(this.lastNow ?? this.t0)); this.fronts = null; } }

  // ------------------------------------------------------------------ update (call every tick)
  update(bot, now) {
    this.lastNow = now;
    this.hear(bot, now);
    if (now < this.nextStep) return;
    const dt = STEP_T + Math.max(0, now - this.nextStep);
    this.nextStep = now + STEP_T;
    const k0 = this.spotOf(bot.body.pos);
    if (this.fronts) {
      // routes whose current front point the bot can see (and look at) are probably empty
      for (const f of this.fronts) {
        const c = this.frontSpot(f, now);
        if (c >= 0 && k0 >= 0 && this.vis.sees(k0, c) && this.inView(bot, c)) f.w *= 0.25;
      }
      this.normalizeFronts();
      this.p.set(this.frontMass(now));
    } else {
      this.spread(dt);
    }
    if (k0 >= 0) this.clear(bot, k0, now);
    this.k0 = k0;
  }

  hear(bot, now) {
    const foes = bot.enemies || [bot.foe()];
    const many = foes.filter(f => f.alive).length > 1; // a noise mustn't wipe out where the others may be
    for (const foe of foes) {
      if (!foe?.alive) continue;
      const d = foe.body.pos.distanceTo(bot.body.pos);
      const heard = (this.heardShot ||= new Map());
      if (foe.lastShotAt !== undefined && foe.lastShotAt > (heard.get(foe) ?? -1) && d < SHOT_HEAR) {
        heard.set(foe, foe.lastShotAt);
        if (!bot.seenAt) this.contact(foe.body.pos, 48 + d * 0.03, many ? 0.5 : 0.1);
      }
      if (now >= this.nextStepSound && foe.body.onGround && foe.body.speed2d > STEP_SPEED && d < STEP_HEAR) {
        this.nextStepSound = now + 0.5;
        if (!bot.seenAt) this.contact(foe.body.pos, 100 + d * 0.08, many ? 0.6 : 0.3);
      }
    }
  }

  frontSpot(f, now) {
    const s = Math.max(0, (now - this.t0) * this.speed);
    let i = 0; while (i < f.cum.length - 1 && f.cum[i] < s) i++;
    return f.coarse[i];
  }
  frontMass(now) {
    const m = this.tmp; m.fill(0);
    const s = Math.max(0, (now - this.t0) * this.speed), blur = 100 + s * 0.12;
    for (const f of this.fronts) {
      // a bump along the route around the front, wide enough to cover pace differences
      let tot = 0;
      for (let i = 0; i < f.cum.length; i += 2) { const c = f.coarse[i]; if (c < 0) continue; const u = (f.cum[i] - s) / blur; if (Math.abs(u) < 3) tot += Math.exp(-u * u / 2); }
      if (tot < 1e-9) continue;
      for (let i = 0; i < f.cum.length; i += 2) { const c = f.coarse[i]; if (c < 0) continue; const u = (f.cum[i] - s) / blur; if (Math.abs(u) < 3) m[c] += f.w * Math.exp(-u * u / 2) / tot; }
    }
    return m;
  }

  spread(dt) {
    const p = this.p, q = this.tmp, a = Math.min(0.9, SPREAD * dt / STEP_T), adj = this.adj;
    q.fill(0);
    for (let k = 0; k < this.N; k++) {
      const v = p[k]; if (v < 1e-7) continue;
      const s = adj.start[k], e = adj.start[k + 1], n = e - s;
      if (!n) { q[k] += v; continue; }
      q[k] += v * (1 - a);
      const share = v * a / n;
      for (let i = s; i < e; i++) q[adj.nbr[i]] += share;
    }
    p.set(q);
  }

  inView(bot, k) {
    const dx = this.px[k] - bot.body.pos.x, dz = this.pz[k] - bot.body.pos.z, d = Math.hypot(dx, dz);
    if (d < 96) return true;
    if (d > CLEAR_RANGE) return false;
    const yr = bot.yaw * Math.PI / 180; // view direction: same convention as dirFromAngles (x = -sin, z = -cos)
    return (-Math.sin(yr) * dx - Math.cos(yr) * dz) / d > FOV_COS;
  }

  clear(bot, k0, now) {
    const p = this.p, vis = this.vis, seen = this.seenAt;
    let removed = 0;
    for (let k = 0; k < this.N; k++) {
      if (!vis.sees(k0, k) || !this.inView(bot, k)) continue;
      seen[k] = now;
      if (p[k] < 1e-7) continue;
      removed += p[k] * 0.85; p[k] *= 0.15;
    }
    if (removed > 0) this.normalize();
  }

  normalize() {
    const p = this.p; let s = 0;
    for (let k = 0; k < this.N; k++) s += p[k];
    if (s < 1e-9) { // nothing left anywhere: the enemy could be anywhere
      for (let k = 0; k < this.N; k++) p[k] = 1 / this.N;
      return;
    }
    for (let k = 0; k < this.N; k++) p[k] /= s;
  }

  // ------------------------------------------------------------------ queries
  spotOf(pos) {
    if (this.lastPosX === pos.x && this.lastPosZ === pos.z) return this.lastSpot;
    const n = this.nav.nearest(pos);
    this.lastPosX = pos.x; this.lastPosZ = pos.z;
    return (this.lastSpot = n >= 0 ? this.vis.coarseOf(n) : -1);
  }
  nearestSpot(pos) { const n = this.nav.nearest(pos); return n >= 0 ? this.vis.coarseOf(n) : -1; }

  // threat that can see spot c (sum of belief over spots that see it): used as a danger cost for routes
  dangerMap() {
    const N = this.N, vis = this.vis, p = this.p, out = new Float32Array(N);
    for (let m = 0; m < N; m++) {
      if (p[m] < 2e-4) continue;
      const row = m * vis.W;
      for (let w = 0; w < vis.W; w++) {
        let bits = vis.head[row + w];
        while (bits) { const b = 31 - Math.clz32(bits & -bits); bits &= bits - 1; out[(w << 5) | b] += p[m]; }
      }
    }
    return out;
  }

  // belief mass visible from spot a but not from spot b (what moving from b to a would reveal)
  revealed(a, b) {
    if (a < 0) return 0;
    const vis = this.vis, p = this.p; let s = 0;
    for (let k = 0; k < this.N; k++) if (p[k] > 1e-6 && vis.sees(a, k) && (b < 0 || !vis.sees(b, k))) s += p[k];
    return s;
  }

  // Crosshair placement from spot k0: { k, score } of the best spot to pre-aim, or null.
  // Hidden mass flows (breadth-first over walkable neighbours) to the nearest visible spot bordering it; each
  // hop discounts it a little (further = later = less urgent). Visible mass counts directly (unchecked spots).
  // With `now`, angles checked recently score less (see checks above): the crosshair sweeps from one to the next.
  aimSpot(k0, maxDist = 2600, now) {
    if (k0 < 0) return null;
    const N = this.N, vis = this.vis, p = this.p, adj = this.adj, owner = this.owner, depth = this.depth, score = this.score;
    owner.fill(-1); score.fill(0);
    const q = [];
    const x0 = this.px[k0], z0 = this.pz[k0];
    const vis0 = (k) => vis.sees(k0, k) && (this.px[k] - x0) ** 2 + (this.pz[k] - z0) ** 2 < maxDist * maxDist;
    for (let k = 0; k < N; k++) {
      if (!vis0(k)) continue;
      if (k !== k0) score[k] += p[k] * 1.5;
      for (let i = adj.start[k]; i < adj.start[k + 1]; i++) {
        const h = adj.nbr[i];
        if (owner[h] === -1 && !vis0(h)) { owner[h] = k; depth[h] = 1; q.push(h); }
      }
    }
    for (let qi = 0; qi < q.length; qi++) {
      const h = q[qi], o = owner[h];
      score[o] += p[h] * Math.pow(0.93, depth[h]);
      if (depth[h] > 30) continue;
      for (let i = adj.start[h]; i < adj.start[h + 1]; i++) {
        const n = adj.nbr[i];
        if (owner[n] === -1 && !vis0(n)) { owner[n] = o; depth[n] = depth[h] + 1; q.push(n); }
      }
    }
    if (now !== undefined && this.checks.length) this.applyChecks(k0, now);
    let best = -1, bs = 0;
    for (let k = 0; k < N; k++) if (score[k] > bs && k !== k0) { bs = score[k]; best = k; }
    return best < 0 ? null : { k: best, score: bs };
  }

  // the crosshair sat on peek point k with nothing there
  markChecked(k, now) {
    this.checks = this.checks.filter(c => c.k !== k && now - c.t < RECHECK);
    this.checks.push({ k, t: now });
  }
  // how much a checked angle still counts, seen from spot k0 (1 = not checked)
  checkFactor(k0, k, now) {
    let f = 1;
    const x0 = this.px[k0], y0 = this.py[k0], z0 = this.pz[k0];
    let ax = this.px[k] - x0, ay = this.py[k] - y0, az = this.pz[k] - z0;
    const la = Math.hypot(ax, ay, az) || 1; ax /= la; ay /= la; az /= la;
    for (const c of this.checks) {
      const age = now - c.t; if (age >= RECHECK) continue;
      let bx = this.px[c.k] - x0, by = this.py[c.k] - y0, bz = this.pz[c.k] - z0;
      const lb = Math.hypot(bx, by, bz) || 1;
      const same = c.k === k || (ax * bx + ay * by + az * bz) / lb > SAME_ANGLE;
      if (same) f = Math.min(f, 0.1 + 0.9 * age / RECHECK);
    }
    return f;
  }
  applyChecks(k0, now) {
    const score = this.score;
    for (let k = 0; k < this.N; k++) if (score[k] > 1e-6) score[k] *= this.checkFactor(k0, k, now);
  }
  // the strongest peek points from the last aimSpot call, at least `minDeg` apart seen from k0 (for the overlay)
  peekPoints(k0, n = 6, minDeg = 12) {
    const out = [], cos = Math.cos(minDeg * Math.PI / 180), score = this.score;
    const ord = [];
    for (let k = 0; k < this.N; k++) if (score[k] > 1e-4) ord.push(k);
    ord.sort((a, b) => score[b] - score[a]);
    const dir = (k) => { const v = [this.px[k] - this.px[k0], this.py[k] - this.py[k0], this.pz[k] - this.pz[k0]]; const l = Math.hypot(...v) || 1; return v.map(x => x / l); };
    for (const k of ord) {
      const d = dir(k);
      if (out.some(o => o.d[0] * d[0] + o.d[1] * d[1] + o.d[2] * d[2] > cos)) continue;
      out.push({ k, d, score: score[k] });
      if (out.length >= n) break;
    }
    return out;
  }

  // second best (for switching between angles now and then), excluding spots within 300 u of `not`
  aimSpotOther(not) {
    if (not < 0) return null;
    let best = -1, bs = 0;
    for (let k = 0; k < this.N; k++) {
      if (this.score[k] <= bs) continue;
      if ((this.px[k] - this.px[not]) ** 2 + (this.pz[k] - this.pz[not]) ** 2 < 300 * 300) continue;
      bs = this.score[k]; best = k;
    }
    return best < 0 ? null : { k: best, score: bs };
  }

  headAt(k, out) { return out.set(this.px[k], this.py[k] + 64, this.pz[k]); }
}

// Walkable neighbours between coarse spots: a short search on the nav grid from each spot (up to ~1.6 cells), so
// mass never seeps through walls. Cached on the visibility object.
export function adjacency(vis) {
  if (vis.adj) return vis.adj;
  const nav = vis.nav, N = vis.N, lists = [];
  const seen = new Uint32Array(nav.count); let gen = 0;
  for (let k = 0; k < N; k++) {
    gen++;
    const out = new Set(), q = [[vis.ids[k], 0]]; seen[vis.ids[k]] = gen;
    for (let qi = 0; qi < q.length; qi++) {
      const [n, d] = q[qi];
      for (let e = nav.start[n]; e < nav.start[n + 1]; e++) {
        const m = nav.nbr[e], nd = d + nav.cost[e];
        if (nd > 100 || seen[m] === gen) continue;
        seen[m] = gen;
        const c = vis.index[m];
        if (c >= 0) out.add(c); else q.push([m, nd]);
      }
    }
    lists.push([...out]);
  }
  const start = new Int32Array(N + 1); let t = 0;
  for (let k = 0; k < N; k++) { start[k] = t; t += lists[k].length; }
  start[N] = t;
  const nbr = new Int32Array(t); t = 0;
  for (const l of lists) for (const c of l) nbr[t++] = c;
  return (vis.adj = { start, nbr });
}
