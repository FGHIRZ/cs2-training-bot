import * as THREE from './three.js';
import { agentModels } from './agents.js';
import { weaponInfo, createWeaponMesh, weaponLoaded } from './weapons.js';

// CS2 first-person (viewmodel) rigs for the knife and the guns (AK-47, M4A4, Desert Eagle), extracted by
// tools/extract_weapons.py from the local CS2 install into src/assets/weapons/<weapon>/vm.json + vm.bin:
//   skeleton      - CS2's viewmodel skeleton (animation/skeletons/characters/viewmodel, 56 bones: root_motion, wpn,
//                   both arms, hands, fingers) and its clips (knife: idle/draw/slash/stab; guns: idle/draw/reload)
//   weaponSkeleton- (guns) the weapon's own skeleton from the clip's secondary animation: weapon, bolt, clip /
//                   slide, hammer... so the magazine drops / slides / the bolt cycles during reload
// The clips are authored in CS2's viewmodel space: camera at the eye, x forward, y left, z up, drawn with
// viewmodel_fov 60 - so the arms, weapon and animations sit exactly where CS2 puts them. Each clip also stores the
// names/times of its SoundEvents (draw, clip out, clip in, add ammo, bolt...) which the game plays while it runs.
//
// The first-person arms mesh comes from the agent models (src/assets/agents/, view 'first'): it was bound to the
// agent's world skeleton, so here its skin indices are remapped by bone name onto the viewmodel skeleton and the
// inverse bind matrices come from the agent's bind pose. The agent's arm TWIST helper bones (not in the viewmodel
// skeleton) fold into their parent arm bone. The weapon mesh (src/assets/weapons/<id>/model.json, rigid skin joints
// per vertex) is re-skinned onto the weapon skeleton and hangs under the viewmodel's `wpn` bone.
const BASE = new URL('./assets/weapons/', import.meta.url).href;
const CONV = new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1);
const IDENTITY = new THREE.Matrix4();
const ONE = new THREE.Vector3(1, 1, 1);
const VM_IDS = ['knife', 'ak47', 'm4a4', 'deagle'];
const _v = new THREE.Vector3(), _q = new THREE.Quaternion();

const VMS = {};           // weapon id -> parsed vm data
let preloadPromise = null;
const skins = new Map();  // agentId -> { prims, invBinds } (shared 56-bone viewmodel skeleton)
const gunGeoCache = new Map(); // weapon id -> [{ geometry, material }] skinned onto its weapon skeleton

function fetchJson(url) { return fetch(url).then(r => { if (!r.ok) throw new Error(url + ': ' + r.status); return r.json(); }); }

function parseSkeleton(sk, base) {
  return {
    names: sk.names, index: Object.fromEntries(sk.names.map((n, i) => [n, i])), parents: sk.parents,
    K: sk.names.length, base, restPos: Float32Array.from(sk.pos.flat()), restRot: Float32Array.from(sk.rot.flat()),
  };
}

function parseVM(meta, buf) {
  const main = parseSkeleton(meta.skeleton, 0);
  const clips = {};
  for (const [name, c] of Object.entries(meta.clips)) {
    clips[name] = { frames: c.frames, off: c.offset >> 2, duration: c.duration, loop: !!c.loop, sounds: c.sounds || [] };
  }
  const out = { ...main, clips, data: new Float32Array(buf), weaponSkeleton: null, weaponClips: {} };
  if (meta.weaponSkeleton) {
    const ws = parseSkeleton(meta.weaponSkeleton, 0);
    out.weaponSkeleton = ws;
    for (const [name, c] of Object.entries(meta.weaponClips || {})) out.weaponClips[name] = { frames: c.frames, off: c.offset >> 2 };
  }
  return out;
}

function loadVM(wid) {
  return Promise.all([
    fetchJson(BASE + wid + '/vm.json'),
    fetch(BASE + wid + '/vm.bin').then(r => { if (!r.ok) throw new Error(wid + '/vm.bin: ' + r.status); return r.arrayBuffer(); }),
  ]).then(([meta, buf]) => (VMS[wid] = parseVM(meta, buf)));
}

