import * as THREE from './three.js';
import { agentModels } from './agents.js';
import { createWeaponMesh, weaponLoaded } from './weapons.js';

// CS2 first-person (viewmodel) rig for the knife, extracted by tools/extract_weapons.py from the local CS2 install:
//   src/assets/weapons/knife/vm.json + vm.bin  - the viewmodel skeleton (animation/skeletons/characters/viewmodel,
//       56 bones: root_motion, wpn, both arms, hands, fingers) and the knife viewmodel clips from
//       animation/anims/viewmodel/knife/_default_knife/ (idle, draw, light/heavy miss/hit/backstab).
// The clips are authored in CS2's viewmodel space: camera at the eye, x forward, y left, z up, drawn with
// viewmodel_fov 60. So unlike the old hand-framed knife, the arms and knife sit exactly where CS2 puts them.
//
// The first-person arms mesh comes from the agent models (src/assets/agents/, view 'first'): it was bound to the
// agent's world skeleton, so here its skin indices are remapped by bone name onto the viewmodel skeleton and the
// inverse bind matrices come from the agent's bind pose. The agent's arm TWIST helper bones (not in the viewmodel
// skeleton) fold into their parent arm bone. The knife mesh hangs on the viewmodel's `wpn` bone (identity).
const BASE = new URL('./assets/weapons/knife/', import.meta.url).href;
const CONV = new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1);
const IDENTITY = new THREE.Matrix4();
const ONE = new THREE.Vector3(1, 1, 1);
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _v2 = new THREE.Vector3(), _q2 = new THREE.Quaternion();

let vm = null;
let preloadPromise = null;
const skins = new Map(); // agentId -> [{ geometry, material }]

function fetchJson(url) { return fetch(url).then(r => { if (!r.ok) throw new Error(url + ': ' + r.status); return r.json(); }); }

export function preloadViewmodel() {
  if (!preloadPromise) {
    preloadPromise = Promise.all([
      fetchJson(BASE + 'vm.json'),
      fetch(BASE + 'vm.bin').then(r => { if (!r.ok) throw new Error('vm.bin: ' + r.status); return r.arrayBuffer(); }),
    ]).then(([meta, buf]) => {
      const sk = meta.skeleton, K = sk.names.length;
      const clips = {};
      for (const [name, c] of Object.entries(meta.clips)) clips[name] = { frames: c.frames, off: c.offset >> 2, duration: c.duration, loop: !!c.loop };
      vm = {
        names: sk.names, index: Object.fromEntries(sk.names.map((n, i) => [n, i])), parents: sk.parents, K,
        restPos: Float32Array.from(sk.pos.flat()), restRot: Float32Array.from(sk.rot.flat()),
        clips, data: new Float32Array(buf),
      };
      return vm;
    }).catch(e => { console.warn('Knife viewmodel animations unavailable:', e); return null; });
  }
  return preloadPromise;
}
export function viewmodelLoaded() { return !!vm; }
export function viewmodelClipDuration(name) { return vm?.clips[name]?.duration ?? 0; }

// topological bone order (parents first)
function boneOrder(parents) {
  const K = parents.length, order = [], done = new Uint8Array(K);
  const visit = (i) => { if (done[i]) return; const p = parents[i]; if (p >= 0 && !done[p]) visit(p); done[i] = 1; order.push(i); };
  for (let i = 0; i < K; i++) visit(i);
  return order;
}

// First-person arms geometry of an agent, re-skinned onto the viewmodel skeleton (cached per agent).
function buildArms(agentId) {
  if (skins.has(agentId)) return skins.get(agentId);
  const model = agentModels.get(agentId);
  if (!model || !vm) return null;
  const { K, index, parents, restPos, restRot, order, materials, primitives } = model;
  // agent bind pose global matrices (model space, root at the origin), same as createAgentFigure's inverses
  const bind = Array.from({ length: K }, () => new THREE.Matrix4());
  for (const i of order) {
    _v.set(restPos[i * 3], restPos[i * 3 + 1], restPos[i * 3 + 2]);
    _q.set(restRot[i * 4], restRot[i * 4 + 1], restRot[i * 4 + 2], restRot[i * 4 + 3]);
    _v2.set(0, 0, 0); _q2.identity();
    const local = new THREE.Matrix4().compose(_v, _q, ONE);
    if (parents[i] < 0) bind[i].copy(local); else bind[i].multiplyMatrices(bind[parents[i]], local);
  }
  // agent bone -> viewmodel bone (by name; TWIST helpers fold into the parent arm bone)
  const agentToVm = new Int32Array(K).fill(-1);
  for (let i = 0; i < K; i++) {
    const name = Object.keys(index).find(k => index[k] === i);
    let vi = vm.index[name];
    if (vi === undefined) { const base = name.replace(/_TWIST\d*$/, ''); vi = vm.index[base]; }
    if (vi !== undefined) agentToVm[i] = vi;
  }
  // inverse bind matrices for the viewmodel bones, from the agent bind pose
  const invBinds = vm.names.map((name, bi) => {
    let ai = index[name];
    if (ai === undefined) ai = index[name.replace(/_TWIST\d*$/, '')];
    return ai === undefined ? new THREE.Matrix4() : bind[ai].clone().invert();
  });
  const prims = [];
  for (const p of primitives) {
    if ((p.view || 'third') !== 'first') continue;
    const src = p.geometry, pos = src.attributes.position, skinIndex = src.attributes.skinIndex;
    const idx = new Uint16Array(pos.count * 4);
    for (let i = 0; i < idx.length; i++) { const b = agentToVm[skinIndex.array[i]]; idx[i] = b >= 0 ? b : 0; }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', pos);
    g.setAttribute('normal', src.attributes.normal);
    g.setAttribute('uv', src.attributes.uv);
    g.setAttribute('skinWeight', src.attributes.skinWeight);
    g.setAttribute('skinIndex', new THREE.BufferAttribute(idx, 4));
    g.setIndex(src.index);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(20, 0, 0), 80);
    prims.push({ geometry: g, material: materials[p.material] });
  }
  const res = { prims, invBinds };
  skins.set(agentId, res);
  return res;
}

