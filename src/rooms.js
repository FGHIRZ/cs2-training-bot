// Rooms: how each place looks (sky, light, textures, scenery outside the walls). Looks only: nothing here collides,
// stops a bullet or changes what a bot sees. Every exercise has its room (MODE_ROOM, and STEPS in fulldrill.js); the
// duel maps borrow one each (MAP_ROOM). Game.dress(id) puts one on the loaded map.
//
// Colours are picked so that targets stand out: the walls and floors stay calm and pale or dark, never orange or red
// like the bots, the walls light enough for a dark head in front of them, and the busy scenery stays above the walls, higher than the heads you aim at.
import * as THREE from 'three';

const TAU = Math.PI * 2;
// sky: colours at the top, middle and horizon. hemi: [from the sky, from the ground, strength]. sun: [colour, strength]
// floor / wall / cover / plat / block: [texture, colour, second colour]; block = the exercises' movable walls
export const ROOMS = {
  orbit: { name: 'Orbit', accent: '#7cc4ff', sky: ['#0b0a2a', '#2b1f63', '#8a4fa8'], haze: '#4a3580', ground: '#4d4580',
    hemi: ['#c8d0ff', '#6a5a9c', 2.3], sun: ['#ffe9ff', 1.7],
    floor: ['panel', '#56608f', '#6f7ab0'], wall: ['panel', '#98a3de', '#b4bdf0'], cover: ['panel', '#4f8f9c', '#77b8c2'], plat: ['panel', '#7480b8', '#94a0d6'], block: ['panel', '#a5b0e8', '#c0c9f6'], trim: '#6fe3ff', scenery: 'space' },
  canyon: { name: 'Sunset canyon', accent: '#ffb057', sky: ['#5b6fc9', '#f7a58b', '#ffe0a3'], haze: '#f8c79a', ground: '#e0a066',
    hemi: ['#ffe6cf', '#b98058', 1.9], sun: ['#ffd9a0', 1.9],
    floor: ['tile', '#e6c795', '#dcb881'], wall: ['block', '#f0cd9f', '#e6bd8a'], cover: ['plank', '#4f8c86', '#437a75'], plat: ['block', '#ecd0a2', '#dfbf8d'], block: ['block', '#69a59c', '#5b948c'], trim: '#2f8f8a', scenery: 'desert' },
  garden: { name: 'Cherry garden', accent: '#ff9ec2', sky: ['#6db7e8', '#bfe3f5', '#fdeef0'], haze: '#e4eff2', ground: '#8fc07a',
    hemi: ['#ffffff', '#a8b98d', 1.9], sun: ['#fff4e2', 1.6],
    floor: ['tatami', '#bcc491', '#9da772'], wall: ['shoji', '#f6efe0', '#6b4a3a'], cover: ['plank', '#5e7f63', '#517056'], plat: ['plank', '#d9bd92', '#ccae80'], block: ['shoji', '#f6efe0', '#6b4a3a'], trim: '#b8434f', scenery: 'garden' },
  neon: { name: 'Neon city', accent: '#ff5fc4', sky: ['#120a2e', '#3c1766', '#d6438f'], haze: '#5b2474', ground: '#241743',
    hemi: ['#d5c2ff', '#5c3f94', 2.4], sun: ['#ffd0f2', 1.5],
    floor: ['grid', '#4d3f8a', '#4fd6e8'], wall: ['panel', '#a08be6', '#bba9f5'], cover: ['panel', '#2f8396', '#48a5b8'], plat: ['grid', '#453779', '#e069c0'], block: ['panel', '#ae9bee', '#c8b9f8'], trim: '#38e6ff', scenery: 'city' },
  snow: { name: 'Snow outpost', accent: '#8fd8ff', sky: ['#4f9be0', '#a9d5f3', '#eef8ff'], haze: '#dcecf7', ground: '#eef5fb',
    hemi: ['#ffffff', '#b7c9dc', 1.8], sun: ['#fff6e8', 1.4],
    floor: ['ice', '#cfdfec', '#b4cbdd'], wall: ['block', '#b4cde0', '#a3bfd5'], cover: ['plank', '#3f6f78', '#366169'], plat: ['ice', '#cfe0ec', '#b9cfdf'], block: ['plank', '#3f7580', '#356570'], trim: '#ffffff', scenery: 'snow' },
  lagoon: { name: 'Blue lagoon', accent: '#4fe0cf', sky: ['#2f8fe0', '#7fd0f2', '#e9fbf6'], haze: '#c8eef2', ground: '#35b8c9',
    hemi: ['#ffffff', '#cdbf97', 1.9], sun: ['#fff3d6', 1.6],
    floor: ['plank', '#e7d3a9', '#dcc596'], wall: ['plaster', '#f4f1e6', '#e6e2d2'], cover: ['plank', '#3d8f97', '#347d85'], plat: ['tile', '#e9dfc4', '#d8ccab'], block: ['plaster', '#d3ecea', '#c0dfdd'], trim: '#2fa9b8', scenery: 'lagoon' },
};
const MODE_ROOM = { 'd-strafe': 'lagoon', 'd-peek': 'snow', 'd-transfer': 'neon', 'd-dodge': 'garden', 'd-duel': 'snow', 'd-evade': 'canyon', 'd-ladder': 'lagoon', 'd-check': 'garden', 'd-sens': 'garden', 'd-full': 'orbit' };
const MAP_ROOM = { yard: 'garden', quarry: 'canyon', basin: 'lagoon', mirage: 'canyon', pillars: 'garden', depot: 'snow', range: 'lagoon', aimrange: 'garden', lane: 'snow', drills: 'orbit' };
export const roomFor = (mode, mapId) => MODE_ROOM[mode] || MAP_ROOM[mapId] || 'lagoon';
export const roomGradient = (id) => `linear-gradient(180deg, ${ROOMS[id].sky.join(', ')})`;