export function preloadViewmodel() {
  if (!preloadPromise) {
    preloadPromise = Promise.all(VM_IDS.map(wid => loadVM(wid).catch(e => {
      console.warn('Viewmodel animation unavailable for ' + wid + ':', e); return null;
    }))).then(list => list.some(Boolean));
  }
  return preloadPromise;
}
export function viewmodelLoaded(wid) { return wid === undefined ? Object.keys(VMS).length > 0 : !!VMS[wid]; }
// clip info: { duration, loop, sounds: [[time, eventName], ...] }
export function viewmodelClip(wid, name) { return VMS[wid]?.clips[name] || null; }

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
  const ref = VMS.knife || Object.values(VMS)[0];
  const model = agentModels.get(agentId);
  if (!model || !ref) return null;
  const vm = ref;
  const { K, index, parents, restPos, restRot, order, materials, primitives } = model;
  // agent bind pose global matrices (model space, root at the origin), same as createAgentFigure's inverses
  const bind = Array.from({ length: K }, () => new THREE.Matrix4());
  for (const i of order) {
    _v.set(restPos[i * 3], restPos[i * 3 + 1], restPos[i * 3 + 2]);
    _q.set(restRot[i * 4], restRot[i * 4 + 1], restRot[i * 4 + 2], restRot[i * 4 + 3]);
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
  const invBinds = vm.names.map((name) => {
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

// Weapon mesh re-skinned for the viewmodel: each vertex rigidly follows one weapon bone (joint from the extracted
// model) mapped by bone name onto the viewmodel weapon skeleton; weights are 1 on that bone.
function skinnedGunGeometries(wid, ws) {
  if (gunGeoCache.has(wid)) return gunGeoCache.get(wid);
  const info = weaponInfo(wid);
  if (!info) return null;
  const out = [];
  for (const g of info.geometries) {
    const count = g.count, joint = g.joint;
    const idx = new Uint16Array(count * 4), wt = new Float32Array(count * 4);
    for (let i = 0; i < count; i++) {
      let b = joint ? joint[i] : 0, bi;
      for (let guard = 0; guard < 16 && b >= 0; guard++) {
        bi = ws.index[info.boneNames[b]];
        if (bi !== undefined) break;
        b = info.boneParents[b] ?? -1;
      }
      if (bi === undefined) bi = 0;
      idx[i * 4] = bi; wt[i * 4] = 1;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', g.geometry.attributes.position);
    geo.setAttribute('normal', g.geometry.attributes.normal);
    geo.setAttribute('uv', g.geometry.attributes.uv);
    geo.setAttribute('skinIndex', new THREE.BufferAttribute(idx, 4));
    geo.setAttribute('skinWeight', new THREE.BufferAttribute(wt, 4));
    geo.setIndex(g.geometry.index);
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0), 60);
    out.push({ geometry: geo, material: g.material });
  }
  gunGeoCache.set(wid, out);
  return out;
}

// pose the bones from one clip at time t (loop or one-shot clamped at the last frame)
function poseBones(bones, data, clip, K, t, loop, duration) {
  const frames = clip.frames, off = clip.off;
  let i0 = 0, i1 = 0, f = 0;
  if (frames > 1) {
    if (loop) {
      const ph = duration > 0 ? (((t / duration) % 1) + 1) % 1 : 0;
      const ff = ph * frames; i0 = Math.floor(ff) % frames; i1 = (i0 + 1) % frames; f = ff - Math.floor(ff);
    } else {
      const ff = Math.min(1, Math.max(0, duration > 0 ? t / duration : 0)) * (frames - 1);
      i0 = Math.min(Math.floor(ff), frames - 1); i1 = Math.min(i0 + 1, frames - 1); f = ff - i0;
    }
  }
  const stride = K * 7, o0 = off + i0 * stride, o1 = off + i1 * stride;
  for (let b = 0; b < K; b++) {
    const p0 = o0 + b * 7, p1 = o1 + b * 7;
    _v.set(data[p0] + (data[p1] - data[p0]) * f, data[p0 + 1] + (data[p1 + 1] - data[p0 + 1]) * f, data[p0 + 2] + (data[p1 + 2] - data[p0 + 2]) * f);
    let qx = data[p0 + 3], qy = data[p0 + 4], qz = data[p0 + 5], qw = data[p0 + 6];
    let rx = data[p1 + 3], ry = data[p1 + 4], rz = data[p1 + 5], rw = data[p1 + 6];
    if (qx * rx + qy * ry + qz * rz + qw * rw < 0) { rx = -rx; ry = -ry; rz = -rz; rw = -rw; }
    qx += (rx - qx) * f; qy += (ry - qy) * f; qz += (rz - qz) * f; qw += (rw - qw) * f;
    const l = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
    _q.set(qx * l, qy * l, qz * l, qw * l);
    bones[b].matrix.compose(_v, _q, ONE);
    bones[b].matrixWorldNeedsUpdate = true;
  }
}

// One first-person viewmodel rig for `agentId` holding weapon `wid` (knife, ak47, m4a4, deagle).
// holder lives in the viewmodel scene (camera at the origin looking -Z, viewmodel_fov 60); call update(clip, t).
export function createViewmodel(agentId, wid) {
  const v = VMS[wid];
  if (!v || !weaponLoaded(wid)) return null;
  const arms = buildArms(agentId);
  if (!arms) return null;
  const holder = new THREE.Group();
  const root = new THREE.Group(); // Source viewmodel space (x forward, y left, z up) -> simulator camera space
  root.matrixAutoUpdate = false; root.matrix.copy(CONV);
  holder.add(root);
  const bones = [];
  for (let i = 0; i < v.K; i++) { const b = new THREE.Bone(); b.name = v.names[i]; b.matrixAutoUpdate = false; bones.push(b); }
  for (let i = 0; i < v.K; i++) { if (v.parents[i] < 0) root.add(bones[i]); else bones[v.parents[i]].add(bones[i]); }
  const skeleton = new THREE.Skeleton(bones, arms.invBinds);
  const meshes = [];
  for (const p of arms.prims) {
    const m = new THREE.SkinnedMesh(p.geometry, p.material);
    m.frustumCulled = false; m.castShadow = false; m.renderOrder = 2;
    root.add(m); m.bind(skeleton, IDENTITY); meshes.push(m);
  }
  // weapon: skinned gun on its own weapon skeleton (mag / bolt / slide move in reload), or static (knife)
  let wbones = null, wmuzzle = null, wmeshes = [];
  const ws = v.weaponSkeleton;
  if (ws) {
    const geos = skinnedGunGeometries(wid, ws);
    if (!geos) return null;
    wbones = [];
    for (let i = 0; i < ws.K; i++) { const b = new THREE.Bone(); b.name = ws.names[i]; b.matrixAutoUpdate = false; wbones.push(b); }
    const wpn = bones[v.index.wpn];
    for (let i = 0; i < ws.K; i++) { if (ws.parents[i] < 0) wpn.add(wbones[i]); else wbones[ws.parents[i]].add(wbones[i]); }
    // inverse bind matrices from the weapon skeleton reference pose (model space = weapon-bone frame)
    const globals = Array.from({ length: ws.K }, () => new THREE.Matrix4());
    for (const i of boneOrder(ws.parents)) {
      _v.set(ws.restPos[i * 3], ws.restPos[i * 3 + 1], ws.restPos[i * 3 + 2]);
      _q.set(ws.restRot[i * 4], ws.restRot[i * 4 + 1], ws.restRot[i * 4 + 2], ws.restRot[i * 4 + 3]);
      const local = new THREE.Matrix4().compose(_v, _q, ONE);
      if (ws.parents[i] < 0) globals[i].copy(local); else globals[i].multiplyMatrices(globals[ws.parents[i]], local);
    }
    const wskel = new THREE.Skeleton(wbones, globals.map(m => m.clone().invert()));
    for (const g of geos) {
      const m = new THREE.SkinnedMesh(g.geometry, g.material);
      m.frustumCulled = false; m.castShadow = false; m.renderOrder = 2;
      root.add(m); m.bind(wskel, IDENTITY); wmeshes.push(m);
    }
    const mi = ws.index.muzzle;
    if (mi !== undefined) wmuzzle = wbones[mi];
    for (let i = 0; i < ws.K; i++) {
      _v.set(ws.restPos[i * 3], ws.restPos[i * 3 + 1], ws.restPos[i * 3 + 2]);
      _q.set(ws.restRot[i * 4], ws.restRot[i * 4 + 1], ws.restRot[i * 4 + 2], ws.restRot[i * 4 + 3]);
      wbones[i].matrix.compose(_v, _q, ONE);
    }
  } else {
    const k = createWeaponMesh(wid);
    if (!k) return null;
    for (const m of k.meshes) m.castShadow = false;
    bones[v.index.wpn].add(k.group);
  }

  function update(name, t) {
    const clip = v.clips[name] || v.clips.idle || Object.values(v.clips)[0];
    if (!clip) return;
    poseBones(bones, v.data, clip, v.K, t, clip.loop, clip.duration);
    if (wbones) {
      const wc = v.weaponClips[name];
      if (wc) poseBones(wbones, v.data, wc, ws.K, t, clip.loop, clip.duration);
    }
    holder.updateMatrixWorld(true);
  }

  function getMuzzle(out) {
    if (!wmuzzle) return null;
    return out.setFromMatrixPosition(wmuzzle.matrixWorld);
  }

  function dispose() { holder.removeFromParent(); }

  return { holder, root, bones, meshes, wbones, wmeshes, update, getMuzzle, dispose };
}

// kept for older callers
export function createKnifeViewmodel(agentId) { return createViewmodel(agentId, 'knife'); }
export function viewmodelClipDuration(name) {
  for (const wid of VM_IDS) if (VMS[wid]?.clips[name]) return VMS[wid].clips[name].duration;
  return 0;
}
