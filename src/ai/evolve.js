import { N_W, N_IN, N_HID, N_OUT, randomGenome } from './brain.js';
import { laneSpawn, ROUND_MAX } from './duel.js';

const STORE = 'duelTrainer.ai.v2';

// Training of the AI brains with evolution strategies (OpenAI-style ES), self-play and a hall of fame.
// One network, theta, is the current champion. Each generation:
//  1. PAIRS random directions e are drawn; for each, theta + SIGMA·e and theta - SIGMA·e are tried (mirrored pairs
//     cancel out a lot of noise)
//  2. all of them play the SAME ROUNDS rounds (same spawns, same opponents: fair comparison, luck mostly cancels):
//     VS_SCRIPT against the scripted styles (yardstick, stand-and-tap, wide strafer), VS_SELF against theta itself,
//     the rest against the hall of fame (past champions, so it can't forget how to beat older styles)
//  3. score per round = damage dealt / 100 + KILL_W if it killed the enemy. Nothing for a draw or for surviving as
//     such (but dying ends its chances to deal more); scores are turned into ranks (-0.5 .. 0.5) so one lucky round can't dominate
//  4. theta moves toward the directions that ranked well (Adam optimiser, learning rate LR, small weight decay)
//  5. theta plays YARD rounds against the scripted yardstick, only to chart progress (not part of the score);
//     every HOF_EVERY generations a copy joins the hall of fame (the oldest leave past HOF_MAX)
// HEAD_START: before generation 0 the champion becomes a copy of the scripted bots' fight decisions (ai/imitate.js:
// strafing, counter-strafing, bursts). Off: in tests it levelled off lower (56-59% vs 61-63% from random), because
// strafing doesn't win in this simulation (scripted strafer vs stand-and-tap is 50/50) and the copy never crouches.
// Second method, the arena (this.algo = 'arena'): a population of ARENA_POP brains (the first one built from the
// champion: it and slightly changed copies of it). Each generation every brain duels every other one twice (same
// spawn, sides swapped), and every brain also plays the same ARENA_SCRIPTED rounds against the scripted bots (so it
// can't forget how to beat styles that aren't in the population), all scored like above (damage / 100 + KILL_W per
// kill, averaged over its rounds). The best ARENA_KEEP survive unchanged;
// the rest of the next generation are children of two survivors (better-ranked parents picked more often): each
// hidden neuron, with its incoming and outgoing weights, comes whole from one parent, then every weight gets a small
// random change (MUT_SIGMA). The champion is the generation's best.
// Third method, hunter vs survivor (this.algo = 'hunt'): two populations of HUNT_POP brains with opposite jobs. The
// survivor can't shoot; it scores for the time it stays alive (1 for lasting the whole ROUND_MAX round) + 0.5 × the
// share of its health it kept. The hunter scores 1 + the share of the round left when it kills (fast kill = up to 2),
// + 0.5 × damage / 100 so a near-kill beats a miss. Each generation every hunter meets HUNT_GAMES survivors (every
// survivor HUNT_GAMES hunters); in each population the best HUNT_KEEP survive and parent the rest, as in the arena.
// Progress is measured against scripted bots they never train against: the best hunter against the scripted wide
// strafer that doesn't shoot (kill rate), the best survivor against the scripted stand-and-tap bot (survival rate).
// Rounds run in Web Workers (ai/worker.js), one per CPU core minus two. Everything is saved in localStorage.
export const HEAD_START = false;
export const PAIRS = 24, ROUNDS = 28, VS_SCRIPT = 9, VS_SELF = 4, YARD = 120, HOF_EVERY = 5, HOF_MAX = 20;
const SIGMA = 0.05, LR = 0.02, KILL_W = 2, DECAY = 0.002, JOB_TIMEOUT = 20000;
const SCRIPTS = ['s:yard', 's:stand', 's:strafe'];
export const ARENA_POP = 50, ARENA_KEEP = 10, ARENA_SCRIPTED = 24; // scripted rounds per brain: 6 each of yard, stand, strafe, adad
const ARENA_STYLES = ['s:yard', 's:stand', 's:strafe', 's:adad']; const MUT_SIGMA = 0.04;
export const HUNT_POP = 50, HUNT_KEEP = 10, HUNT_GAMES = 20, HUNT_REF = 80;
export const METHODS = { es: 'Evolution strategies (one champion)', arena: `Arena (${ARENA_POP} bots, best ${ARENA_KEEP} survive)`, hunt: 'Hunter vs survivor (two brains, the survivor can\'t shoot)' };
// what it trains against (this.opp): 'mix' = the scheme above; 'adad' = only the simple ADAD bot (every round, and
// it's also the bot the chart measures against)
export const OPPONENTS = { mix: 'Mixed (3 scripted styles, itself, past champions)', adad: 'Only the simple ADAD bot' };

