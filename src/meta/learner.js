// The map meta, learned from rounds: which hold spots and which attack plans win, per site.
//
// Arms (the choices a bot can make at the start of a site round):
//   defender  a hold spot: ~30 candidates per site, best by geometry but spread out (no two within 128 u), plus one
//             control spot that should be learned as bad: a spot in the site that sees none of the attackers'
//             entries (they walk in unseen and plant). (An "open middle" spot is not bad in a 1v1: it sees every
//             entry early, which is why the control is chosen by what it watches, not by exposure.)
//   attacker  an entry x a style (clear / rush)
// Each arm keeps decayed win/loss counts: posterior Beta(1 + w, 1 + l). After every round on a site, all that site's
// counts are multiplied by DECAY (0.998: a memory of ~500 rounds; 0.995 kept only ~6 results per spot, too few to
// tell spots apart in noisy 1v1s), so the meta can move.
// Picking is Thompson sampling: draw a win rate from each arm's posterior, take the best draw. New or uncertain arms
// get tried (wide posteriors draw high sometimes), clearly bad ones fade out, and nothing is ever ruled out for good.
// Usage counts (decayed the same way) make the meta visible to the other side: attackers expect the popular hold
// spots, defenders expect the popular routes (counter-play, scaled by the bot's metaKnowledge).
// Also logged: where kills happen (killer and victim spots), for the fights heat map.
// Stored in IndexedDB per map (+ a hash of its geometry: spot indices depend on it), exportable as JSON.
import { idbGet, idbPut, idbDel } from '../nav/visibility.js';

export const DECAY = 0.998;
const N_SPOTS = 30, SPREAD = 128;

export class Learner {
  constructor(meta, mapId) {
    this.meta = meta; this.mapId = mapId; this.vis = meta.vis;
    this.key = `meta:${mapId}:${meta.vis.hash()}`;
    this.reset(false);
  }

  reset(save = true) {
    this.sites = {}; this.rounds = 0;
    this.kills = new Float32Array(this.vis.N); this.deaths = new Float32Array(this.vis.N);
    if (save) idbDel(this.key).catch(() => {});
  }

  // ------------------------------------------------------------------ arms
  site(ctx) {
    const key = ctx.siteKey;
    if (this.sites[key]?.candidates) return this.sites[key];
    // (loaded sites have counts but no candidate list yet: rebuild it, keeping the counts)
    const s = (this.sites[key] ||= { def: {}, atk: {}, rounds: 0 });
    // candidates: greedy by geometric score with spacing; then the control spot
    const sorted = [...ctx.spots].sort((a, b) => b.score - a.score), picked = [];
    for (const sp of sorted) {
      if (picked.length >= N_SPOTS) break;
      const p = this.vis.pos(sp.k);
      if (picked.some(q => { const o = this.vis.pos(q.k); return Math.hypot(o.x - p.x, o.z - p.z) < SPREAD && Math.abs(o.y - p.y) < 40; })) continue;
      picked.push(sp);
    }
    // control: inside the site, blind to every attacker entry; the one nearest the site's middle
    const goal = this.vis.nav.pos(ctx.goal);
    let control = null, cd = Infinity;
    for (const sp of ctx.sa.spots) {
      if (!sp.inside || sp.watch.length) continue;
      const p = this.vis.pos(sp.k), d = Math.hypot(p.x - goal.x, p.z - goal.z);
      if (d < cd) { cd = d; control = sp; }
    }
    if (control) picked.push({ ...control, score: -1, control: true });
    s.candidates = picked;
    for (const sp of picked) s.def[sp.k] ||= [0, 0, 0];
    for (const e of ctx.atkEntries) for (const style of ['clear', 'rush']) s.atk[`${e.index}|${style}`] ||= [0, 0, 0];
    s.control = control?.k ?? -1;
    return s;
  }

  // Thompson pick of a hold spot (returns a spot object from the site context)
  pickSpot(ctx) {
    const s = this.site(ctx);
    let best = null, bv = -1;
    for (const sp of s.candidates) { const [w, l] = s.def[sp.k]; const v = betaSample(1 + w, 1 + l); if (v > bv) { bv = v; best = sp; } }
    return best;
  }
  // Thompson pick of { entry, style }
  pickAttack(ctx) {
    const s = this.site(ctx);
    let best = null, bv = -1;
    for (const [k, [w, l]] of Object.entries(s.atk)) { const v = betaSample(1 + w, 1 + l); if (v > bv) { bv = v; best = k; } }
    const [entry, style] = best.split('|');
    return { entry: +entry, style };
  }
  // geometric (non-learned) pick among the candidates, for bots that don't use the meta
  candidates(ctx) { return this.site(ctx).candidates; }

