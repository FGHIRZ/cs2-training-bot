// Checks the recoil engine (src/recoil.js) against CS2: the spray each weapon seed produces vs the per-bullet offsets
// measured in pro demos. Downloads the current measurements and weapon data, so it needs a connection.
//   measured  SamGu-NRX/cs2-stats, app/src/stats/recoil.ts: degrees, pitch down and yaw LEFT positive (Source angles)
//   seeds     SteamTracking/GameTracking-CS2, scripts/weapons.vdata
// Run: node --experimental-default-type=module research/recoil_check.mjs
import { WEAPONS } from '../src/config.js';
import { WeaponState } from '../src/weapon.js';
import { sprayPattern } from '../src/recoil.js';

const text = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error(`${r.status} ${url}`); return r.text(); };
const [measuredSrc, vdata] = await Promise.all([
  text('https://raw.githubusercontent.com/SamGu-NRX/cs2-stats/HEAD/app/src/stats/recoil.ts'),
  text('https://raw.githubusercontent.com/SteamTracking/GameTracking-CS2/HEAD/game/csgo/pak01_dir/scripts/weapons.vdata'),
]);
const measured = {};
for (const m of measuredSrc.matchAll(/^  (\w+): \{\s*cycle: ([\d.]+), mag: (\d+),\s*kick: (\[\[.*?\]\]),/gms))
  measured[m[1]] = JSON.parse(m[4]).map(([p, y]) => [-p, -y]); // → [up, right]

function vdataDef(id) {
  const a = vdata.search(new RegExp(`^\\tweapon_${id}\\s*=`, 'm'));
  if (a < 0) return null;
  const rest = vdata.slice(a + 1), b = rest.search(/^\tweapon_\w+\s*=/m), block = b < 0 ? rest : rest.slice(0, b);
  const mode = id === 'm4a1_silencer' ? 1 : 0; // measured silenced: the second value of each [primary, secondary] pair
  const num = (k) => { const m = block.match(new RegExp(`\\b${k}\\s*=\\s*\\[?\\s*([-\\d.]+)(?:\\s*,\\s*([-\\d.]+))?`)); return m ? +((mode && m[2]) || m[1]) : NaN; };
  return {
    automatic: /m_bIsFullAuto\s*=\s*true/.test(block), fireInterval: num('m_flCycleTime'), mag: measured[id]?.length ?? 1,
    recoil: { angleVar: num('m_flRecoilAngleVariance'), magnitude: num('m_flRecoilMagnitude'), magnitudeVar: num('m_flRecoilMagnitudeVariance'), seed: num('m_nRecoilSeed') },
  };
}
const gaps = (a, b) => a.map((v, i) => Math.hypot(v[0] - b[i][0], v[1] - b[i][1]));
const show = (g) => `mean ${(g.reduce((s, x) => s + x, 0) / g.length).toFixed(3)}°  worst ${Math.max(...g).toFixed(3)}°`;

console.log('seed → spray vs demos (every measured weapon whose data parses)');
for (const id of Object.keys(measured)) {
  const def = vdataDef(id);
  if (!def || !Number.isFinite(def.recoil.seed + def.recoil.magnitude + def.recoil.magnitudeVar + def.recoil.angleVar + def.fireInterval)) { console.log(`  ${id.padEnd(14)} skipped (inherits its data)`); continue; }
  console.log(`  ${id.padEnd(14)} seed ${String(def.recoil.seed).padStart(5)}  ±${def.recoil.magnitudeVar}  ${String(def.mag).padStart(2)} bullets  ${show(gaps(measured[id], sprayPattern(def)))}`);
}

console.log('in game: WeaponState fired on 64 Hz ticks, trigger held');
for (const [key, id] of [['rifle', 'ak47'], ['rifle2', 'm4a1'], ['pistol', 'deagle']]) {
  const def = WEAPONS[key], v = vdataDef(id), w = new WeaponState(def), body = { onGround: true, crouched: false, speed2d: 0, vel: { x: 0, y: 0, z: 0 } }, out = [];
  for (let k = 64; out.length < def.mag; k++) { w.update(1 / 64, k / 64, body); if (w.canFire(k / 64)) { const { punch } = w.fire(k / 64, body); out.push([punch.p, punch.y]); } }
  const same = ['angleVar', 'magnitude', 'magnitudeVar', 'seed'].every(k => Math.abs(def.recoil[k] - v.recoil[k]) < 1e-3);
  console.log(`  ${def.name.padEnd(14)} vs its pattern: ${show(gaps(out, def.pattern))}${measured[id] ? `   vs demos: ${show(gaps(out, measured[id]))}` : '   (no demo data)'}   config matches current CS2 data: ${same ? 'yes' : 'NO'}`);
}