const randn = () => { let u = 0; while (!u) u = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random()); };

export class Trainer {
  constructor() {
    this.workers = []; this.running = false; this.jobId = 0; this.opp = 'mix'; this.algo = 'es'; this.pop = null;
    if (!this.load()) this.reset();
  }

  reset() {
    this.gen = 0; this.rounds = 0;
    this.theta = randomGenome(0.3);
    this.m = new Float32Array(N_W); this.v = new Float32Array(N_W); // Adam state
    this.hof = []; this.history = []; this.pretrained = false; this.pop = null;
    this.hunters = this.survivors = this.hunter = this.survivor = null;
    this.save();
  }

  // the imitation head start, in a worker (a few seconds)
  async pretrain() {
    this.ensureWorkers();
    this.phase = 'Copying the scripted bot\'s fighting style…';
    const g = await new Promise(ok => this.send(this.workers[0], { id: ++this.jobId, pretrain: 500 }, ok));
    this.theta = Float32Array.from(g); this.m.fill(0); this.v.fill(0);
    this.pretrained = true; this.phase = null;
    this.save();
  }

  // the current champion (theta); `trained` once at least one generation ran
  get champion() { return this.theta; }
  get trained() { return this.gen > 0; }

  // ---------------------------------------------------------------- workers
  // A worker that errors (or fails to load) or doesn't answer within JOB_TIMEOUT is replaced, and its batch re-sent.
  ensureWorkers() {
    const n = Math.max(1, Math.min(14, (navigator.hardwareConcurrency || 4) - 2));
    while (this.workers.length < n) this.workers.push(this.newWorker());
  }

  newWorker() {
    const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    w.pending = new Map();
    w.onmessage = (e) => { const j = w.pending.get(e.data.id); if (!j) return; w.pending.delete(e.data.id); clearTimeout(j.timer); j.ok(e.data.results); };
    w.onerror = (e) => { e.preventDefault?.(); this.lastError = e.message || 'worker failed'; this.replace(w); };
    return w;
  }

  replace(w) {
    const i = this.workers.indexOf(w);
    if (i < 0) return;
    w.terminate();
    this.workerFailures = (this.workerFailures || 0) + 1;
    const nw = this.newWorker();
    this.workers[i] = nw;
    for (const j of w.pending.values()) { clearTimeout(j.timer); this.send(nw, j.msg, j.ok); }
    w.pending.clear();
  }

  send(w, msg, ok) {
    const j = { msg, ok, timer: setTimeout(() => { this.lastError = 'a worker stopped answering'; this.replace(w); }, JOB_TIMEOUT) };
    w.pending.set(msg.id, j);
    w.postMessage(msg);
  }

  // runs matches over the workers; genomes: { key: Float32Array }
  async play(genomes, matches) {
    this.ensureWorkers();
    const W = this.workers, per = Math.ceil(matches.length / W.length), jobs = [];
    for (let i = 0; i < W.length; i++) {
      const part = matches.slice(i * per, (i + 1) * per);
      if (!part.length) break;
      const msg = { id: ++this.jobId, genomes, matches: part }, w = W[i];
      jobs.push(new Promise(ok => this.send(w, msg, ok)));
    }
    return (await Promise.all(jobs)).flat();
  }

  terminate() { for (const w of this.workers) w.terminate(); this.workers = []; }

  // ---------------------------------------------------------------- one generation
  generation() { return this.algo === 'hunt' ? this.huntGeneration() : this.algo === 'arena' ? this.arenaGeneration() : this.esGeneration(); }

  // next population: the best `keep` (fit: higher is better) unchanged, the rest children of two of them
  breed(pop, fit, keep) {
    const order = [...fit.keys()].sort((x, y) => fit[y] - fit[x]), best = order.slice(0, keep).map(c => pop[c]);
    const pick = () => { let r = Math.random() * (keep * (keep + 1) / 2); for (let i = 0; i < keep; i++) { r -= keep - i; if (r <= 0) return best[i]; } return best[0]; };
    const next = best.map(g => Float32Array.from(g));
    while (next.length < pop.length) { const a = pick(); let b = pick(); for (let t = 0; t < 4 && b === a; t++) b = pick(); next.push(this.mutate(this.cross(a, b))); }
    return { next, champ: Float32Array.from(best[0]), bestFit: fit[order[0]] };
  }

