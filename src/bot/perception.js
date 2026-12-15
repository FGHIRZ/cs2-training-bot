import * as THREE from '../three.js';
import { dirFromAngles } from '../physics.js';

const FOV_DEG = 75;          // half-angle in which the bot notices an enemy
const MEMORY = 1.5;          // seconds of target history kept
const WINDOW = 1.2;          // seconds looked at when judging how unpredictable the target moves
const REVERSAL_SPEED = 40;   // lateral speed (u/s) that counts as moving one way or the other
const COMPLEXITY_TAU = 0.15; // seconds; smooths the complexity score so it doesn't flicker

// What the bot knows about its target:
//  - whether it can see it (view cone + line of sight to the head or chest),
//  - a short history of where the target's head and chest were, so aim can work from *delayed* information
//    (human visual/motor latency) and extrapolate it (anticipation),
//  - a 0..1 "movement complexity" score: how hard the target is to predict right now.
// key body points recorded for each sample, bottom to top (+ shoulders)
export const KEY_POINTS = ['feet', 'shins', 'pelvis', 'stomach', 'chest', 'head', 'shoulderL', 'shoulderR'];

export class Perception {
  constructor(bot) {
    this.bot = bot;
    this.reset();
  }

  reset() {
    this.hist = [];
    this.complexity = 0;
    this.raw = 0;
  }

  canSee(target) {
    const bot = this.bot, eye = bot.eyePos();
    const fwd = dirFromAngles(bot.yaw, 0);
    for (const pt of [target.headPos(), target.chestPos()]) {
      const to = pt.clone().sub(eye);
      const flat = new THREE.Vector3(to.x, 0, to.z).normalize();
      if (flat.dot(fwd) < Math.cos(FOV_DEG * Math.PI / 180)) continue;
      if (bot.game.world.los(eye, pt)) return true;
    }
    return false;
  }

  // one sample per tick while the target is alive
  record(now, target) {
    const b = target.body, caps = target.hitRig().caps;
    const mid = (...ix) => { const v = new THREE.Vector3(); for (const i of ix) v.add(caps[i].a).add(caps[i].b); return v.multiplyScalar(0.5 / ix.length); };
    this.hist.push({
      t: now, head: mid(0), chest: mid(5),
      // key body points (what a player reads from the model; the AI brain sees them on its screen): KEY_POINTS order
      feet: mid(11, 12), shins: mid(9, 10), pelvis: mid(2), stomach: mid(3), shoulderL: mid(15), shoulderR: mid(17),
      pos: b.pos.clone(), vel: b.vel.clone(), onGround: b.onGround, crouched: b.crouched,
      eye: target.eyePos(), yaw: target.yaw, pitch: target.pitch, // where it looks (read from its model and gun)
    });
    while (this.hist.length && this.hist[0].t < now - MEMORY) this.hist.shift();
  }

  // position of `part` ('head' | 'chest') at time t, interpolated from the history
  sample(part, t) {
    const H = this.hist;
    if (!H.length) return null;
    if (t <= H[0].t) return H[0][part].clone();
    for (let i = H.length - 1; i > 0; i--) {
      if (H[i - 1].t <= t) {
        const a = H[i - 1], b = H[i], k = (t - a.t) / Math.max(1e-6, b.t - a.t);
        return a[part].clone().lerp(b[part], Math.min(1, k));
      }
    }
    return H[H.length - 1][part].clone();
  }

  // the target's whole state (pos, vel, crouched, onGround) as the bot perceives it: trackDelayMs old
  state(now, P) { return this.stateAt(now - P.trackDelayMs / 1000); }
  stateAt(t) {
    const H = this.hist;
    if (!H.length) return null;
    for (let i = H.length - 1; i >= 0; i--) if (H[i].t <= t) return H[i];
    return H[0];
  }

  // Where the bot believes `part` is: what it saw trackDelayMs ago, pushed forward along the velocity it saw then by
  // anticipation × delay (0 = pure lag behind a moving target, 1 = perfectly leads out its own latency).
  perceived(part, now, P) {
    const d = P.trackDelayMs / 1000, t = now - d;
    const p = this.sample(part, t);
    if (!p) return null;
    const q = this.sample(part, t - 0.05);
    if (q && P.anticipation > 0) p.addScaledVector(p.clone().sub(q), (d * P.anticipation) / 0.05);
    return p;
  }

  // Movement complexity over the last WINDOW seconds, seen from the bot (only sideways motion matters to aim):
  //   in the air now: 1, landed in the last 0.6 s: 0.6
  //   + 0.28 per direction reversal (A-D-A jiggles, shoulder peeks)
  //   + 0.2 per crouch toggle (crouch spam)
  // clamped to 1 and smoothed. Low = predictable (go for the head), high = unpredictable (go for the body).
  updateComplexity(dt, now) {
    const H = this.hist;
    if (!H.length) return this.complexity;
    const eye = this.bot.eyePos(), last = H[H.length - 1];
    const los = last.pos.clone().sub(eye); los.y = 0;
    const side = new THREE.Vector3(-los.z, 0, los.x).normalize();
    let reversals = 0, toggles = 0, sign = 0, air = last.onGround ? 0 : 1, prev = null;
    for (const s of H) {
      if (s.t < now - WINDOW) continue;
      const lat = s.vel.dot(side);
      if (Math.abs(lat) > REVERSAL_SPEED) {
        const sg = Math.sign(lat);
        if (sign && sg !== sign) reversals++;
        sign = sg;
      }
      if (prev && prev.crouched !== s.crouched) toggles++;
      if (!s.onGround && s.t > now - 0.6) air = Math.max(air, 0.6);
      prev = s;
    }
    this.raw = Math.min(1, air + 0.28 * reversals + 0.2 * toggles);
    this.complexity += (this.raw - this.complexity) * (1 - Math.exp(-dt / COMPLEXITY_TAU));
    return this.complexity;
  }
}
