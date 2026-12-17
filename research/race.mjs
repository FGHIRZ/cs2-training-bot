// Offline model 2: the kill race with randomness, and the geometry of a peek seen from the holder.
import { killTime } from './burst.mjs';
import { WEAPONS, UNITS_PER_M } from '../src/config.js';
const randn = () => { let u = 0, v = 0; while (!u) u = Math.random(); while (!v) v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
const AK = WEAPONS.rifle;

// T = react + acquire + deliver; react ~ N(250, 40); acquire fixed per side; deliver from the AK model at d
function T(d, sigma, acquire, len = 2, pause = 0.25) { return 0.25 + 0.04 * randn() + acquire + killTime(AK, d, sigma, 0.8, len, pause, false, 2); }
function pWin(lead, d, sigA, sigB, n = 6000) { let w = 0, dec = 0; for (let i = 0; i < n; i++) { const a = T(d, sigA, 0), b = T(d, sigB, lead); if (a === b) continue; dec++; if (a < b) w++; } return w / dec; }

console.log('1) Win chance by head start (ms), 20 m, both aim noise 0.2°:');
console.log('  ' + [0, 25, 50, 100, 150, 200, 300].map(l => `${l}ms→${(100 * pWin(l / 1000, 20 * UNITS_PER_M, 0.2, 0.2)).toFixed(0)}%`).join('  '));
console.log('   same at 35 m (more randomness in deliver):');
console.log('  ' + [0, 25, 50, 100, 150, 200, 300].map(l => `${l}ms→${(100 * pWin(l / 1000, 35 * UNITS_PER_M, 0.2, 0.2)).toFixed(0)}%`).join('  '));

console.log('\n2) The underdog and variance: B is 120 ms behind at 20 m. B shoots a steady 2-burst, or gambles:');
for (const [lab, lenB, pauseB, sigB] of [['steady 2-burst', 2, 0.25, 0.2], ['spray (more bullets, less each)', 30, 0, 0.2], ['single fast shots', 1, 0.15, 0.2]]) {
  let w = 0, n = 6000; for (let i = 0; i < n; i++) { const a = T(20 * UNITS_PER_M, 0.2, 0), b = 0.25 + 0.04 * randn() - 0.12 + 0.12 + killTime(AK, 20 * UNITS_PER_M, sigB, 0.8, lenB, pauseB, false, 2) + 0.12; if (b < a) w++; }
  console.log(`  ${lab.padEnd(32)} B wins ${(100 * w / n).toFixed(1)}%`);
}

console.log('\n3) A peeker on the holder\'s screen: angular speed and how far it travels during the holder\'s 250 ms reaction');
for (const [lab, v] of [['walk (shift)', 215 * 0.52], ['run', 215]]) {
  console.log(`  ${lab}: ` + [5, 10, 20, 30].map(m => { const D = m * UNITS_PER_M; return `${m}m ${(v / D * 180 / Math.PI).toFixed(0)}°/s, ${(Math.atan(v * 0.25 / D) * 180 / Math.PI).toFixed(1)}° in 250ms`; }).join(' | '));
}
console.log('  wide swing of 300 u past the edge: ' + [5, 10, 20, 30].map(m => `${m}m ${(Math.atan(300 / (m * UNITS_PER_M)) * 180 / Math.PI).toFixed(0)}°`).join('  '));
console.log('  head angular radius: ' + [5, 10, 20, 30].map(m => `${m}m ${(Math.atan(4.3 / (m * UNITS_PER_M)) * 180 / Math.PI).toFixed(2)}°`).join('  '));

console.log('\n4) Exposure lead (ms) = w/v · (1 − r/R) for w = 12 u (shoulder / barrel ahead of the eye). Positive: holder sees first');
for (const [lab, v] of [['walk', 112], ['run', 215]]) for (const R of [150, 500, 1100])
  console.log(`  ${lab} R=${R}: ` + [30, 100, 300, 600].map(r => `r=${r} ${(1000 * 12 / v * (1 - r / R)).toFixed(0)}`).join('  '));
