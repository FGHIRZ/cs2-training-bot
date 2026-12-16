import { angleDiff, randn } from '../physics.js';

const MAX_TURN = 2000;  // deg/s, a fast human flick
const SUBSTEPS = 4;     // integrate the spring at 256 Hz so stiff (pro) springs stay stable
const NOISE_TAU = 0.12; // s, how quickly hand jitter wanders
const JUMP_DEG = 1;     // the wanted point moving more than this in one tick starts a new movement

// The aim motor. The bot decides where it WANTS to aim (index.js: the target's head or chest as it perceives it,
// with its delay, plus the recoil it expects; or its pre-aim spot). The motor gets the crosshair there like a hand:
//
//  1. Movements. When the wanted point jumps (first sight of an enemy, a new target, a new pre-aim angle), the motor
//     starts a movement towards it, and misjudges where it ends: an endpoint error drawn with a standard deviation of
//     aimErrorPct × the distance to cover (bigger movements miss by more, as in Fitts' law). Vertical error is 60% of
//     horizontal. The bot doesn't know it's off: it corrects the error over errorTau (exponentially), the way you see
//     your crosshair is off and fix it.
//  2. Speed by distance. A spring pulls the crosshair to the point it believes in. Its stiffness depends on how far
//     away that is: aimFreq (Hz) when far, for fast and rough flicks, down to aimFreqNear when within aimNearDeg, for a
//     slower and precise settle. In between it blends (far from 4 × aimNearDeg). The braking (damping) stays the
//     one of the far spring, so the close-in phase is over-damped: it creeps onto the point instead of swinging
//     past it. aimDamping below 1 lets the fast phase overshoot.
//  3. Always some randomness. Hand jitter (a slowly wandering offset) of aimNoiseDeg, 30% of that while idle, plus a
//     part that grows with the crosshair's speed (moving fast is shaky): aimErrorPct × 1% of the speed in deg/s.
//
// Tuning, per skill level: delay = reactionMs (first sight) and trackDelayMs (perception, how old the information
// the bot aims at is); error = aimErrorPct, errorTau, aimNoiseDeg; speed = aimFreq, aimFreqNear, aimNearDeg, aimDamping.
// How far (in seconds) this motor's crosshair trails a target moving at a steady speed, once settled: the close-in
// spring (aimFreqNear) against the braking of the far one (aimDamping, aimFreq). Steady-state lag of a spring-damper
// following a ramp = damping / stiffness. Hard: about 50 ms, Easy: about 75 ms.
export function motorLag(P) {
  const wf = 2 * Math.PI * (P.aimFreq ?? 5), wn = 2 * Math.PI * (P.aimFreqNear ?? P.aimFreq ?? 5);
  return Math.max(0, Math.min(0.15, 2 * (P.aimDamping ?? 0.7) * wf / (wn * wn)));
}

export class AimSpring {
  constructor() { this.reset(); }
  reset() { this.vy = 0; this.vp = 0; this.ny = 0; this.np = 0; this.oy = 0; this.op = 0; this.ly = null; this.lp = 0; }

  // a new movement of `amp` degrees: draw where it will really end (relative to the wanted point)
  // (believed target = wanted point + (oy, op): the bot fires when the crosshair reaches it)
  plan(amp, P) {
    const s = (P.aimErrorPct ?? 0.1) * amp;
    this.oy = randn() * s; this.op = randn() * s * 0.6;
  }

  // moves bot.yaw / bot.pitch toward where the bot wants to aim (ty, tp), degrees. (ry, rp): the recoil it pulls
  // against, added on top (a spray's pull is a steady drag, not a new movement)
  step(bot, ty, tp, dt, P, engaged, ry = 0, rp = 0) {
    if (this.ly === null || Math.hypot(angleDiff(ty, this.ly), tp - this.lp) > JUMP_DEG)
      this.plan(Math.hypot(angleDiff(ty, bot.yaw), tp - bot.pitch), P);
    this.ly = ty; this.lp = tp;
    ty += ry; tp += rp;
    const k = Math.exp(-dt / (P.errorTau ?? 0.2));
    this.oy *= k; this.op *= k;
    const sig = (P.aimNoiseDeg ?? 0.3) * (engaged ? 1 : 0.3) + (P.aimErrorPct ?? 0.1) * 0.01 * this.speed;
    const kn = Math.sqrt(2 * dt / NOISE_TAU);
    this.ny += -this.ny * dt / NOISE_TAU + sig * kn * randn();
    this.np += -this.np * dt / NOISE_TAU + sig * 0.7 * kn * randn();
    const far = P.aimFreq ?? 5, near = P.aimFreqNear ?? far, nd = P.aimNearDeg ?? 4, z = P.aimDamping ?? 0.7;
    // braking stays at the far setting: close in, the softer spring is then over-damped (slow, precise, no swing)
    const h = dt / SUBSTEPS, c = 2 * z * 2 * Math.PI * far;
    for (let i = 0; i < SUBSTEPS; i++) {
      const ey = angleDiff(ty + this.oy + this.ny, bot.yaw), ep = tp + this.op + this.np - bot.pitch;
      const e = Math.hypot(ey, ep);
      let u = Math.min(1, Math.max(0, (e - nd) / (3 * nd))); u = u * u * (3 - 2 * u);
      const w = 2 * Math.PI * (near + (far - near) * u);
      this.vy += (w * w * ey - c * this.vy) * h;
      this.vp += (w * w * ep - c * this.vp) * h;
      const sp = Math.hypot(this.vy, this.vp);
      if (sp > MAX_TURN) { this.vy *= MAX_TURN / sp; this.vp *= MAX_TURN / sp; }
      bot.yaw += this.vy * h;
      bot.pitch = Math.max(-89, Math.min(89, bot.pitch + this.vp * h));
    }
  }

  // angular speed of the crosshair, deg/s
  get speed() { return Math.hypot(this.vy, this.vp); }
}
