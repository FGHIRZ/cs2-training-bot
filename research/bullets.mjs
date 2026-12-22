// Offline model 1b: chance that bullet k of a burst hits the head (still shooter, recoil control c, aim noise s)
import { WeaponState } from '../src/weapon.js';
import { WEAPONS, UNITS_PER_M } from '../src/config.js';
const D2R = Math.PI / 180;
const randn = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
function perBullet(def, m, sigma, ctrl, crouch, n = 5, N = 20000) {
  const hits = Array(n).fill(0), d = m * UNITS_PER_M;
  for (let i = 0; i < N; i++) {
    const body = { onGround: true, crouched: crouch, speed2d: 0, vel: { y: 0 } };
    const w = new WeaponState(def); w.infinite = true; w.update(1 / 64, -1, body);
    let t = 0;
    for (let k = 0; k < n; k++) {
      while (!w.canFire(t)) { w.update(1 / 512, t, body); t += 1 / 512; }
      const r = w.fire(t, body), pp = r.punch.p, py = r.punch.y;
      const sx = (r.dy - py) + py * (1 - ctrl) + randn() * sigma, sy = (r.dp - pp) + pp * (1 - ctrl) + randn() * sigma;
      const x = Math.tan(sx * D2R) * d, y = Math.tan(sy * D2R) * d;
      if (x * x + y * y <= 4.3 * 4.3) hits[k]++;
    }
  }
  return hits.map(h => (100 * h / N).toFixed(0).padStart(3) + '%').join(' ');
}
for (const wid of ['rifle', 'rifle2']) {
  const def = WEAPONS[wid];
  for (const [sig, c, cr] of [[0, 1, false], [0, 1, true], [0.15, 0.8, false], [0.4, 0.8, false], [0.15, 0.5, false]]) {
    console.log(`${def.name}  aim noise ${sig}°  recoil control ${c}${cr ? '  crouched' : ''}: P(head) bullets 1-5`);
    for (const m of [10, 20, 30, 40]) console.log(`  ${m} m  ${perBullet(def, m, sig, c, cr)}`);
  }
}
