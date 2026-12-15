import * as THREE from './three.js';
import { AIM_PITCH } from './config.js';

// CS2 agent skins (base models extracted from the local CS2 install by tools/extract_agents.py) and the world-model
// rifle animation clips, played on the agent skeleton. Everything numeric comes from src/assets/agents/.
//
// The mesh, skeleton and clips are all kept in CS2's model space (x forward, y left, z up, model units). Each figure
// is parented under a root rotated by CONV, which maps that space to the simulator's character-local space
// (x right, y up, -z facing): exactly the transform src/poses.js uses for the hitbox capsules.
const BASE = new URL('./assets/agents/', import.meta.url).href;
const CONV = new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1);
const IDENTITY = new THREE.Matrix4();
const ONE = new THREE.Vector3(1, 1, 1);
const AGENT_IDS = ['ctm_sas', 'tm_phoenix'];
const AGENT_NAMES = { ctm_sas: 'SAS', tm_phoenix: 'Phoenix' };

let anim = null;
let preloadPromise = null;
const models = new Map();

export function agentForColor(color) {
  const c = new THREE.Color(color), hsl = { h: 0, s: 0, l: 0 };
  c.getHSL(hsl);
  return hsl.h > 0.5 && hsl.h < 0.78 ? 'ctm_sas' : 'tm_phoenix';
}

function fetchJson(url) { return fetch(url).then(r => { if (!r.ok) throw new Error(url + ': ' + r.status); return r.json(); }); }

function parseAnim(meta, buf) {
  const data = new Float32Array(buf);
  const clips = {};
  for (const [k, c] of Object.entries(meta.clips)) clips[k] = { frames: c.frames, off: c.offset >> 2, duration: c.duration, speed: c.speed, loop: c.loop !== false };
  return { tracks: meta.tracks, clips, data };
}

function parseModel(id, meta, buf) {
  const sk = meta.skeleton;
  const K = sk.names.length;
  const index = {};
  sk.names.forEach((n, i) => { index[n] = i; });
  const parents = Int32Array.from(sk.parents);
  const restPos = new Float32Array(K * 3), restRot = new Float32Array(K * 4);
  for (let i = 0; i < K; i++) {
    restPos.set(sk.pos[i], i * 3);
    restRot.set(sk.rot[i], i * 4);
  }
  // topological order (parents first) — the model skeleton is already ordered that way, but do not rely on it
  const order = [];
  const done = new Uint8Array(K);
  const visit = (i) => { if (done[i]) return; const p = parents[i]; if (p >= 0 && !done[p]) visit(p); done[i] = 1; order.push(i); };
  for (let i = 0; i < K; i++) visit(i);
  const texdir = BASE + id + '/';
  const texLoader = new THREE.TextureLoader();
  const loadTex = (rel, srgb) => {
    const t = texLoader.load(texdir + rel);
    t.flipY = false;                       // Source UVs have v = 0 at the top row
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 4;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    return t;
  };
  const materials = {};
  for (const [key, m] of Object.entries(meta.materials)) {
    let map = null, normalMap = null, orm = null;
    if (m.maps.map) map = loadTex(m.maps.map, true);
    if (m.maps.normalMap) normalMap = loadTex(m.maps.normalMap, false);
    if (m.maps.ormMap) { orm = loadTex(m.maps.ormMap, false); orm.channel = 0; }
    materials[key] = new THREE.MeshStandardMaterial({
      map, normalMap,
      aoMap: orm, roughnessMap: orm, metalnessMap: orm,
      aoMapIntensity: 1.0,
      roughness: orm ? 1.0 : (m.roughnessConstant ?? 0.7),
      metalness: orm ? 1.0 : (m.metalnessConstant ?? 0.0),
      color: 0xffffff,
    });
  }
  // vertex streams -> shared attributes; one geometry per draw call (primitive) sharing them
  const streams = meta.streams.map(s => ({
    count: s.count,
    position: new THREE.BufferAttribute(new Float32Array(buf, s.pos, s.count * 3), 3),
    normal: new THREE.BufferAttribute(new Float32Array(buf, s.normal, s.count * 3), 3),
    uv: new THREE.BufferAttribute(new Float32Array(buf, s.uv, s.count * 2), 2),
    skinIndex: new THREE.BufferAttribute(new Uint16Array(buf, s.joints, s.count * 4), 4),
    skinWeight: new THREE.BufferAttribute(new Float32Array(buf, s.weights, s.count * 4), 4),
  }));
  const primitives = meta.primitives.map(p => {
    const st = streams[p.stream];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', st.position); g.setAttribute('normal', st.normal); g.setAttribute('uv', st.uv);
    g.setAttribute('skinIndex', st.skinIndex); g.setAttribute('skinWeight', st.skinWeight);
    g.setIndex(new THREE.BufferAttribute(new Uint16Array(buf, p.indexOffset, p.indexCount), 1));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 40), 120);
    return { geometry: g, material: p.material, view: p.view || 'third', mesh: p.mesh || '' };
  });
  return { id, name: AGENT_NAMES[id] || id, K, index, parents, restPos, restRot, order, materials, primitives };
}