// ---------------------------------------------------------------- textures (one repeat = 256 units)
function seeded(s) { return () => { s = (s + 0x6d2b79f5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const shade = (hex, k) => { const c = new THREE.Color(hex); k > 0 ? c.lerp(new THREE.Color('#fff'), k) : c.lerp(new THREE.Color('#000'), -k); return '#' + c.getHexString(); };
const N = 512;
const PAINT = {
  tile(g, a, b, r) { for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { g.fillStyle = shade((x + y) % 2 ? a : b, r() * 0.08); g.fillRect(x * 128, y * 128, 128, 128); } lines(g, 128, shade(b, -0.18), 3); },
  block(g, a, b, r) {
    g.fillStyle = shade(b, -0.14); g.fillRect(0, 0, N, N);
    for (let y = 0; y < 8; y++) for (let x = -1; x < 4; x++) { g.fillStyle = shade(y % 3 ? a : b, r() * 0.1 - 0.03); g.fillRect(x * 128 + (y % 2) * 64 + 2, y * 64 + 2, 124, 60); if (y % 2 && x === -1) g.fillRect(N - 62, y * 64 + 2, 62, 60); }
  },
  plank(g, a, b, r) {
    for (let x = 0; x < 8; x++) { const c = shade(x % 2 ? a : b, r() * 0.08); g.fillStyle = c; g.fillRect(x * 64, 0, 64, N); g.strokeStyle = shade(c, -0.09); g.lineWidth = 1.5;
      for (let i = 0; i < 4; i++) { const px = x * 64 + 8 + r() * 48; g.beginPath(); g.moveTo(px, 0); g.bezierCurveTo(px + 6, 170, px - 6, 340, px, N); g.stroke(); }
      g.fillStyle = shade(b, -0.32); g.fillRect(x * 64, 0, 3, N); g.fillRect(x * 64, (x * 197) % N, 64, 3); }
  },
  panel(g, a, b) {
    g.fillStyle = a; g.fillRect(0, 0, N, N);
    for (const [x, y] of [[0, 0], [256, 0], [0, 256], [256, 256]]) { const d = (x + y) % 512 ? 0 : 0.05; g.fillStyle = shade(a, d); g.fillRect(x + 5, y + 5, 246, 246); g.strokeStyle = b; g.lineWidth = 3; g.strokeRect(x + 14, y + 14, 228, 228);
      g.fillStyle = shade(a, -0.22); for (const [i, j] of [[26, 26], [230, 26], [26, 230], [230, 230]]) { g.beginPath(); g.arc(x + i, y + j, 4, 0, TAU); g.fill(); } }
    lines(g, 256, shade(a, -0.35), 5);
  },
  grid(g, a, b) { g.fillStyle = a; g.fillRect(0, 0, N, N); g.fillStyle = shade(a, 0.05); g.fillRect(0, 0, 256, 256); g.fillRect(256, 256, 256, 256); g.globalAlpha = 0.28; lines(g, 256, b, 12); g.globalAlpha = 0.85; lines(g, 256, b, 3); g.globalAlpha = 1; },
  tatami(g, a, b, r) {
    const mat = (x, y, w, h) => { g.fillStyle = shade(a, r() * 0.08); g.fillRect(x, y, w, h); g.strokeStyle = shade(a, -0.05); g.lineWidth = 1; const v = h > w; for (let i = 6; i < (v ? w : h); i += 7) { g.beginPath(); v ? (g.moveTo(x + i, y), g.lineTo(x + i, y + h)) : (g.moveTo(x, y + i), g.lineTo(x + w, y + i)); g.stroke(); }
      g.fillStyle = shade(b, -0.25); v ? (g.fillRect(x, y, 8, h), g.fillRect(x + w - 8, y, 8, h)) : (g.fillRect(x, y, w, 8), g.fillRect(x, y + h - 8, w, 8)); };
    mat(0, 0, 256, 512); mat(256, 0, 256, 256); mat(256, 256, 256, 256);
  },
  shoji(g, a, b) { g.fillStyle = a; g.fillRect(0, 0, N, N); g.fillStyle = shade(a, 0.5); g.fillRect(0, 0, 256, N); g.globalAlpha = 0.55; for (let i = 0; i < N; i += 64) { g.fillStyle = b; g.fillRect(i, 0, 4, N); g.fillRect(0, i, N, 4); } g.globalAlpha = 1; g.fillStyle = b; g.fillRect(0, 0, 14, N); g.fillRect(256, 0, 10, N); g.fillRect(0, N - 70, N, 70); },
  ice(g, a, b, r) { g.fillStyle = a; g.fillRect(0, 0, N, N); g.strokeStyle = b; for (let i = 0; i < 26; i++) { g.lineWidth = 1 + r() * 2.5; let x = 40 + r() * 430, y = 40 + r() * 430; g.beginPath(); g.moveTo(x, y); for (let k = 0; k < 3; k++) { x = Math.max(4, Math.min(508, x + (r() - 0.5) * 120)); y = Math.max(4, Math.min(508, y + (r() - 0.5) * 120)); g.lineTo(x, y); } g.stroke(); } lines(g, 256, shade(b, -0.06), 3); },
  plaster(g, a, b, r) { g.fillStyle = a; g.fillRect(0, 0, N, N); for (let i = 0; i < 900; i++) { g.fillStyle = r() < 0.5 ? b : shade(a, 0.5); g.globalAlpha = 0.35; g.fillRect(r() * N, r() * N, 2 + r() * 10, 2 + r() * 3); } g.globalAlpha = 1; lines(g, 256, shade(b, -0.07), 2); },
};
function lines(g, step, color, w) { g.fillStyle = color; for (let i = 0; i <= N; i += step) { g.fillRect(i - w / 2, 0, w, N); g.fillRect(0, i - w / 2, N, w); } }

const mats = new Map();
function material([style, a, b]) {
  const key = style + a + b;
  if (!mats.has(key)) {
    const c = document.createElement('canvas'); c.width = c.height = N;
    PAINT[style](c.getContext('2d'), a, b, seeded(7));
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.repeat.set(0.5, 0.5); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    mats.set(key, new THREE.MeshStandardMaterial({ map: t, roughness: 0.92, metalness: 0 }));
  }
  return mats.get(key);
}

// ---------------------------------------------------------------- scenery helpers
const lit = (color, extra) => new THREE.MeshStandardMaterial({ color, roughness: 1, flatShading: true, ...extra });
const glow = (color, extra) => new THREE.MeshBasicMaterial({ color, fog: false, ...extra });
// many copies of one shape: items [x, y, z, scale or [sx, sy, sz], turn]
function many(group, geo, mat, items) {
  if (!items.length) return;
  const m = new THREE.InstancedMesh(geo, mat, items.length), o = new THREE.Object3D();
  items.forEach(([x, y, z, s = 1, ry = 0], i) => { o.position.set(x, y, z); Array.isArray(s) ? o.scale.set(...s) : o.scale.setScalar(s); o.rotation.set(0, ry, 0); o.updateMatrix(); m.setMatrixAt(i, o.matrix); });
  m.frustumCulled = false; group.add(m);
}
// n places outside the map (a square of half-width ext), d0 to d1 beyond it
function around(r, ext, n, d0, d1) {
  const out = [];
  while (out.length < n) { const R = ext + d1, x = (r() * 2 - 1) * R, z = (r() * 2 - 1) * R, d = Math.max(Math.abs(x), Math.abs(z)) - ext; if (d >= d0) out.push([x, z]); }
  return out;
}
const at = (deg, d) => [Math.sin(deg * TAU / 360) * d, Math.cos(deg * TAU / 360) * d];
function hills(g, r, ext, color, n, h, cap) {
  const it = [], caps = [];
  for (let i = 0; i < n; i++) { const [x, z] = at(i / n * 360 + r() * 10, ext + 3200 + r() * 1400), s = h * (0.6 + r() * 0.7), w = s * (0.9 + r() * 0.5), ry = r() * TAU; it.push([x, s / 2 - 20, z, [w, s, w], ry]); if (cap) caps.push([x, s * 0.84 - 18, z, [w * 0.335, s * 0.33, w * 0.335], ry]); }
  many(g, new THREE.ConeGeometry(1, 1, 7), lit(color), it);
  if (cap) many(g, new THREE.ConeGeometry(1, 1, 7), lit(cap), caps);
}
function clouds(g, r, n, color = '#ffffff', opacity = 0.9) {
  const it = [];
  for (let i = 0; i < n; i++) { const [x, z] = at(r() * 360, 4200 + r() * 2200), y = 1300 + r() * 1300, s = 130 + r() * 150; for (let k = 0; k < 5; k++) it.push([x + (k - 2) * s * 0.95, y + (r() - 0.5) * s * 0.4, z + (r() - 0.5) * s, [s * 1.1, s * (0.5 + (2 - Math.abs(k - 2)) * 0.14), s]]); }
  many(g, new THREE.IcosahedronGeometry(1, 1), glow(color, { transparent: true, opacity }), it);
}

const SCENERY = {
  space(g, r, ext) {
    const n = 1400, p = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { const a = r() * TAU, y = r() * 0.97 + 0.03, q = Math.sqrt(1 - y * y); p.set([Math.cos(a) * q * 8600, y * 8600, Math.sin(a) * q * 8600], i * 3); }
    const s = new THREE.BufferGeometry(); s.setAttribute('position', new THREE.BufferAttribute(p, 3));
    g.add(new THREE.Points(s, new THREE.PointsMaterial({ color: '#fff', size: 2.4, sizeAttenuation: false, fog: false })));
    const planet = (deg, d, y, R, color, ring) => { const [x, z] = at(deg, d), m = new THREE.Mesh(new THREE.SphereGeometry(R, 48, 32), new THREE.MeshStandardMaterial({ color, roughness: 1, fog: false, emissive: color, emissiveIntensity: 0.25 })); m.position.set(x, y, z); g.add(m);
      if (ring) for (const [a, b, o] of [[1.35, 1.65, 0.75], [1.72, 2.05, 0.45]]) { const q = new THREE.Mesh(new THREE.RingGeometry(R * a, R * b, 96), glow(ring, { side: THREE.DoubleSide, transparent: true, opacity: o })); q.position.copy(m.position); q.rotation.set(-1.25, 0.3, 0); g.add(q); } };
    planet(28, 6800, 1900, 780, '#e58bb4', '#ffd9a8'); planet(-62, 7400, 2500, 330, '#7ed3d6'); planet(170, 6800, 1700, 520, '#9a8cf0', '#c9f2ff'); planet(250, 7000, 2700, 240, '#ffd08a');
    many(g, new THREE.DodecahedronGeometry(1), lit('#6c60a8'), around(r, ext, 70, 180, 2600).map(([x, z]) => [x, 0, z, [60 + r() * 170, 60 + r() * 240, 60 + r() * 170], r() * TAU]));
    many(g, new THREE.OctahedronGeometry(1), new THREE.MeshStandardMaterial({ color: '#66e4ff', emissive: '#2fb6e8', emissiveIntensity: 0.7, flatShading: true }), around(r, ext, 34, 120, 1100).map(([x, z]) => [x, 90, z, [34 + r() * 34, 150 + r() * 190, 34 + r() * 34], r() * TAU]));
  },
  desert(g, r, ext) {
    hills(g, r, ext, '#c9785a', 26, 1100); clouds(g, r, 9, '#fff0dc', 0.8);
    const base = [], mid = [], top = [];
    for (const [x, z] of around(r, ext, 26, 500, 2900)) { const w = 150 + r() * 260, h = 260 + r() * 520, ry = r() * TAU; base.push([x, h * 0.2, z, [w * 1.25, h * 0.4, w * 1.25], ry]); mid.push([x, h * 0.55, z, [w, h * 0.5, w], ry]); top.push([x, h * 0.86, z, [w * 1.06, h * 0.14, w * 1.06], ry]); }
    const cyl = () => new THREE.CylinderGeometry(0.9, 1, 1, 9); many(g, cyl(), lit('#b9603f'), base); many(g, cyl(), lit('#d97f52'), mid); many(g, cyl(), lit('#f0a56d'), top);
    const cac = around(r, ext, 46, 70, 900), body = [], arm = [], up = [];
    for (const [x, z] of cac) { const h = 170 + r() * 160, a = r() * TAU, dx = Math.cos(a), dz = Math.sin(a), k = h / 240; body.push([x, h / 2, z, [20 * k, h, 20 * k]]); for (const s of [-1, 1]) { const y = h * (s > 0 ? 0.5 : 0.62); arm.push([x + dx * s * 30 * k, y, z + dz * s * 30 * k, [44 * k, 13 * k, 13 * k], -a]); up.push([x + dx * s * 52 * k, y + 34 * k, z + dz * s * 52 * k, [13 * k, 76 * k, 13 * k]]); } }
    const green = lit('#4d9a72'); many(g, new THREE.CylinderGeometry(1, 1, 1, 8), green, [...body, ...up]); many(g, new THREE.BoxGeometry(1, 1, 1), green, arm.map(([x, y, z, s, a]) => [x, y, z, [s[0], s[1] * 1.6, s[2] * 1.6], a]));
  },
  garden(g, r, ext) {
    clouds(g, r, 10); hills(g, r, ext, '#8fb7a6', 20, 700);
    const [mx, mz] = at(12, ext + 5200); many(g, new THREE.ConeGeometry(1, 1, 24), lit('#7f9ec9'), [[mx, 1050, mz, [2700, 2200, 2700]]]); many(g, new THREE.ConeGeometry(1, 1, 24), lit('#ffffff'), [[mx, 1830, mz, [815, 665, 815]]]);
    const trunk = [], puff = [[], [], []];
    for (const [x, z] of around(r, ext, 95, 90, 1900)) { const h = 190 + r() * 170; trunk.push([x, h / 2, z, [15, h, 15]]); for (let k = 0; k < 5; k++) { const a = r() * TAU, d = k ? 65 : 0; puff[k % 3].push([x + Math.cos(a) * d, h + (k ? r() * 60 : 60), z + Math.sin(a) * d, 72 + r() * 46, r() * TAU]); } }
    many(g, new THREE.CylinderGeometry(0.7, 1, 1, 7), lit('#6d4b40'), trunk);
    ['#ffb7d0', '#ff9cc0', '#ffd3e0'].forEach((c, i) => many(g, new THREE.IcosahedronGeometry(1, 1), lit(c), puff[i]));
    // a gate and a pagoda
    const red = lit('#c8434a'), dark = lit('#3f4a5c'), box = (w, h, d, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); g.add(o); };
    for (const s of [1, -1]) { const z = s * (ext + 160); for (const x of [-190, 190]) box(38, 460, 38, red, x, 230, z); box(620, 40, 52, dark, 0, 478, z); box(560, 30, 40, red, 0, 445, z); box(440, 26, 30, red, 0, 360, z); }
    const [px, pz] = [ext + 620, ext * 0.45];
    for (let i = 0; i < 4; i++) { const w = 330 - i * 58, y = i * 190; box(w, 130, w, lit('#f4e8d4'), px, y + 65, pz); const roof = new THREE.Mesh(new THREE.ConeGeometry(w * 0.98, 80, 4), i % 2 ? red : dark); roof.position.set(px, y + 165, pz); roof.rotation.y = Math.PI / 4; g.add(roof); }
  },
  city(g, r, ext) {
    // windows: one texture, tinted per building
    const c = document.createElement('canvas'); c.width = 128; c.height = 256; const q = c.getContext('2d'); q.fillStyle = '#1c1238'; q.fillRect(0, 0, 128, 256);
    for (let y = 6; y < 256; y += 16) for (let x = 6; x < 128; x += 16) if (r() < 0.55) { q.fillStyle = ['#ffd98a', '#7fe9ff', '#ff8fd6', '#b9a2ff'][Math.floor(r() * 4)]; q.globalAlpha = 0.45 + r() * 0.55; q.fillRect(x, y, 9, 8); }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const near = around(r, ext, 90, 220, 2600).map(([x, z]) => { const h = 260 + r() * 900; return [x, h / 2, z, [130 + r() * 170, h, 130 + r() * 170]]; });
    many(g, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ map: t }), near);
    const cap = near.filter((_, i) => i % 2), cols = ['#38e6ff', '#ff5fc4', '#ffc857'];
    cols.forEach((col, k) => many(g, new THREE.BoxGeometry(1, 1, 1), glow(col), cap.filter((_, i) => i % 3 === k).map(([x, y, z, s]) => [x, s[1] + 5, z, [s[0] + 8, 10, s[2] + 8]])));
    // an equalizer behind each side wall
    const bars = []; for (const s of [-1, 1]) for (let i = 0; i < 22; i++) bars.push([s * (ext + 90), 0, -ext + 60 + i * (2 * ext - 120) / 21, [30, 460 + 380 * Math.sin(i * 1.3) * Math.sin(i * 0.4 + 1), 62]]);
    cols.slice(0, 2).forEach((col, k) => many(g, new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.75 }), bars.filter((_, i) => i % 2 === k)));
    const [x, z] = at(8, 7600), sun = new THREE.Mesh(new THREE.CircleGeometry(1150, 64), glow('#ff8f6b')); sun.position.set(x, 900, z); sun.lookAt(0, 300, 0); g.add(sun);
  },
  snow(g, r, ext) {
    hills(g, r, ext, '#7d9fc4', 24, 1500, '#ffffff'); clouds(g, r, 8);
    const trunk = [], leaf = [], snow = [];
    for (const [x, z] of around(r, ext, 150, 80, 1900)) { const s = 0.8 + r() * 0.9, ry = r() * TAU; trunk.push([x, 35 * s, z, [13 * s, 70 * s, 13 * s]]); for (let k = 0; k < 3; k++) { const w = (105 - k * 28) * s, y = (120 + k * 85) * s; leaf.push([x, y, z, [w, 135 * s, w], ry]); snow.push([x, y + 38 * s, z, [w * 0.52, 68 * s, w * 0.52], ry]); } }
    many(g, new THREE.CylinderGeometry(0.8, 1, 1, 6), lit('#6a5040'), trunk); many(g, new THREE.ConeGeometry(1, 1, 8), lit('#3f7d72'), leaf); many(g, new THREE.ConeGeometry(1, 1, 8), lit('#ffffff'), snow);
    const box = (w, h, d, m, x, y, z) => { const o = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), m); o.position.set(x, y, z); g.add(o); };
    for (const [x, z] of [[-ext * 0.5, ext + 330], [ext + 360, ext * 0.3], [-ext - 340, -ext * 0.2]]) { box(330, 190, 260, lit('#8d5f49'), x, 95, z); const roof = new THREE.Mesh(new THREE.ConeGeometry(290, 170, 4), lit('#ffffff')); roof.position.set(x, 270, z); roof.rotation.y = Math.PI / 4; g.add(roof); for (const s of [-1, 1]) for (const k of [-1, 1]) box(46, 50, 4, glow('#ffd77a'), x + s * 90, 110, z + k * 132); }
  },
  lagoon(g, r, ext) {
    clouds(g, r, 13);
    const sand = lit('#f1dca8'), isl = [], bush = [];
    many(g, new THREE.CylinderGeometry(1, 1, 1, 48), sand, [[0, -7, 0, [ext * 1.62, 8, ext * 1.62]]]); // the beach
    for (let i = 0; i < 11; i++) { const [x, z] = at(i * 33 + r() * 14, ext + 2100 + r() * 2300), w = 320 + r() * 420; isl.push([x, 0, z, [w, w * 0.16, w]]); bush.push([x, w * 0.12, z, [w * 0.66, w * (0.45 + r() * 0.5), w * 0.66]]); }
    many(g, new THREE.IcosahedronGeometry(1, 2), sand, isl); many(g, new THREE.IcosahedronGeometry(1, 1), lit('#4fae74'), bush);
    // palms: a leaning trunk in three pieces and eight leaves
    const trunk = [], palms = around(r, ext, 60, 60, 480), leaf = new THREE.BufferGeometry();
    leaf.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 70, 26, -18, 70, 26, 18, 70, 26, -18, 160, -34, 0, 70, 26, 18]), 3)); leaf.computeVertexNormals();
    const leaves = [];
    for (const [x, z] of palms) { const h = 230 + r() * 150, a = r() * TAU, l = 26; for (let k = 0; k < 3; k++) trunk.push([x + Math.cos(a) * l * k * k * 0.5, h * (k + 0.5) / 3, z + Math.sin(a) * l * k * k * 0.5, [13 - k * 2, h / 3 + 10, 13 - k * 2]]); for (let k = 0; k < 8; k++) leaves.push([x + Math.cos(a) * l * 2, h, z + Math.sin(a) * l * 2, 0.85 + r() * 0.35, k * TAU / 8 + r() * 0.3]); }
    many(g, new THREE.CylinderGeometry(0.85, 1, 1, 7), lit('#a57b52'), trunk); many(g, leaf, lit('#3fa866', { side: THREE.DoubleSide }), leaves);
    // sails
    const sail = new THREE.BufferGeometry(); sail.setAttribute('position', new THREE.BufferAttribute(new Float32Array([0, 30, 0, 0, 300, 0, 130, 30, 0, 0, 30, 0, 0, 230, 0, -80, 30, 0]), 3)); sail.computeVertexNormals();
    const boats = [20, 75, 140, 205, 262, 318].map((d) => { const [x, z] = at(d, ext + 1500 + r() * 900); return [x, 0, z, 1, r() * TAU]; });
    many(g, sail, glow('#ffffff', { side: THREE.DoubleSide }), boats); many(g, new THREE.BoxGeometry(210, 34, 60), lit('#e8615a'), boats.map(([x, , z, s, a]) => [x, 12, z, s, a]));
  },
};