// One knife viewmodel: first-person arms of `agentId` on the viewmodel skeleton holding the extracted knife mesh.
// holder is in the viewmodel scene (camera at the origin looking -Z, viewmodel_fov 60); call update(clip, t) each frame.
export function createKnifeViewmodel(agentId) {
  if (!vm || !weaponLoaded('knife')) return null;
  const arms = buildArms(agentId);
  if (!arms) return null;
  const knife = createWeaponMesh('knife');
  if (!knife) return null;
  const K = vm.K;
  const holder = new THREE.Group();
  const root = new THREE.Group(); // Source viewmodel space (x forward, y left, z up) -> simulator camera space
  root.matrixAutoUpdate = false; root.matrix.copy(CONV);
  holder.add(root);
  const bones = [];
  for (let i = 0; i < K; i++) {
    const b = new THREE.Bone(); b.name = vm.names[i]; b.matrixAutoUpdate = false;
    bones.push(b);
  }
  for (let i = 0; i < K; i++) { if (vm.parents[i] < 0) root.add(bones[i]); else bones[vm.parents[i]].add(bones[i]); }
  const skeleton = new THREE.Skeleton(bones, arms.invBinds);
  const meshes = [];
  for (const p of arms.prims) {
    const m = new THREE.SkinnedMesh(p.geometry, p.material);
    m.frustumCulled = false; m.castShadow = false; m.renderOrder = 2;
    root.add(m); m.bind(skeleton, IDENTITY); meshes.push(m);
  }
  if (knife.info) for (const m of knife.meshes) m.castShadow = false;
  bones[vm.index.wpn].add(knife.group);

  function update(name, t) {
    const clip = vm.clips[name] || vm.clips.idle_knife;
    if (!clip) return;
    const F = clip.frames, stride = K * 7;
    let i0, i1, f;
    if (clip.loop) {
      const ph = ((t / clip.duration) % 1 + 1) % 1;
      const ff = ph * F; i0 = Math.floor(ff) % F; i1 = (i0 + 1) % F; f = ff - Math.floor(ff);
    } else {
      const ff = Math.min(1, Math.max(0, t / clip.duration)) * (F - 1);
      i0 = Math.min(Math.floor(ff), F - 1); i1 = Math.min(i0 + 1, F - 1); f = ff - i0;
    }
    const o0 = clip.off + i0 * stride, o1 = clip.off + i1 * stride, d = vm.data;
    for (let b = 0; b < K; b++) {
      const p0 = o0 + b * 7, p1 = o1 + b * 7;
      _v.set(d[p0] + (d[p1] - d[p0]) * f, d[p0 + 1] + (d[p1 + 1] - d[p0 + 1]) * f, d[p0 + 2] + (d[p1 + 2] - d[p0 + 2]) * f);
      let qx = d[p0 + 3], qy = d[p0 + 4], qz = d[p0 + 5], qw = d[p0 + 6];
      let rx = d[p1 + 3], ry = d[p1 + 4], rz = d[p1 + 5], rw = d[p1 + 6];
      if (qx * rx + qy * ry + qz * rz + qw * rw < 0) { rx = -rx; ry = -ry; rz = -rz; rw = -rw; }
      qx += (rx - qx) * f; qy += (ry - qy) * f; qz += (rz - qz) * f; qw += (rw - qw) * f;
      const l = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
      _q.set(qx * l, qy * l, qz * l, qw * l);
      bones[b].matrix.compose(_v, _q, ONE);
      bones[b].matrixWorldNeedsUpdate = true;
    }
    holder.updateMatrixWorld(true);
  }

  function dispose() {
    holder.removeFromParent(); knife.group.removeFromParent();
    for (const m of meshes) m.geometry.dispose();
  }

  return { holder, root, bones, meshes, knife, update, dispose };
}