function loadModel(id) {
  return Promise.all([
    fetchJson(BASE + id + '/model.json'),
    fetch(BASE + id + '/model.bin').then(r => { if (!r.ok) throw new Error(id + ': ' + r.status); return r.arrayBuffer(); }),
  ]).then(([meta, buf]) => { const m = parseModel(id, meta, buf); models.set(id, m); return m; });
}

// Loads the shared animation and both agent models. Safe to call repeatedly; resolves to false when assets are missing
// (the simulator then keeps drawing the capsule bodies).
export function preloadAgents() {
  if (!preloadPromise) {
    const a = Promise.all([
      fetchJson(BASE + 'anim.json'),
      fetch(BASE + 'anim.bin').then(r => { if (!r.ok) throw new Error('anim.bin: ' + r.status); return r.arrayBuffer(); }),
    ]).then(([meta, buf]) => { anim = parseAnim(meta, buf); return anim; });
    preloadPromise = Promise.all([a, ...AGENT_IDS.map(id => loadModel(id))]).then(() => true).catch(e => {
      console.warn('Agent skins unavailable, keeping capsule bodies:', e); return false;
    });
  }
  return preloadPromise;
}

export function agentLoaded(id) { return models.has(id) && !!anim; }
export { anim as agentAnim, models as agentModels };

// ---------------------------------------------------------------- figure (one skinned agent per BotView)
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _mA = new THREE.Matrix4(), _mB = new THREE.Matrix4(), _mH = new THREE.Matrix4();

function groupMasks(model) {
  const { K, index, parents } = model;
  const desc = (rootName) => {
    const root = index[rootName]; const set = new Set();
    if (root === undefined) return set;
    const children = Array.from({ length: K }, () => []);
    for (let i = 0; i < K; i++) if (parents[i] >= 0) children[parents[i]].push(i);
    const stack = [root];
    while (stack.length) { const i = stack.pop(); if (set.has(i)) continue; set.add(i); children[i].forEach(c => stack.push(c)); }
    return set;
  };
  const spine = desc('spine_0'), head = desc('head_0'), armL = desc('arm_upper_L'), armR = desc('arm_upper_R'), wpn = desc('wpnPivot');
  const torso = new Uint8Array(K), headG = new Uint8Array(K), arm = new Uint8Array(K);
  for (const i of spine) torso[i] = 1;
  for (const i of wpn) torso[i] = 1;
  for (const i of head) headG[i] = 1;
  for (const i of armL) arm[i] = 1;
  for (const i of armR) arm[i] = 1;
  for (const i of wpn) arm[i] = 1;
  for (const n of ['scapula_L', 'scapula_R', 'scap_AIMUP', 'scap_R_AIMAT', 'scap_L_AIMAT']) if (index[n] !== undefined) arm[index[n]] = 1;
  if (index['head_0_TWIST'] !== undefined) headG[index['head_0_TWIST']] = 1;
  return { torso, headG, arm };
}

