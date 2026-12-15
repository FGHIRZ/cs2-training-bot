// Static map metrics on the coarse nav nodes, from the visibility bitsets (nav/visibility.js).
//
// Per node k (a spot where a player could stand):
//   exposure  how many spots can see your head here (normalised 0..1 over the map). Low = hidden, high = open.
//   headOnly  of those that see your head, the share that can't see your chest: a head-glitch / parapet spot.
//   angles    how many directions you can be seen from (16 sectors of 22.5°; a sector counts once 3+ spots in it
//             see you). "Play one angle at a time" = few angles.
//   escape    walking distance to the nearest spot that at most 10% of your viewers (those over 384 u away) can see (capped at ESCAPE_CAP).
//             Low = you can fall back after a shot; high = you are stuck in the open.
//
// Per site (siteAnalysis): the entries into the site area, the attackers' route to each, and for every spot near
// the site, for each entry, where on that route an enemy first becomes visible (the "first exposure" point: the
// place to pre-aim), at what range and how far before the entry (lead: early warning = more time to react).
import { MinHeap } from '../nav/navgrid.js';

const ESCAPE_CAP = 960, NEAR = 384;
const SECTORS = 16;

const popcnt = (v) => { v -= (v >>> 1) & 0x55555555; v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (((v + (v >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };

export function computeGeometry(vis) {
  const nav = vis.nav, N = vis.N, W = vis.W;
  const exposure = new Float32Array(N), headOnly = new Float32Array(N), angles = new Float32Array(N), escape = new Float32Array(N);
  const viewers = new Int32Array(N);
  let maxV = 1;
  for (let k = 0; k < N; k++) {
    let c = 0; const o = k * W;
    for (let w = 0; w < W; w++) c += popcnt(vis.head[o + w]);
    viewers[k] = c - 1; if (c - 1 > maxV) maxV = c - 1;
  }
  const sect = new Int32Array(SECTORS);
  for (let k = 0; k < N; k++) {
    exposure[k] = viewers[k] / maxV;
    const pk = vis.pos(k); let ho = 0; sect.fill(0);
    const o = k * W;
    for (let w = 0; w < W; w++) {
      let bits = vis.head[o + w];
      while (bits) {
        const b = 31 - Math.clz32(bits & -bits); bits &= bits - 1;
        const j = (w << 5) | b; if (j === k) continue;
        if (!vis.seesChest(j, k)) ho++;
        const pj = vis.pos(j);
        const a = Math.atan2(pj.z - pk.z, pj.x - pk.x);
        sect[Math.min(SECTORS - 1, Math.floor((a + Math.PI) / (2 * Math.PI) * SECTORS))]++;
      }
    }
    headOnly[k] = viewers[k] ? ho / viewers[k] : 0;
    let s = 0; for (const c of sect) if (c >= 3) s++;
    angles[k] = s;
  }
  // escape: Dijkstra on the full nav grid from each spot until a node whose coarse spot none of k's viewers see
  const dist = new Float32Array(nav.count), stamp = new Uint32Array(nav.count), done = new Uint32Array(nav.count);
  const checked = new Uint32Array(N); let gen = 0;
  const mine = new Uint32Array(W);
  for (let k = 0; k < N; k++) {
    gen++;
    // k's viewers that are further than NEAR away: the angles you would actually be shot from (spots right next to
    // you see every spot around you, so counting them would make every escape impossible)
    mine.fill(0); let far = 0;
    const pk = vis.pos(k);
    for (let w = 0, o = k * W; w < W; w++) {
      let bits = vis.head[o + w];
      while (bits) {
        const b = 31 - Math.clz32(bits & -bits); bits &= bits - 1;
        const j = (w << 5) | b, pj = vis.pos(j);
        if ((pj.x - pk.x) ** 2 + (pj.z - pk.z) ** 2 > NEAR * NEAR) { mine[w] |= 1 << b; far++; }
      }
    }
    const src = vis.ids[k], heap = new MinHeap();
    dist[src] = 0; stamp[src] = gen; heap.push(src, 0);
    let found = ESCAPE_CAP;
    while (heap.size) {
      const cur = heap.pop();
      if (done[cur] === gen) continue; done[cur] = gen;
      const d = dist[cur]; if (d >= ESCAPE_CAP) break;
      const r = vis.coarseOf(cur);
      if (r >= 0 && checked[r] !== gen) {
        checked[r] = gen;
        let common = 0; const o = r * W, limit = far * 0.1;
        for (let w = 0; w < W && common <= limit; w++) common += popcnt(vis.head[o + w] & mine[w]);
        if (common <= limit) { found = d; break; }
      }
      for (let e = nav.start[cur]; e < nav.start[cur + 1]; e++) {
        const n = nav.nbr[e], nd = d + nav.cost[e];
        if (stamp[n] !== gen || nd < dist[n]) { stamp[n] = gen; dist[n] = nd; heap.push(n, nd); }
      }
    }
    escape[k] = found;
  }
  return { exposure, headOnly, angles, escape, viewers, maxViewers: maxV };
}

// ------------------------------------------------------------------ areas
export function inArea(area, x, z) {
  for (const [x0, z0, x1, z1] of area.rects) if (x >= x0 && x < x1 && z >= z0 && z < z1) return true;
  return false;
}
// name of the first area containing a point (or null)
export function areaAt(def, x, z) {
  for (const [key, a] of Object.entries(def.areas || {})) if (inArea(a, x, z)) return key;
  return null;
}

// ------------------------------------------------------------------ site analysis
// def: map definition (areas, spawns, sites). siteKey: 'A' | 'B'.
export function siteAnalysis(vis, def, siteKey) {
  const nav = vis.nav, area = def.areas[def.sites[siteKey]];
  const inside = (n) => inArea(area, nav.x[n], nav.z[n]);
  // boundary: inside nodes with an edge from/to a main node outside
  const boundary = new Uint8Array(nav.count);
  for (let a = 0; a < nav.count; a++) {
    if (!nav.main[a]) continue;
    for (let e = nav.start[a]; e < nav.start[a + 1]; e++) {
      const b = nav.nbr[e]; if (!nav.main[b]) continue;
      const ia = inside(a), ib = inside(b);
      if (ia && !ib) boundary[a] = 1; else if (!ia && ib) boundary[b] = 1;
    }
  }
  // cluster boundary nodes along nav edges -> entries
  // (or the map's own list of chokepoints, for a site out in the open: def.siteEntries)
  const seen = new Uint8Array(nav.count), entries = [];
  const given = def.siteEntries?.[siteKey];
  if (given) for (const g of given) {
    const centre = nav.nearest({ x: g.pos[0], y: 400, z: g.pos[1] });
    if (centre < 0) continue;
    const members = [];
    for (let n = 0; n < nav.count; n++)
      if (nav.main[n] && Math.hypot(nav.x[n] - nav.x[centre], nav.z[n] - nav.z[centre]) < 100 && Math.abs(nav.y[n] - nav.y[centre]) < 40) members.push(n);
    entries.push({ members, centre, given: g });
  }
  if (!given) for (let s = 0; s < nav.count; s++) {
    if (!boundary[s] || seen[s]) continue;
    const members = [s], q = [s]; seen[s] = 1;
    while (q.length) {
      const c = q.pop();
      for (let e = nav.start[c]; e < nav.start[c + 1]; e++) { const n = nav.nbr[e]; if (boundary[n] && !seen[n]) { seen[n] = 1; members.push(n); q.push(n); } }
    }
    let cx = 0, cz = 0; for (const m of members) { cx += nav.x[m]; cz += nav.z[m]; } cx /= members.length; cz /= members.length;
    let centre = members[0], bd = Infinity;
    for (const m of members) { const d = (nav.x[m] - cx) ** 2 + (nav.z[m] - cz) ** 2; if (d < bd) { bd = d; centre = m; } }
    entries.push({ members, centre });
  }
  // routes from the attackers' spawn and the defenders' spawn; name each entry after the area just outside it
  const spawnNode = (p) => nav.nearest({ x: p[0], y: 200, z: p[1] });
  const atk = spawnNode(def.spawns.attack[0]), dfn = spawnNode(def.spawns.defend[0]);
  const avoidSite = (n) => (inside(n) ? 1e5 : 0); // reach each entry from outside, not through the site
  for (const en of entries) {
    en.route = nav.findPath(atk, en.centre, avoidSite) || [];
    const fromDef = nav.findPath(dfn, en.centre, avoidSite) || [];
    en.atkLen = pathLen(nav, en.route); en.defLen = pathLen(nav, fromDef);
    // the node just before entering: its area names the entry
    let outsideName = null;
    for (let i = en.route.length - 1; i >= 0; i--) if (!inside(en.route[i])) { outsideName = areaAt(def, nav.x[en.route[i]], nav.z[en.route[i]]); break; }
    en.from = outsideName;
    en.name = en.given?.name ?? (outsideName ? def.areas[outsideName].name : 'side');
    // attacker-side: not much further for the attackers than for the defenders (the CT-side entries are 3x+ further)
    en.attackSide = en.given ? en.given.side === 'T' : en.atkLen < en.defLen * 2.5;
    // a route walked into the site: route ends at the entry; cumulative distance along it
    en.cum = cumLen(nav, en.route);
  }
  // spots: coarse nodes inside the site or within 320 units of it (def.holdMargin for open sites)
  const spots = [], margin = def.holdMargin?.[siteKey] ?? 320;
  for (let k = 0; k < vis.N; k++) {
    const n = vis.ids[k], x = nav.x[n], z = nav.z[n];
    if (!inside(n) && !nearArea(area, x, z, margin)) continue;
    const watch = [];
    for (let ei = 0; ei < entries.length; ei++) {
      const en = entries[ei]; if (!en.attackSide || !en.route.length) continue;
      // first node on the route whose coarse spot sees (and is seen by) k's eye
      let first = -1;
      for (let i = 0; i < en.route.length; i++) { const r = vis.coarseOf(en.route[i]); if (r >= 0 && vis.sees(k, r)) { first = i; break; } }
      if (first < 0) continue;
      const p = en.route[first];
      watch.push({
        entry: ei, node: p,
        range: Math.hypot(nav.x[p] - x, nav.y[p] - nav.y[n], nav.z[p] - z),
        lead: en.cum[en.route.length - 1] - en.cum[first], // how far before the entry you first see them
      });
    }
    spots.push({ k, node: n, inside: inside(n), watch });
  }
  return { siteKey, area, entries, spots, atkSpawn: atk, defSpawn: dfn };
}

function nearArea(area, x, z, m) {
  for (const [x0, z0, x1, z1] of area.rects) if (x >= x0 - m && x < x1 + m && z >= z0 - m && z < z1 + m) return true;
  return false;
}
function pathLen(nav, p) { return p.length ? cumLen(nav, p)[p.length - 1] : Infinity; }
function cumLen(nav, p) {
  const c = new Float32Array(p.length);
  for (let i = 1; i < p.length; i++) c[i] = c[i - 1] + Math.hypot(nav.x[p[i]] - nav.x[p[i - 1]], nav.z[p[i]] - nav.z[p[i - 1]]);
  return c;
}
