// Offline model 1: how likely is each bullet to hit, and how long does a kill take, by distance, weapon and fire mode.
// Uses the game's own weapon code (src/weapon.js: CS2 inaccuracy, spread, recoil) with a still shooter.
// Run: node --experimental-default-type=module research/accuracy.mjs
import { WeaponState, computeDamage, tapReset } from '../src/weapon.js';
import { WEAPONS, UNITS_PER_M } from '../src/config.js';

const D2R = Math.PI / 180;
const randn = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
// target shapes seen face-on, in units: head = disk r 4.3 (CS2 head capsule); upper body = ellipse 8 × 15
// (spine capsules 5-6.5 wide + arms), centred 18 u under the head
const HEAD = { r: 4.3 }, BODY = { rx: 8, ry: 15, dy: -18 };

// one engagement: still shooter, aim noise sigma (deg, per axis, fresh each bullet: hand jitter + tracking),
// recoil control k (0 = none, 1 = perfect) for follow-up bullets. Returns the time of the kill (s) or Infinity.
function engage(def, distU, mode, aimAt, sigma, ctrl, maxT = 3) {
  const body = { onGround: true, crouched: false, speed2d: 0, vel: { y: 0 } };
  const w = new WeaponState(def); w.infinite = true;
  let t = 0, hp = 100, armor = 100;
  const dt = 1 / 256, gap = mode === 'tap' ? tapReset(def) : 0;
  const burst = mode === 'burst' ? 3 : mode === 'spray' ? 30 : 1;
  let left = burst, nextAt = 0;
  // aim point (units, on the target plane) relative to the head centre
  const aim = aimAt === 'head' ? { x: 0, y: 0 } : { x: 0, y: BODY.dy };
  while (t < maxT) {
    w.update(dt, t, body);
    if (t >= nextAt && w.canFire(t)) {
      const r = w.fire(t, body);
      const pp = r.punch.p, py = r.punch.y; // recoil the shooter must pull against
      // bullet direction offset = spread (r minus punch) + uncompensated recoil + aim noise
      const sx = (r.dy - py) + py * (1 - ctrl) + randn() * sigma, sy = (r.dp - pp) + pp * (1 - ctrl) + randn() * sigma;
      const x = aim.x + Math.tan(sx * D2R) * distU, y = aim.y + Math.tan(sy * D2R) * distU;
      let grp = null;
      if (x * x + y * y <= HEAD.r * HEAD.r) grp = 'head';
      else if ((x / BODY.rx) ** 2 + ((y - BODY.dy) / BODY.ry) ** 2 <= 1) grp = 'chest';
      if (grp) {
        const dmg = computeDamage(def, grp, distU, armor > 0, true);
        hp -= dmg; armor = Math.max(0, armor - Math.floor(dmg * 0.4));
        if (hp <= 0) return t;
      }
      if (--left <= 0) { left = burst; nextAt = t + (mode === 'tap' ? gap : mode === 'burst' ? 0.3 : 0); }
    }
    t += dt;
  }
  return Infinity;
}

function stats(times) {
  const ok = times.filter(Number.isFinite).sort((a, b) => a - b), n = times.length;
  const q = (p) => ok.length ? ok[Math.min(ok.length - 1, Math.floor(p * n))] ?? Infinity : Infinity;
  return { p05: ok.filter(x => x <= 0.5).length / n, p1: ok.filter(x => x <= 1).length / n, med: q(0.5) };
}

const N = 4000, fmt = (v) => Number.isFinite(v) ? (1000 * v).toFixed(0).padStart(4) : ' inf';
for (const wid of ['rifle', 'rifle2']) {
  const def = WEAPONS[wid];
  console.log(`\n=== ${def.name}  (tap reset ${(tapReset(def) * 1000).toFixed(0)} ms)`);
  console.log('first bullet, perfect aim: P(head) by distance');
  for (const m of [5, 10, 15, 20, 30, 40, 50]) {
    let h = 0; for (let i = 0; i < N; i++) h += engage(def, m * UNITS_PER_M, 'tap', 'head', 0, 1, 0.001) === 0 ? 1 : 0;
    console.log(`  ${String(m).padStart(2)} m  ${(100 * h / N).toFixed(0)}%`);
  }
  for (const sigma of [0.15, 0.4]) {
    console.log(`kill time (ms): median / P(kill within 0.5 s) — aim noise ${sigma}°, recoil control 0.8`);
    console.log('   dist |  tap→head    burst→head   spray→head |  tap→body    burst→body   spray→body');
    for (const m of [5, 10, 15, 20, 25, 30, 40]) {
      const row = [];
      for (const aimAt of ['head', 'body']) for (const mode of ['tap', 'burst', 'spray']) {
        const s = stats(Array.from({ length: N / 4 }, () => engage(def, m * UNITS_PER_M, mode, aimAt, sigma, 0.8)));
        row.push(`${fmt(s.med)} ${(100 * s.p05).toFixed(0).padStart(3)}%`);
      }
      console.log(`  ${String(m).padStart(3)} m | ${row.slice(0, 3).join('   ')} | ${row.slice(3).join('   ')}`);
    }
  }
}