function setRotAboutRight(m, pivot, deg) {
  // rotation about the character's right axis in CS2 model space (axis = -Y) around pivot p; positive = looking up
  const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
  const px = pivot.x, py = pivot.y, pz = pivot.z;
  // R = [[c,0,-s],[0,1,0],[s,0,c]] ; m = T(p) R T(-p)
  m.set(c, 0, -s, px - c * px + s * pz,
        0, 1, 0, 0,
        s, 0, c, pz - s * px - c * pz,
        0, 0, 0, 1);
}

// view 'third': the bot's body (third-person meshes), root rotated by CONV and moved by its parent BotView mesh.
// view 'first': the first-person arms / sleeves for the viewmodel; the caller sets `root.matrix` each frame (the
// skeleton plays the same clips, and `wpnWorld` is the posed model-space transform of the wpn bone to pin the gun by).
export function createAgentFigure(modelId, view = 'third') {
  const model = models.get(modelId);
  if (!model || !anim) return null;
  const { K, index, parents, restPos, restRot, order, materials, primitives } = model;
  const prims = primitives.filter(p => (p.view || 'third') === view);
  if (!prims.length) return null;
  const T = anim.tracks.length;
  const trackBone = new Int32Array(T).fill(-1);
  for (let ti = 0; ti < T; ti++) { const bi = index[anim.tracks[ti]]; if (bi !== undefined) trackBone[ti] = bi; }
  const masks = groupMasks(model);
  const spine0 = index['spine_0'], neck0 = index['neck_0'], chest = index.spine_2 ?? index.spine_3 ?? spine0;

  // bones
  const root = new THREE.Group();
  if (view === 'first') { root.matrixAutoUpdate = false; } else root.quaternion.setFromRotationMatrix(CONV);
  const bones = [];
  const boneNames = [];
  for (let i = 0; i < K; i++) { const b = new THREE.Bone(); b.name = Object.keys(index).find(k => index[k] === i) || ('bone' + i); b.matrixAutoUpdate = false; bones.push(b); boneNames.push(b.name); }
  for (let i = 0; i < K; i++) { if (parents[i] < 0) root.add(bones[i]); else bones[parents[i]].add(bones[i]); }
  // rest (bind) local matrices, then bind inverse matrices in model space (root at the origin)
  for (let i = 0; i < K; i++) {
    _v.set(restPos[i * 3], restPos[i * 3 + 1], restPos[i * 3 + 2]);
    _q.set(restRot[i * 4], restRot[i * 4 + 1], restRot[i * 4 + 2], restRot[i * 4 + 3]);
    bones[i].matrix.compose(_v, _q, ONE);
  }
  const cr = root.quaternion.clone();
  root.quaternion.identity(); root.updateMatrixWorld(true);
  const inverses = bones.map(b => b.matrixWorld.clone().invert());
  root.quaternion.copy(cr);
  const skeleton = new THREE.Skeleton(bones, inverses);

  // materials: cloned per figure so the red hit flash is per bot (third person), shared templates for the viewmodel
  const mats = [], matByKey = {};
  if (view === 'first') {
    for (const p of prims) matByKey[p.material] = materials[p.material];
  } else {
    for (const key of new Set(prims.map(p => p.material))) { const m = materials[key].clone(); matByKey[key] = m; mats.push(m); }
  }
  const meshes = [];
  for (const p of prims) {
    const mesh = new THREE.SkinnedMesh(p.geometry, matByKey[p.material]);
    mesh.frustumCulled = false; mesh.castShadow = view !== 'first'; mesh.renderOrder = 2;
    root.add(mesh); mesh.bind(skeleton, IDENTITY);
    meshes.push(mesh);
  }

  // scratch
  const restPosArr = restPos, restRotArr = restRot;
  const locPos = new Float32Array(K * 3), locRot = new Float32Array(K * 4);
  const accPos = new Float32Array(K * 3), accRot = new Float32Array(K * 4), filled = new Uint8Array(K);
  const localM = Array.from({ length: K }, () => new THREE.Matrix4());
  const worldM = Array.from({ length: K }, () => new THREE.Matrix4());
  const wrot = Array.from({ length: K }, () => new THREE.Matrix4());
  const invM = Array.from({ length: K }, () => new THREE.Matrix4());
  const animatedBones = [...new Set(Array.from(trackBone).filter(b => b >= 0))];
  const wpnIdx = index.wpn, wpnChain = [];
  if (wpnIdx !== undefined) for (let i = wpnIdx; i >= 0; i = parents[i]) wpnChain.push(i);
  const wpnWorld = new THREE.Matrix4();

  function update(a, phase, pitch) {
    // 1. blend the active clips' local transforms (same weights and phase as the hitbox capsule Animator)
    locPos.set(restPosArr); locRot.set(restRotArr);
    for (const bi of animatedBones) { accPos[bi * 3] = 0; accPos[bi * 3 + 1] = 0; accPos[bi * 3 + 2] = 0; accRot[bi * 4] = 0; accRot[bi * 4 + 1] = 0; accRot[bi * 4 + 2] = 0; accRot[bi * 4 + 3] = 0; filled[bi] = 0; }
    const W = a.weights, data = anim.data;
    const stride = T * 7;
    for (let wi = 0; wi < W.length; wi++) {
      const ck = W[wi][0], wk = W[wi][1], t0 = W[wi][2];
      if (!(wk > 0)) continue;
      const c = anim.clips[ck];
      if (!c) continue;
      const F = c.frames, base = c.off;
      let i0, i1, f;
      if (c.loop === false) { f = Math.min(1, Math.max(0, t0 / c.duration)) * (F - 1); i0 = Math.min(Math.floor(f), F - 1); i1 = Math.min(i0 + 1, F - 1); f -= i0; }
      else { const ph = t0 === -1 ? phase : t0; f = ph * F; i0 = Math.floor(f) % F; i1 = (i0 + 1) % F; f -= Math.floor(f); }
      const o0 = base + i0 * stride, o1 = base + i1 * stride;
      for (let ti = 0; ti < T; ti++) {
        const bi = trackBone[ti]; if (bi < 0) continue;
        const p0 = o0 + ti * 7, p1 = o1 + ti * 7;
        const ax = data[p0], ay = data[p0 + 1], az = data[p0 + 2];
        accPos[bi * 3] += wk * (ax + (data[p1] - ax) * f);
        accPos[bi * 3 + 1] += wk * (ay + (data[p1 + 1] - ay) * f);
        accPos[bi * 3 + 2] += wk * (az + (data[p1 + 2] - az) * f);
        let qx = data[p0 + 3], qy = data[p0 + 4], qz = data[p0 + 5], qw = data[p0 + 6];
        let rx = data[p1 + 3], ry = data[p1 + 4], rz = data[p1 + 5], rw = data[p1 + 6];
        if (qx * rx + qy * ry + qz * rz + qw * rw < 0) { rx = -rx; ry = -ry; rz = -rz; rw = -rw; }
        qx += (rx - qx) * f; qy += (ry - qy) * f; qz += (rz - qz) * f; qw += (rw - qw) * f;
        const l = 1 / (Math.hypot(qx, qy, qz, qw) || 1); qx *= l; qy *= l; qz *= l; qw *= l;
        const ai = bi * 4;
        if (!filled[bi]) { filled[bi] = 1; accRot[ai] = wk * qx; accRot[ai + 1] = wk * qy; accRot[ai + 2] = wk * qz; accRot[ai + 3] = wk * qw; }
        else {
          const d = accRot[ai] * qx + accRot[ai + 1] * qy + accRot[ai + 2] * qz + accRot[ai + 3] * qw;
          const s = d < 0 ? -wk : wk;
          accRot[ai] += s * qx; accRot[ai + 1] += s * qy; accRot[ai + 2] += s * qz; accRot[ai + 3] += s * qw;
        }
      }
    }
    for (const bi of animatedBones) {
      if (!filled[bi]) continue; // no active clip drives this bone: keep its rest transform
      const ai = bi * 4;
      const x = accRot[ai], y = accRot[ai + 1], z = accRot[ai + 2], w = accRot[ai + 3];
      const l = 1 / (Math.hypot(x, y, z, w) || 1);
      locPos[bi * 3] = accPos[bi * 3]; locPos[bi * 3 + 1] = accPos[bi * 3 + 1]; locPos[bi * 3 + 2] = accPos[bi * 3 + 2];
      locRot[bi * 4] = x * l; locRot[bi * 4 + 1] = y * l; locRot[bi * 4 + 2] = z * l; locRot[bi * 4 + 3] = w * l;
    }

    // 2. local -> model-space world matrices
    for (let k = 0; k < K; k++) {
      const i = order[k];
      _v.set(locPos[i * 3], locPos[i * 3 + 1], locPos[i * 3 + 2]);
      _q.set(locRot[i * 4], locRot[i * 4 + 1], locRot[i * 4 + 2], locRot[i * 4 + 3]);
      localM[i].compose(_v, _q, ONE);
      const p = parents[i];
      if (p < 0) worldM[i].copy(localM[i]); else worldM[i].multiplyMatrices(worldM[p], localM[i]);
    }

    // 3. aim pitch: torso bends around the base of spine_0, head and arms get the rest (like Animator.applyPitch)
    if (pitch) {
      const torsoDeg = pitch * AIM_PITCH.torso, restDeg = pitch - torsoDeg;
      _v.setFromMatrixPosition(worldM[spine0]); setRotAboutRight(_mA, _v, torsoDeg);
      _v.setFromMatrixPosition(worldM[neck0]); setRotAboutRight(_mH, _v, restDeg);
      _v.setFromMatrixPosition(worldM[chest]); setRotAboutRight(_mB, _v, restDeg);
      for (let i = 0; i < K; i++) {
        if (masks.arm[i]) { wrot[i].multiplyMatrices(_mA, _mB).multiply(worldM[i]); }
        else if (masks.headG[i]) { wrot[i].multiplyMatrices(_mA, _mH).multiply(worldM[i]); }
        else if (masks.torso[i]) { wrot[i].multiplyMatrices(_mA, worldM[i]); }
        else { wrot[i].copy(worldM[i]); }
      }
    } else {
      for (let i = 0; i < K; i++) wrot[i].copy(worldM[i]);
    }

    // 4. model-space world -> parent-relative matrices, written straight onto the three.js bones
    for (let k = 0; k < K; k++) {
      const i = order[k], p = parents[i];
      if (p < 0) bones[i].matrix.copy(wrot[i]);
      else { invM[i].copy(wrot[p]).invert(); bones[i].matrix.multiplyMatrices(invM[i], wrot[i]); }
      bones[i].matrixWorldNeedsUpdate = true;
    }

    // 5. posed model-space transform of the weapon bone (for pinning the viewmodel's gun to the arms)
    if (wpnIdx !== undefined) {
      wpnWorld.identity();
      for (let k = wpnChain.length - 1; k >= 0; k--) wpnWorld.multiply(bones[wpnChain[k]].matrix);
    }
  }

  function dispose() {
    for (const m of mats) { m.dispose(); } // textures belong to the cached model materials, geometry too
  }

  return { modelId, view, root, skeleton, bones, meshes, mats, matByKey, update, dispose, wpnBone: bones[index.wpn], wpnWorld, wpnIndex: wpnIdx, get K() { return K; } };
}
