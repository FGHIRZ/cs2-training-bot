// Offline model 1c: best burst length and pause, by distance and aim noise. Score = P(kill within 0.6 s of the
// first shot) and P(kill within 1.2 s), AK-47 (1 head) and M4A4 (2 heads / body), still shooter, aims at the head.
import { WeaponState, computeDamage } from '../src/weapon.js';
import { WEAPONS, UNITS_PER_M } from '../src/config.js';
const D2R = Math.PI / 180;
const randn = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
export function killTime(def, d, sigma, ctrl, len, pause, crouch = false, maxT = 1.2) {
  const body = { onGround: true, crouched: crouch, speed2d: 0, vel: { y: 0 } };
  const w = new WeaponState(def); w.infinite = true; w.update(1 / 64, -1, body);
  let t = 0, hp = 100, armor = 100, left = len, next = 0;
  // aim drifts slowly (wander), not fresh each bullet: correlated noise
  let ax = randn() * sigma, ay = randn() * sigma;
  while (t <= maxT) {
    if (t >= next && w.canFire(t)) {
      const r = w.fire(t, body), pp = r.punch.p, py = r.punch.y;
      const sx = (r.dy - py) + py * (1 - ctrl) + ax, sy = (r.dp - pp) + pp * (1 - ctrl) + ay;
      const x = Math.tan(sx * D2R) * d, y = Math.tan(sy * D2R) * d;
      let g = null;
      if (x * x + y * y <= 18.5) g = 'head';
      else if ((x / 8) ** 2 + ((y + 18) / 15) ** 2 <= 1) g = 'chest';
      if (g) { const dmg = computeDamage(def, g, d, armor > 0, true); hp -= dmg; armor = Math.max(0, armor - Math.floor(dmg * 0.4)); if (hp <= 0) return t; }
      if (--left <= 0) { left = len; next = t + pause; }
    }
    const dt = 1 / 256; w.update(dt, t, body); t += dt;
    // aim wander: Ornstein-Uhlenbeck with tau 0.12 s (the bots' hand jitter)
    const k = Math.sqrt(2 * dt / 0.12); ax += -ax * dt / 0.12 + sigma * k * randn(); ay += -ay * dt / 0.12 + sigma * k * randn();
  }
  return Infinity;
}
const isMain = import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (isMain) {
  const N = 1500;
  for (const wid of ['rifle', 'rifle2']) for (const sigma of [0.15, 0.35]) {
    const def = WEAPONS[wid];
    console.log(`\n${def.name}, aim noise ${sigma}°, control 0.8 — P(kill ≤0.6 s) / P(kill ≤1.2 s); best first`);
    for (const m of [8, 15, 22, 30, 40]) {
      const res = [];
      for (const len of [1, 2, 3, 4, 6, 30]) for (const pause of len === 30 ? [0] : [0.15, 0.25, 0.37, 0.5]) {
        let a = 0, b = 0;
        for (let i = 0; i < N; i++) { const t = killTime(def, m * UNITS_PER_M, sigma, 0.8, len, pause); if (t <= 0.6) a++; if (t <= 1.2) b++; }
        res.push({ k: len === 30 ? 'spray' : `${len}×/${pause * 1000}ms`, a: a / N, b: b / N });
      }
      res.sort((x, y) => (y.a + y.b) - (x.a + x.b));
      const tap = res.find(r => r.k === '1×/370ms'), sp = res.find(r => r.k === 'spray');
      const f = r => `${r.k} ${(100 * r.a).toFixed(0)}/${(100 * r.b).toFixed(0)}`;
      console.log(`  ${String(m).padStart(2)} m  best: ${res.slice(0, 3).map(f).join(' | ')}   tap: ${f(tap)}   spray: ${f(sp)}`);
    }
  }
}
