import * as THREE from './three.js';

// CS2 weapon skins: the default AK-47, M4A4 and knife world models + textures extracted from the local CS2 install by
// tools/extract_weapons.py into src/assets/weapons/. Meshes are in the weapon-bone frame of the agents' `wpn` bone
// (x = barrel / blade forward, y = left, z = up, origin at the trigger/grip area), so they slot straight onto that bone
// and onto a first-person holder rotated by the same Source -> simulator-space matrix the agents use.
const BASE = new URL('./assets/weapons/', import.meta.url).href;
export const CONV = new THREE.Matrix4().set(0, -1, 0, 0, 0, 0, 1, 0, -1, 0, 0, 0, 0, 0, 0, 1);
export const WEAPON_IDS = ['ak47', 'm4a4', 'deagle', 'knife'];
const models = new Map();
let preloadPromise = null;

function fetchJson(url) { return fetch(url).then(r => { if (!r.ok) throw new Error(url + ': ' + r.status); return r.json(); }); }

function parseWeapon(id, meta, buf) {
  const texdir = BASE + id + '/';
  const texLoader = new THREE.TextureLoader();
  const loadTex = (rel, srgb) => {
    const t = texLoader.load(texdir + rel);
    t.flipY = false; // Source UVs have v = 0 at the top row
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.anisotropy = 4;
    return t;
  };
  const materials = {};
  for (const [key, m] of Object.entries(meta.materials)) {
    let map = null, normalMap = null, orm = null;
    if (m.maps.map) map = loadTex(m.maps.map, true);
    if (m.maps.normalMap) normalMap = loadTex(m.maps.normalMap, false);
    if (m.maps.ormMap) { orm = loadTex(m.maps.ormMap, false); orm.channel = 0; }
    materials[key] = new THREE.MeshStandardMaterial({
      map, normalMap, aoMap: orm, roughnessMap: orm, metalnessMap: orm,
      aoMapIntensity: 1.0, roughness: orm ? 1.0 : 0.6, metalness: orm ? 1.0 : 0.0, color: 0xffffff,
    });
  }
  const streams = meta.streams.map(s => ({
    count: s.count,
    position: new THREE.BufferAttribute(new Float32Array(buf, s.pos, s.count * 3), 3),
    normal: new THREE.BufferAttribute(new Float32Array(buf, s.normal, s.count * 3), 3),
    uv: new THREE.BufferAttribute(new Float32Array(buf, s.uv, s.count * 2), 2),
    // rigid skin bone per vertex (index into meta.boneNames; weapon bones: weapon, bolt, clip, slide, ...)
    joint: s.joint !== undefined ? new Uint16Array(buf, s.joint, s.count) : null,
  }));
  const geometries = meta.primitives.map(p => {
    const st = streams[p.stream];
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', st.position); g.setAttribute('normal', st.normal); g.setAttribute('uv', st.uv);
    g.setIndex(new THREE.BufferAttribute(p.indexType === 'u32' ? new Uint32Array(buf, p.indexOffset, p.indexCount) : new Uint16Array(buf, p.indexOffset, p.indexCount), 1));
    g.computeBoundingSphere();
    return { geometry: g, material: materials[p.material], joint: st.joint, count: st.count };
  });
  const [mx, my, mz] = meta.muzzle; // Source weapon-bone space
  return {
    id, name: meta.name, bounds: meta.bounds,
    muzzleSrc: new THREE.Vector3(mx, my, mz),
    muzzleLocal: new THREE.Vector3(-my, mz, -mx), // in simulator space (x right, y up, -z forward)
    boneNames: meta.boneNames || [], boneParents: meta.boneParents || [],
    geometries,
  };
}

function loadWeapon(id) {
  return Promise.all([
    fetchJson(BASE + id + '/model.json'),
    fetch(BASE + id + '/model.bin').then(r => { if (!r.ok) throw new Error(id + ': ' + r.status); return r.arrayBuffer(); }),
  ]).then(([meta, buf]) => { const w = parseWeapon(id, meta, buf); models.set(id, w); return w; });
}

// Loads the weapon models. Resolves to false when the assets are missing (the simulator then keeps the box guns).
export function preloadWeapons() {
  if (!preloadPromise) {
    preloadPromise = Promise.all(WEAPON_IDS.map(loadWeapon)).then(() => true).catch(e => {
      console.warn('Weapon skins unavailable, keeping box guns:', e); return false;
    });
  }
  return preloadPromise;
}

export function weaponLoaded(id) { return models.has(id); }
export function weaponInfo(id) { return models.get(id) || null; }

// A mesh instance of a weapon in Source weapon-bone space. Geometry and materials are shared and cached.
export function createWeaponMesh(id) {
  const w = models.get(id);
  if (!w) return null;
  const group = new THREE.Group();
  const meshes = [];
  for (const { geometry, material } of w.geometries) {
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = true; m.renderOrder = 2;
    group.add(m); meshes.push(m);
  }
  return { id, group, meshes, info: w };
}