  // hunter vs survivor (see the top of the file)
  async huntGeneration() {
    const seed = () => { const p = [Float32Array.from(this.theta)]; while (p.length < HUNT_POP) p.push(this.mutate(Float32Array.from(this.theta))); return p; };
    if (!this.hunters || this.hunters.length !== HUNT_POP) this.hunters = seed();
    if (!this.survivors || this.survivors.length !== HUNT_POP) this.survivors = seed();
    const P = HUNT_POP, genomes = {};
    this.hunters.forEach((g, i) => { genomes['h' + i] = g; });
    this.survivors.forEach((g, i) => { genomes['s' + i] = g; });
    const matches = [];
    for (let r = 0; r < HUNT_GAMES; r++) {
      const perm = [...Array(P).keys()].sort(() => Math.random() - 0.5);
      for (let i = 0; i < P; i++) matches.push({ a: 'h' + i, b: 's' + perm[i], bNoShoot: true, spawn: laneSpawn() });
    }
    const res = await this.play(genomes, matches);
    const fh = new Float64Array(P), fs = new Float64Array(P);
    let kills = 0, killT = 0;
    res.forEach((r, k) => {
      const m = matches[k], h = +m.a.slice(1), s = +m.b.slice(1), dmg = Math.min(100, r.dealtA) / 100;
      fh[h] += (r.killed ? 1 + Math.max(0, 1 - r.t / ROUND_MAX) : 0) + 0.5 * dmg;
      fs[s] += (r.killed ? r.t / ROUND_MAX : 1) + 0.5 * (1 - dmg);
      if (r.killed) { kills++; killT += r.t; }
    });
    const H = this.breed(this.hunters, fh, HUNT_KEEP), S = this.breed(this.survivors, fs, HUNT_KEEP);
    this.hunters = H.next; this.survivors = S.next; this.hunter = H.champ; this.survivor = S.champ; this.theta = H.champ;
    // progress against scripted bots they never meet in training
    const ref = await this.play({ h: this.hunter, s: this.survivor }, [
      ...Array.from({ length: HUNT_REF }, () => ({ a: 'h', b: 's:strafe', bNoShoot: true, spawn: laneSpawn() })),
      ...Array.from({ length: HUNT_REF }, () => ({ a: 's:stand', b: 's', bNoShoot: true, spawn: laneSpawn() })),
    ]);
    const hr = ref.slice(0, HUNT_REF), sr = ref.slice(HUNT_REF);
    const hk = hr.filter(r => r.killed);
    this.history.push({
      algo: 'hunt', gen: this.gen, best: H.bestFit / HUNT_GAMES, mean: kills / res.length,
      yard: hk.length / HUNT_REF, yard2: sr.filter(r => !r.killed).length / HUNT_REF,
      killT: hk.length ? hk.reduce((a, r) => a + r.t, 0) / hk.length : null, popKill: kills / res.length, popKillT: kills ? killT / kills : null, hof: 0,
    });
    this.gen++;
    this.rounds += matches.length + 2 * HUNT_REF;
    if (this.gen % 5 === 0) this.save();
    return this.history[this.history.length - 1];
  }

