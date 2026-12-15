// Free-camera heat map of the map metrics (H cycles through them). One flat tile per coarse nav node, coloured
// blue (low) -> green -> yellow -> red (high). Site layers also mark the site's entries (white = attackers come
// from here, grey = defenders' side) and the first-exposure points: where a holder first sees an attacker.
import * as THREE from '../three.js';

export const LAYERS = [
  { id: 'exposure', name: 'Exposure', help: 'how many spots see your head here (red = open, blue = hidden)' },
  { id: 'headOnly', name: 'Head-only cover', help: 'share of viewers that see your head but not your chest (red = head-glitch)' },
  { id: 'angles', name: 'Angles', help: 'directions you can be shot from, of 16 (blue = one angle at a time)' },
  { id: 'escape', name: 'Escape', help: 'walk to a spot hidden from 90% of your far viewers (blue = cover close, red = stuck in the open)' },
  { id: 'siteA', name: 'A site: entries watched', help: 'attacker entries into A you see from here (red = all), white = entries, dots = first-exposure points' },
  { id: 'siteB', name: 'B site: entries watched', help: 'attacker entries into B you see from here (red = all), white = entries, dots = first-exposure points' },
  { id: 'learnA', name: 'A site: learned hold spots', help: 'defender win rate on each hold spot, learned from site rounds (red = 70%+, blue = 30% or less)' },
  { id: 'learnB', name: 'B site: learned hold spots', help: 'defender win rate on each hold spot, learned from site rounds (red = 70%+, blue = 30% or less)' },
  { id: 'fights', name: 'Where fights happen', help: 'kills and deaths per spot over the learned rounds (red = most)' },
];

const ramp = (t, c) => {
  t = Math.max(0, Math.min(1, t));
  // blue -> cyan -> green -> yellow -> red
  const stops = [[0.15, 0.35, 0.95], [0.1, 0.8, 0.9], [0.2, 0.85, 0.3], [0.95, 0.85, 0.15], [0.95, 0.2, 0.15]];
  const f = t * (stops.length - 1), i = Math.min(stops.length - 2, Math.floor(f)), u = f - i;
  return c.setRGB(...stops[i].map((v, k) => v + (stops[i + 1][k] - v) * u));
};

export class HeatMap {
  constructor(scene) { this.scene = scene; this.group = null; this.layer = -1; this.data = null; }

  // data: { vis, geo, sites: { A, B } } (sites may be missing on maps without site annotations)
  setData(data) { this.dispose(); this.data = data; this.layer = -1; }

  // show the given layer index (or -1 for none)
  show(layer) {
    if (layer === this.layer) { if (this.group) this.group.visible = layer >= 0; return; }
    this.disposeMeshes(); this.layer = layer;
    if (layer < 0 || !this.data) return;
    const { vis, geo, sites } = this.data, L = LAYERS[layer], N = vis.N;
    const vals = new Float32Array(N).fill(NaN);
    let marks = null;
    if (L.id.startsWith('learn')) {
      const lr = this.data.learner; if (!lr) return;
      vals.set(lr.spotLayer(this.data.siteCtxFor(L.id.slice(-1))));
      for (let k = 0; k < N; k++) if (!Number.isNaN(vals[k])) vals[k] = (vals[k] - 0.3) / 0.4; // 30% blue .. 70% red
    } else if (L.id === 'fights') {
      const lr = this.data.learner; if (!lr) return;
      let max = 0; for (let k = 0; k < N; k++) max = Math.max(max, lr.kills[k] + lr.deaths[k]);
      if (!max) return;
      for (let k = 0; k < N; k++) { const v = lr.kills[k] + lr.deaths[k]; if (v > 0) vals[k] = Math.sqrt(v / max); }
    } else if (L.id in geo) {
      const a = geo[L.id];
      const max = L.id === 'angles' ? 16 : L.id === 'escape' ? 960 : 1;
      for (let k = 0; k < N; k++) vals[k] = a[k] / max;
    } else {
      const sa = sites?.[L.id.slice(-1)]; if (!sa) return;
      const nAtk = sa.entries.filter(e => e.attackSide).length || 1;
      for (const s of sa.spots) vals[s.k] = s.watch.length / nAtk;
      marks = sa;
    }
    this.group = new THREE.Group();
    // tiles
    const geom = new THREE.PlaneGeometry(56, 56).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.75, depthWrite: false, side: THREE.DoubleSide });
    let count = 0; for (let k = 0; k < N; k++) if (!Number.isNaN(vals[k])) count++;
    if (!count) { this.group = null; return; }
    const mesh = new THREE.InstancedMesh(geom, mat, count);
    const m4 = new THREE.Matrix4(), c = new THREE.Color();
    let i = 0;
    for (let k = 0; k < N; k++) {
      if (Number.isNaN(vals[k])) continue;
      const p = vis.pos(k);
      m4.makeTranslation(p.x, p.y + 1.5, p.z); mesh.setMatrixAt(i, m4); mesh.setColorAt(i, ramp(vals[k], c)); i++;
    }
    mesh.count = i; mesh.renderOrder = 1;
    this.group.add(mesh);
    // site marks: entry nodes + the first-exposure points
    if (marks) {
      const pts = [], cols = [];
      const nav = vis.nav;
      for (const e of marks.entries) for (const n of e.members) {
        pts.push(nav.x[n], nav.y[n] + 4, nav.z[n]);
        const v = e.attackSide ? 1 : 0.45; cols.push(v, v, v);
      }
      const fe = new Set(); for (const s of marks.spots) for (const w of s.watch) fe.add(w.node);
      for (const n of fe) { pts.push(nav.x[n], nav.y[n] + 6, nav.z[n]); cols.push(1, 0.3, 0.9); }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(pts, 3));
      g.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
      const ptsObj = new THREE.Points(g, new THREE.PointsMaterial({ size: 9, vertexColors: true, depthTest: false }));
      ptsObj.renderOrder = 2;
      this.group.add(ptsObj);
    }
    this.scene.add(this.group);
  }

  disposeMeshes() {
    if (!this.group) return;
    this.scene.remove(this.group);
    this.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); });
    this.group = null;
  }
  dispose() { this.disposeMeshes(); this.data = null; }
}

