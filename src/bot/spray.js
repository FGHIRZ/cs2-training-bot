import { randn } from '../physics.js';

const ROUGH_STEP = 8;   // bullets between the key points of the "rough" pattern a weak player remembers
const NOISE_TAU = 0.15; // s, how quickly in-spray hand noise wanders

// The recoil pattern as this bot has learned it, used to pull against recoil while spraying.
// Not "follow 0..1": a bot carries its own *version* of the pattern and pulls along that.
//
//  sprayShape (0..1)   how well it knows the shape. 0 = only the rough gist (key points every 8 bullets joined by
//                      straight lines: up, then left, then right...), 1 = every wiggle. In between it's a blend.
//  sprayScaleErr       over/under-pull. Each bot has a habit (e.g. always pulls 20% too much vertically, horizontal
//                      error 1.5× bigger), plus a smaller random variation for each spray.
//  sprayNoiseDeg       hand noise while pulling. Part of it is a fixed habit per bullet (the same mistakes every
//                      spray, an "overfit" version of the pattern), part is fresh wandering noise each spray.
//                      Both grow over the spray (control gets worse the longer you hold).
//  sprayLag (bullets)  how far behind the actual recoil the pull is (reacting to the kick instead of anticipating).
//
// The pull goes through the aim spring like any other aim target, so a slow spring also smooths and delays it.
export class SprayModel {
  constructor(maxLen = 32) {
    // this bot's personality: unit random draws, scaled by the skill params when the model is built
    this.u = { sp: randn(), sy: randn(), hp: ouSeq(maxLen), hy: ouSeq(maxLen) };
    this.model = [[0, 0]];
    this.k = 1; this.np = 0; this.ny = 0;
  }

  build(pattern, P) {
    const n = pattern.length, s = Math.max(0, Math.min(1, P.sprayShape));
    const sp = 1 + this.u.sp * P.sprayScaleErr, sy = 1 + this.u.sy * P.sprayScaleErr * 1.5;
    this.model = pattern.map((exact, i) => {
      const rough = roughAt(pattern, i);
      const grow = i / Math.max(1, n - 1);
      return [
        (rough[0] + (exact[0] - rough[0]) * s) * sp + this.u.hp[i] * P.sprayNoiseDeg * 0.5 * grow,
        (rough[1] + (exact[1] - rough[1]) * s) * sy + this.u.hy[i] * P.sprayNoiseDeg * 0.5 * grow,
      ];
    });
  }

  // call when the first bullet of a spray goes out
  newSpray(P) {
    this.k = 1 + randn() * P.sprayScaleErr * 0.5;
    this.np = 0; this.ny = 0;
  }

  // Estimated recoil offset {p: up, y: right} in degrees at the weapon's current recoil index. Call once per tick.
  estimate(idx, P, dt) {
    const M = this.model, x = Math.max(0, Math.min(M.length - 1, idx - P.sprayLag));
    const i = Math.floor(x), j = Math.min(i + 1, M.length - 1), t = x - i;
    const sig = P.sprayNoiseDeg * Math.min(1, idx / 10), k = Math.sqrt(2 * dt / NOISE_TAU);
    this.np += -this.np * dt / NOISE_TAU + sig * k * randn();
    this.ny += -this.ny * dt / NOISE_TAU + sig * k * randn();
    const on = idx > 0.01 ? 1 : 0; // nothing to pull before the first shot
    return {
      p: ((M[i][0] + (M[j][0] - M[i][0]) * t) * this.k + this.np) * on,
      y: ((M[i][1] + (M[j][1] - M[i][1]) * t) * this.k + this.ny) * on,
    };
  }
}

// the pattern reduced to key points every ROUGH_STEP bullets (and the last one), joined by straight lines
function roughAt(pattern, i) {
  const last = pattern.length - 1;
  const a = Math.min(Math.floor(i / ROUGH_STEP) * ROUGH_STEP, last), b = Math.min(a + ROUGH_STEP, last);
  if (a === b) return pattern[a];
  const t = (i - a) / (b - a);
  return [pattern[a][0] + (pattern[b][0] - pattern[a][0]) * t, pattern[a][1] + (pattern[b][1] - pattern[a][1]) * t];
}

// smooth random sequence (unit variance), one value per bullet
function ouSeq(n) {
  const out = []; let v = randn();
  for (let i = 0; i < n; i++) { v = 0.7 * v + Math.sqrt(1 - 0.49) * randn(); out.push(v); }
  return out;
}