function dome(sky) {
  return new THREE.Mesh(new THREE.SphereGeometry(9500, 32, 24), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: { a: { value: new THREE.Color(sky[0]) }, b: { value: new THREE.Color(sky[1]) }, c: { value: new THREE.Color(sky[2]) } },
    vertexShader: 'varying float h; void main() { h = normalize(position).y; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform vec3 a, b, c; varying float h;
      void main() { float t = max(h, 0.0); vec3 q = mix(c, b, smoothstep(0.0, 0.28, t)); q = mix(q, a, smoothstep(0.2, 0.85, t)); gl_FragColor = vec4(q, 1.0);
      #include <colorspace_fragment>
      }`,
  }));
}

// what only the exercises' arena gets: a coloured rim and posts along its walls, and an emblem on the floor
function arenaTrim(g, R) {
  const trim = R.scenery === 'space' || R.scenery === 'city' ? glow(R.trim) : lit(R.trim, { flatShading: false }), H = 160, E = 1268, rim = [], posts = [];
  for (const s of [-1, 1]) { rim.push([0, H + 5, s * (E + 32), [2 * E + 144, 12, 78]], [s * (E + 32), H + 5, 0, [78, 12, 2 * E + 144]], [0, 7, s * (E - 3), [2 * E, 14, 6]], [s * (E - 3), 7, 0, [6, 14, 2 * E]]);
    for (let i = 0; i <= 8; i++) { const q = -E + i * E / 4; posts.push([q, H / 2, s * (E - 5), [22, H, 12]], [s * (E - 5), H / 2, q, [12, H, 22]]); } }
  many(g, new THREE.BoxGeometry(1, 1, 1), trim, rim); many(g, new THREE.BoxGeometry(1, 1, 1), lit(shade(R.wall[1], -0.22), { flatShading: false }), posts);
  const ring = (a, b, o) => { const m = new THREE.Mesh(new THREE.RingGeometry(a, b, 96), new THREE.MeshBasicMaterial({ color: R.accent, transparent: true, opacity: o, depthWrite: false })); m.rotation.x = -Math.PI / 2; m.position.y = 0.4; g.add(m); };
  ring(0.1, 120, 0.22); ring(150, 162, 0.5); ring(560, 566, 0.35);
}

// Puts room `id` on the loaded map: textures, sky, light, scenery
export function dressMap(game, id) {
  const R = ROOMS[id], map = game.mapGroup, scene = game.scene, drills = game.mapId === 'drills';
  if (game.roomGroup) { scene.remove(game.roomGroup); game.roomGroup.traverse((o) => { o.geometry?.dispose(); if (o.material) { o.material.map?.dispose(); o.material.dispose(); } o.dispose?.(); }); }
  let ext = 0, low = 0; // half-width and lowest floor of the map
  for (const m of map.children) {
    const { kind, tag } = m.userData;
    if (kind === 'floor') { m.geometry.computeBoundingBox(); const b = m.geometry.boundingBox; low = Math.min(low, b.min.y + m.position.y); ext = Math.max(ext, b.max.x + Math.abs(m.position.x), b.max.z + Math.abs(m.position.z)); }
    if (drills && tag?.startsWith('laneMark')) m.visible = false; // setWalls shows them for the strafe lane
    const look = kind === 'wall' && tag ? R.block : R[kind];
    if (look) m.material = material(look);
  }
  const g = game.roomGroup = new THREE.Group();
  g.add(dome(R.sky));
  const ground = new THREE.Mesh(new THREE.CircleGeometry(9000, 48), new THREE.MeshStandardMaterial({ color: R.ground, roughness: 1 })); ground.rotation.x = -Math.PI / 2; ground.position.y = low - 8; g.add(ground);
  SCENERY[R.scenery](g, seeded(11), (ext || 1300) + 32);
  if (drills) arenaTrim(g, R);
  scene.add(g);
  scene.background.set(R.sky[2]); scene.fog.color.set(R.haze); scene.fog.near = 2600; scene.fog.far = 9500;
  game.hemi.color.set(R.hemi[0]); game.hemi.groundColor.set(R.hemi[1]); game.hemi.intensity = R.hemi[2];
  game.sun.color.set(R.sun[0]); game.sun.intensity = R.sun[1];
  document.documentElement.style.setProperty('--room', R.accent);
}
