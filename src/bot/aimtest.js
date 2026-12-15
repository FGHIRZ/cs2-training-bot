// Aim bench (debug tool, used from the console): measures the aim motor alone, without a game.
//   flicks(P, amps)  for each flick size: time until the crosshair stays within 1° / 0.25° of the target, error at
//                    100 / 200 / 400 ms, overshoot; medians over many trials
//   tracking(P)      a target strafing sideways (ADAD, 250 u/s at 1000 u): mean / 90th percentile error over time
// Delay is not included (it lives in perception); these are the motor's own numbers.
import { AimSpring } from './aim.js';
import { angleDiff } from '../physics.js';

const DT = 1 / 64;
const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const p90 = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length * 0.9)]; };

export function flicks(P, amps = [3, 10, 30, 60, 120], trials = 200) {
  const out = {};
  for (const amp of amps) {
    const t1 = [], t025 = [], e100 = [], e200 = [], e400 = [], over = [];
    for (let n = 0; n < trials; n++) {
      const aim = new AimSpring(), bot = { yaw: 0, pitch: 0 };
      const ang = Math.random() * Math.PI * 2, ty = Math.cos(ang) * amp, tp = Math.sin(ang) * amp * 0.3;
      aim.step(bot, 0, 0, DT, P, true); // settle on the start point
      let in1 = null, in025 = null, maxProj = 0;
      for (let i = 1; i <= 64; i++) {
        aim.step(bot, ty, tp, DT, P, true);
        const e = Math.hypot(angleDiff(ty, bot.yaw), tp - bot.pitch), t = i * DT;
        if (e < 1) { if (in1 === null) in1 = t; } else in1 = null;
        if (e < 0.25) { if (in025 === null) in025 = t; } else in025 = null;
        const L = Math.hypot(ty, tp), proj = (bot.yaw * ty + bot.pitch * tp) / L;
        maxProj = Math.max(maxProj, proj - L);
        if (i === 6) e100.push(e); if (i === 13) e200.push(e); if (i === 26) e400.push(e);
      }
      t1.push(in1 ?? 1); t025.push(in025 ?? 1); over.push(Math.max(0, maxProj));
    }
    out[amp] = { t1ms: Math.round(med(t1) * 1000), t025ms: Math.round(med(t025) * 1000), err100: +med(e100).toFixed(2), err200: +med(e200).toFixed(2), err400: +med(e400).toFixed(2), overshoot: +med(over).toFixed(2) };
  }
  return out;
}

export function tracking(P, secs = 20) {
  const aim = new AimSpring(), bot = { yaw: 0, pitch: 0 }, errs = [];
  let x = 0, v = 250, legT = 0, leg = 0.4;
  for (let i = 0; i < secs * 64; i++) {
    legT += DT; if (legT > leg) { legT = 0; leg = 0.25 + Math.random() * 0.4; v = -v; }
    x += v * DT;
    const ty = -Math.atan2(x, 1000) * 180 / Math.PI;
    aim.step(bot, ty, 0, DT, P, true);
    if (i > 64) errs.push(Math.hypot(angleDiff(ty, bot.yaw), bot.pitch));
  }
  return { mean: +(errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(2), p90: +p90(errs).toFixed(2) };
}
