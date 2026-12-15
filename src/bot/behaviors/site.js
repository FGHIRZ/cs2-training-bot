// Everything a behaviour needs to know about one bomb site, built once per site from the map meta
// (meta/geometry.js siteAnalysis + the visibility metrics).
//   goal        the nav node attackers head for (the plant spot: the walkable node nearest the site's middle)
//   spots       hold candidates (site analysis spots that watch at least one attacker entry), with a static score
//   holdPrior   per coarse spot: where a defender is likely to hold (attackers start from this belief)
//   routes      attacker routes: spawn -> entry -> goal, as raw nav node lists with cumulative distances
//               (defenders start believing the attackers are somewhere along these)
import { inArea } from '../../meta/geometry.js';

export function siteContext(game, siteKey) {
  const meta = game.meta, cache = (meta.siteCtx ||= {});
  if (cache[siteKey]) return cache[siteKey];
  const sa = meta.sites[siteKey], vis = meta.vis, geo = meta.geo, nav = vis.nav, area = sa.area;
  // goal: node inside the site nearest its rectangles' centre, on the lowest floor there
  let cx = 0, cz = 0, n = 0;
  for (const [x0, z0, x1, z1] of area.rects) { const a = (x1 - x0) * (z1 - z0); cx += (x0 + x1) / 2 * a; cz += (z0 + z1) / 2 * a; n += a; }
  cx /= n; cz /= n;
  let goal = -1, bd = Infinity;
  for (let i = 0; i < nav.count; i++) {
    if (!nav.main[i] || nav.crouchOnly[i] || !inArea(area, nav.x[i], nav.z[i])) continue;
    const d = (nav.x[i] - cx) ** 2 + (nav.z[i] - cz) ** 2 + nav.y[i] * nav.y[i];
    if (d < bd) { bd = d; goal = i; }
  }
  const atkEntries = sa.entries.map((e, i) => ({ ...e, index: i })).filter(e => e.attackSide && e.route.length);
  const routes = atkEntries.map(e => {
    const tail = nav.findPath(e.centre, goal) || [e.centre];
    const nodes = e.route.concat(tail.slice(1));
    const cum = new Float32Array(nodes.length);
    for (let i = 1; i < nodes.length; i++) cum[i] = cum[i - 1] + Math.hypot(nav.x[nodes[i]] - nav.x[nodes[i - 1]], nav.z[nodes[i]] - nav.z[nodes[i - 1]]);
    return { entry: e.index, name: e.name, nodes, cum, w: 1 };
  });
  // hold spots and their static score (geometry only; the learner adds experience in phase 4)
  const spots = sa.spots.filter(s => s.watch.length).map(s => ({ ...s, score: holdScore(s, geo, atkEntries.length) }));
  const holdPrior = new Float32Array(vis.N);
  for (const s of spots) holdPrior[s.k] += Math.exp(2 * s.score);
  // some chance the defender is still around the CT-side entries (late, rotating)
  let tot = 0; for (const v of holdPrior) tot += v;
  const side = sa.entries.filter(e => !e.attackSide);
  for (const e of side) for (const m of e.members) { const c = vis.coarseOf(m); if (c >= 0) holdPrior[c] += tot * 0.15 / Math.max(1, side.length * e.members.length); }
  const inside = new Float32Array(vis.N);
  for (let k = 0; k < vis.N; k++) { const p = vis.pos(k); if (inArea(area, p.x, p.z)) inside[k] = 1; }
  return (cache[siteKey] = { siteKey, sa, area, goal, routes, spots, holdPrior, inside, atkEntries });
}

// Static quality of a hold spot (higher = better): sees more of the attackers' entries, with early warning (lead),
// from a spot that's hard to see (exposure), covered below the head (headOnly), with cover close by (escape)
// and few directions to watch (angles).
export function holdScore(s, geo, nEntries) {
  const k = s.k;
  const lead = s.watch.reduce((a, w) => a + Math.min(1, w.lead / 800), 0) / Math.max(1, s.watch.length);
  return 0.9 * s.watch.length / Math.max(1, nEntries) + 0.3 * lead
    - 0.8 * geo.exposure[k] + 0.8 * geo.headOnly[k] + 0.4 * (1 - geo.escape[k] / 960) - 0.03 * geo.angles[k];
}

// softmax pick (temperature t) from [{score}] — variety instead of always the single best spot
export function pickSoft(list, t = 0.25, rnd = Math.random) {
  if (!list.length) return null;
  const m = Math.max(...list.map(s => s.score));
  const w = list.map(s => Math.exp((s.score - m) / t));
  let r = rnd() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < list.length; i++) { r -= w[i]; if (r <= 0) return list[i]; }
  return list[list.length - 1];
}