  // the arena: round-robin between ARENA_POP brains, the best ARENA_KEEP survive and parent the rest
  async arenaGeneration() {
    if (!this.pop || this.pop.length !== ARENA_POP) {
      this.pop = [Float32Array.from(this.theta)];
      while (this.pop.length < ARENA_POP) this.pop.push(this.mutate(Float32Array.from(this.theta)));
    }
    const P = this.pop.length, genomes = {};
    this.pop.forEach((g, i) => { genomes['p' + i] = g; });
    const matches = [];
    for (let i = 0; i < P; i++) for (let j = i + 1; j < P; j++) {
      const spawn = laneSpawn();
      matches.push({ a: 'p' + i, b: 'p' + j, spawn }, { a: 'p' + j, b: 'p' + i, spawn });
    }
    // the same scripted rounds (style and spawn) for every brain
    const scripted = Array.from({ length: ARENA_SCRIPTED }, (_, r) => ({ b: ARENA_STYLES[r % ARENA_STYLES.length], spawn: laneSpawn() }));
    for (let i = 0; i < P; i++) for (const s of scripted.slice(0, this.arenaScripted ?? ARENA_SCRIPTED)) matches.push({ a: 'p' + i, b: s.b, spawn: s.spawn });
    const res = await this.play(genomes, matches);
    const fit = new Float64Array(P);
    res.forEach((r, k) => {
      const m = matches[k], a = +m.a.slice(1);
      fit[a] += r.dealtA / 100 + (r.killed ? KILL_W : 0);
      if (m.b[0] === 'p') fit[+m.b.slice(1)] += r.dealtB / 100 + (r.score === 0 ? KILL_W : 0);
    });
    for (let c = 0; c < P; c++) fit[c] /= 2 * (P - 1) + (this.arenaScripted ?? ARENA_SCRIPTED);
    const order = [...fit.keys()].sort((x, y) => fit[y] - fit[x]); // best first
    const keep = order.slice(0, ARENA_KEEP).map(c => this.pop[c]);
    this.theta = Float32Array.from(keep[0]);
    const pickParent = () => { // rank-weighted: the best is picked ARENA_KEEP times as often as the 10th
      let r = Math.random() * (ARENA_KEEP * (ARENA_KEEP + 1) / 2);
      for (let i = 0; i < ARENA_KEEP; i++) { r -= ARENA_KEEP - i; if (r <= 0) return keep[i]; }
      return keep[0];
    };
    const next = keep.map(g => Float32Array.from(g));
    while (next.length < ARENA_POP) {
      const a = pickParent(); let b = pickParent(); for (let t = 0; t < 4 && b === a; t++) b = pickParent();
      next.push(this.mutate(this.cross(a, b)));
    }
    this.pop = next;
    const yard = await this.play({ t: this.theta }, Array.from({ length: YARD }, () => ({ a: 't', b: this.opp === 'adad' ? 's:adad' : 's:yard', spawn: laneSpawn() })));
    const yardWin = yard.reduce((a, r) => a + r.score, 0) / YARD;
    this.history.push({ algo: 'arena', opp: this.opp, gen: this.gen, best: fit[order[0]], mean: fit.reduce((a, b) => a + b, 0) / P, yard: yardWin, hof: 0 });
    this.gen++;
    this.rounds += matches.length + YARD;
    if (this.gen % 5 === 0) this.save();
    return this.history[this.history.length - 1];
  }

  // child of a and b: each hidden neuron (incoming weights, bias, outgoing weights) from one parent; output biases mixed
  cross(a, b) {
    const c = new Float32Array(N_W), bH = N_IN * N_HID, iO = bH + N_HID, bO = iO + N_HID * N_OUT;
    for (let j = 0; j < N_HID; j++) {
      const p = Math.random() < 0.5 ? a : b;
      for (let i = 0; i < N_IN; i++) c[j * N_IN + i] = p[j * N_IN + i];
      c[bH + j] = p[bH + j];
      for (let o = 0; o < N_OUT; o++) c[iO + o * N_HID + j] = p[iO + o * N_HID + j];
    }
    for (let o = 0; o < N_OUT; o++) c[bO + o] = (Math.random() < 0.5 ? a : b)[bO + o];
    return c;
  }
  mutate(g) { for (let i = 0; i < N_W; i++) g[i] += MUT_SIGMA * randn(); return g; }