// K overlay: one bot's threat map (bot/knowledge.js), live. Tiles scale and redden with the belief that the enemy
// is there; empty spots are hidden.
export class ThreatView {
  constructor(scene) { this.scene = scene; this.mesh = null; this.vis = null; }
  // red/yellow = believed threat; green = ground the bot has seen empty in the last few seconds (fades);
  // cyan = angles it has checked (sweeping); magenta = where its crosshair is going now
  show(bot, vis) {
    if (!bot) { if (this.mesh) this.mesh.visible = false; return; }
    if (this.vis !== vis) this.build(vis);
    const know = bot.know, p = know.p, N = vis.N, m4 = new THREE.Matrix4(), c = new THREE.Color();
    const now = bot.game.now, checked = new Map(know.checks.map(x => [x.k, now - x.t]));
    const aimK = bot.behavior?.aimK ?? -1;
    let max = 1e-9; for (let k = 0; k < N; k++) if (p[k] > max) max = p[k];
    for (let k = 0; k < N; k++) {
      const v = Math.sqrt(p[k] / max), q = this.pos[k];
      const age = now - know.seenAt[k], seen = age < 6 ? 1 - age / 6 : 0;
      let s = 0;
      if (k === aimK) { s = 1.3; c.setRGB(1, 0.2, 1); }
      else if (checked.has(k) && checked.get(k) < 4) { s = 1.1; c.setRGB(0.2, 0.9, 1); }
      else if (v >= 0.04) { s = 0.35 + 0.65 * v; c.setRGB(1, 0.85 * (1 - v), 0.2 * (1 - v)); }
      else if (seen > 0) { s = 0.25 + 0.3 * seen; c.setRGB(0.15, 0.35 + 0.5 * seen, 0.2); }
      m4.makeScale(s, 1, s).setPosition(q.x, q.y + 2.5, q.z);
      this.mesh.setMatrixAt(k, m4);
      this.mesh.setColorAt(k, c);
    }
    this.mesh.instanceMatrix.needsUpdate = true; this.mesh.instanceColor.needsUpdate = true;
    this.mesh.visible = true;
  }
  build(vis) {
    if (this.mesh) { this.scene.remove(this.mesh); this.mesh.geometry.dispose(); this.mesh.material.dispose(); }
    this.vis = vis;
    this.pos = Array.from({ length: vis.N }, (_, k) => vis.pos(k));
    const geom = new THREE.PlaneGeometry(56, 56).rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.8, depthWrite: false, depthTest: false, side: THREE.DoubleSide });
    this.mesh = new THREE.InstancedMesh(geom, mat, vis.N);
    this.mesh.setColorAt(0, new THREE.Color());
    this.mesh.renderOrder = 2; this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }
}