  // ------------------------------------------------------------------ counter-play priors
  // attackers' belief: geometric hold prior blended with how often defenders pick each spot
  attackPrior(ctx, m) {
    const s = this.site(ctx), out = Float32Array.from(ctx.holdPrior);
    let g = 0; for (const v of out) g += v;
    let u = 0; for (const sp of s.candidates) u += s.def[sp.k][2];
    if (m <= 0 || u < 1) return out;
    for (let i = 0; i < out.length; i++) out[i] = (1 - m) * out[i] / g;
    for (const sp of s.candidates) out[sp.k] += m * s.def[sp.k][2] / u;
    return out;
  }
  // defenders' belief: route weights from how often attackers come through each entry
  routeWeights(ctx, m) {
    const s = this.site(ctx), use = {};
    let u = 0;
    for (const [k, v] of Object.entries(s.atk)) { const e = +k.split('|')[0]; use[e] = (use[e] || 0) + v[2]; u += v[2]; }
    return ctx.routes.map(r => (1 - m) / ctx.routes.length + (u > 0 ? m * (use[r.entry] || 0) / u : m / ctx.routes.length));
  }

  // ------------------------------------------------------------------ results
  // round: { site ctx, spotK (or spotKs: one per defender), entry, style, winner: 'T' | 'CT',
//   kills: [{ killer, victim }] world positions (optional) }
  record(ctx, res) {
    const s = this.site(ctx);
    for (const v of Object.values(s.def)) { v[0] *= DECAY; v[1] *= DECAY; v[2] *= DECAY; }
    for (const v of Object.values(s.atk)) { v[0] *= DECAY; v[1] *= DECAY; v[2] *= DECAY; }
    const ctWin = res.winner === 'CT';
    // every defender's spot shares the round's result (teams: spotKs)
    for (const k of res.spotKs || [res.spotK]) { const d = s.def[k]; if (d) { d[ctWin ? 0 : 1]++; d[2]++; } }
    const a = s.atk[`${res.entry}|${res.style}`]; if (a) { a[ctWin ? 1 : 0]++; a[2]++; }
    for (const kill of res.kills || (res.kill ? [res.kill] : [])) {
      const kn = this.spotAt(kill.killer), vn = this.spotAt(kill.victim);
      if (kn >= 0) this.kills[kn]++; if (vn >= 0) this.deaths[vn]++;
    }
    s.rounds++; this.rounds++;
    this.dirty = true;
  }
  spotAt(p) { const n = this.vis.nav.nearest(p); return n >= 0 ? this.vis.coarseOf(n) : -1; }

  // ------------------------------------------------------------------ reports
  // arms with posterior mean and effective sample size, best first
  table(ctx) {
    const s = this.site(ctx);
    const spots = s.candidates.map(sp => { const [w, l, u] = s.def[sp.k]; return { k: sp.k, control: !!sp.control, mean: (1 + w) / (2 + w + l), n: w + l, use: u, geo: sp.score }; })
      .sort((a, b) => b.mean - a.mean);
    const plans = Object.entries(s.atk).map(([k, [w, l, u]]) => {
      const [e, style] = k.split('|'); const en = ctx.atkEntries.find(x => x.index === +e);
      return { entry: +e, name: en?.name ?? e, style, mean: (1 + w) / (2 + w + l), n: w + l, use: u };
    }).sort((a, b) => b.mean - a.mean);
    return { spots, plans, rounds: s.rounds };
  }
  // per coarse spot: learned defender win rate (NaN where no candidate / no data)
  spotLayer(ctx) {
    const s = this.site(ctx), out = new Float32Array(this.vis.N).fill(NaN);
    for (const sp of s.candidates) { const [w, l] = s.def[sp.k]; if (w + l >= 0.5) out[sp.k] = (1 + w) / (2 + w + l); }
    return out;
  }

  // ------------------------------------------------------------------ storage
  toJSON() {
    const sites = {};
    for (const [k, s] of Object.entries(this.sites)) sites[k] = { def: s.def, atk: s.atk, rounds: s.rounds };
    return { version: 1, map: this.mapId, key: this.key, rounds: this.rounds, sites, kills: Array.from(this.kills), deaths: Array.from(this.deaths) };
  }
  fromJSON(j) {
    if (!j || j.key !== this.key) return false;
    this.sites = {};
    for (const [k, s] of Object.entries(j.sites || {})) this.sites[k] = { def: s.def, atk: s.atk, rounds: s.rounds || 0 };
    this.rounds = j.rounds || 0;
    if (j.kills?.length === this.vis.N) { this.kills.set(j.kills); this.deaths.set(j.deaths); }
    return true;
  }
  async load() { const j = await idbGet(this.key).catch(() => null); return this.fromJSON(j); }
  async save() { this.dirty = false; await idbPut(this.key, this.toJSON()).catch(() => {}); }
}

// ------------------------------------------------------------------ random draws
function randn() { let u = 0; while (!u) u = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random()); }
// Gamma(k, 1), Marsaglia-Tsang (k < 1 boosted)
function gamma(k) {
  if (k < 1) return gamma(k + 1) * Math.pow(Math.random(), 1 / k);
  const d = k - 1 / 3, c = 1 / Math.sqrt(9 * d);
  for (;;) {
    let x, v;
    do { x = randn(); v = 1 + c * x; } while (v <= 0);
    v = v * v * v; const u = Math.random();
    if (u < 1 - 0.0331 * x ** 4 || Math.log(u) < 0.5 * x * x + d * (1 - v + Math.log(v))) return d * v;
  }
}
export function betaSample(a, b) { const x = gamma(a), y = gamma(b); return x / (x + y); }