  // evolution strategies (see the top of the file)
  async esGeneration() {
    const th = this.theta, P = PAIRS * 2;
    const eps = Array.from({ length: PAIRS }, () => { const e = new Float32Array(N_W); for (let i = 0; i < N_W; i++) e[i] = randn(); return e; });
    const genomes = { t: th };
    eps.forEach((e, k) => {
      const a = new Float32Array(N_W), b = new Float32Array(N_W);
      for (let i = 0; i < N_W; i++) { a[i] = th[i] + SIGMA * e[i]; b[i] = th[i] - SIGMA * e[i]; }
      genomes['c' + 2 * k] = a; genomes['c' + (2 * k + 1)] = b;
    });
    this.hof.forEach((g, i) => { genomes['h' + i] = g; });
    // the shared round set: same spawn and opponent for every candidate
    const set = [];
    for (let r = 0; r < ROUNDS; r++) {
      let opp;
      if (this.opp === 'adad') opp = 's:adad';
      else if (r < VS_SCRIPT) opp = SCRIPTS[r % SCRIPTS.length];
      else if (r < VS_SCRIPT + VS_SELF) opp = 't';
      else opp = this.hof.length ? 'h' + Math.floor(Math.random() * this.hof.length) : SCRIPTS[r % SCRIPTS.length];
      set.push({ b: opp, spawn: laneSpawn() });
    }
    const matches = [];
    for (let c = 0; c < P; c++) for (const m of set) matches.push({ a: 'c' + c, b: m.b, spawn: m.spawn });
    const res = await this.play(genomes, matches);
    const fit = new Float64Array(P);
    res.forEach((r, k) => { fit[Math.floor(k / ROUNDS)] += r.dealtA / 100 + (r.killed ? KILL_W : 0); });
    for (let c = 0; c < P; c++) fit[c] /= ROUNDS;
    // ranks -> -0.5 .. 0.5
    const order = [...fit.keys()].sort((x, y) => fit[x] - fit[y]), rank = new Float64Array(P);
    order.forEach((c, i) => { rank[c] = i / (P - 1) - 0.5; });
    // gradient estimate and Adam step
    const grad = new Float32Array(N_W);
    for (let k = 0; k < PAIRS; k++) {
      const w = rank[2 * k] - rank[2 * k + 1], e = eps[k];
      if (w) for (let i = 0; i < N_W; i++) grad[i] += w * e[i];
    }
    const t = this.gen + 1, b1 = 0.9, b2 = 0.999;
    for (let i = 0; i < N_W; i++) {
      const gi = grad[i] / (PAIRS * SIGMA) - DECAY * th[i]; // ascent
      this.m[i] = b1 * this.m[i] + (1 - b1) * gi;
      this.v[i] = b2 * this.v[i] + (1 - b2) * gi * gi;
      th[i] += LR * (this.m[i] / (1 - b1 ** t)) / (Math.sqrt(this.v[i] / (1 - b2 ** t)) + 1e-8);
    }
    // progress yardstick
    const yard = await this.play({ t: th }, Array.from({ length: YARD }, () => ({ a: 't', b: this.opp === 'adad' ? 's:adad' : 's:yard', spawn: laneSpawn() })));
    const yardWin = yard.reduce((a, r) => a + r.score, 0) / YARD;
    const mean = fit.reduce((a, b) => a + b, 0) / P;
    this.history.push({ opp: this.opp, gen: this.gen, best: fit[order[P - 1]], mean, yard: yardWin, hof: this.hof.length });
    if (this.gen % HOF_EVERY === 0) { this.hof.push(Float32Array.from(th)); if (this.hof.length > HOF_MAX) this.hof.shift(); }
    this.gen++;
    this.rounds += matches.length + YARD;
    if (this.gen % 5 === 0) this.save();
    return this.history[this.history.length - 1];
  }

  // keeps running generations until stop(); onGen(stats, roundsPerSecond) after each
  async start(onGen) {
    if (this.running) return;
    this.running = true;
    if (HEAD_START && this.gen === 0 && !this.pretrained) { onGen?.(null, 0); await this.pretrain(); }
    while (this.running) {
      const t0 = performance.now(), r0 = this.rounds;
      const h = await this.generation();
      onGen?.(h, (this.rounds - r0) / ((performance.now() - t0) / 1000));
      await new Promise(r => setTimeout(r, 0));
    }
    this.save();
  }
  stop() { this.running = false; }

  // ---------------------------------------------------------------- storage
  toJSON() {
    const arr = (g) => Array.from(g, v => Math.round(v * 1e5) / 1e5);
    return { v: 2, nW: N_W, gen: this.gen, rounds: this.rounds, theta: arr(this.theta), m: arr(this.m), vv: Array.from(this.v, v => +v.toPrecision(4)), hof: this.hof.map(arr), history: this.history, opp: this.opp, pretrained: !!this.pretrained, algo: this.algo, pop: this.pop ? this.pop.map(arr) : null,
      hunters: this.hunters ? this.hunters.map(arr) : null, survivors: this.survivors ? this.survivors.map(arr) : null,
      hunter: this.hunter ? arr(this.hunter) : null, survivor: this.survivor ? arr(this.survivor) : null };
  }
  fromJSON(j) {
    if (!j || j.v !== 2 || j.nW !== N_W) return false;
    this.gen = j.gen; this.rounds = j.rounds || 0; this.history = j.history || [];
    this.theta = Float32Array.from(j.theta); this.m = Float32Array.from(j.m); this.v = Float32Array.from(j.vv);
    this.hof = j.hof.map(a => Float32Array.from(a)); this.pretrained = !!j.pretrained; this.opp = j.opp || 'mix';
    this.algo = j.algo || 'es'; this.pop = j.pop ? j.pop.map(a => Float32Array.from(a)) : null;
    const F = (a) => a ? Float32Array.from(a) : null;
    this.hunters = j.hunters ? j.hunters.map(F) : null; this.survivors = j.survivors ? j.survivors.map(F) : null;
    this.hunter = F(j.hunter); this.survivor = F(j.survivor);
    return true;
  }
  save() { try { localStorage.setItem(STORE, JSON.stringify(this.toJSON())); } catch { /* full or private mode */ } }
  load() {
    try { localStorage.removeItem('duelTrainer.ai.v1'); } catch { /* old format, no longer loadable */ }
    try { return this.fromJSON(JSON.parse(localStorage.getItem(STORE))); } catch { return false; }
  }
}
