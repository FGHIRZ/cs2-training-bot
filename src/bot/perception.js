import * as THREE from '../three.js';
import { anglesTo, angleDiff } from '../physics.js';
import { MOVE } from '../config.js';
import { motorLag } from './aim.js';

// What the bot can see: the same view as a player's screen in CS2 at 16:9 (90° wide at 4:3, so 106° wide and 74°
// tall). Half-angles, measured from where it is looking (its yaw AND pitch).
const VIEW_H = 53.13, VIEW_V = 36.87;
// debug (console): AIM_DEBUG.legacy = true aims with the old straight-line anticipation instead of the prediction
const NECK_K = 0.3; // the neck point: 30% of the way from the head's centre down to the chest's

export const AIM_DEBUG = { legacy: false };
const PREDICT_DT = 1 / 64;
const ACC_WINDOW = 0.1;      // s of seen velocity used to estimate acceleration
const ACC_TAU = 0.15;        // s: the predicted acceleration fades out (a stop finishes, a reversal half happens)
const MEMORY = 1.5;          // seconds of target history kept
const WINDOW = 1.2;          // seconds looked at when judging how unpredictable the target moves
const REVERSAL_SPEED = 40;   // lateral speed (u/s) that counts as moving one way or the other
const COMPLEXITY_TAU = 0.15; // seconds; smooths the complexity score so it doesn't flicker

// What the bot knows about its target:
//  - whether it can see it: inside its view (the same as a player's screen) + line of sight to the head or chest,
//  - a short history of where the target's head and chest were, so aim can work from *delayed* information
//    (human visual/motor latency) and extrapolate it (anticipation),
//  - a 0..1 "movement complexity" score: how hard the target is to predict right now.
// key body points recorded for each sample, bottom to top (+ shoulders)
// limb capsules (hitboxes.js CAPSULES order) whose ends count for the exposure lead: upper arms, hands, upper legs,
// ankles
const EDGE_CAPS = [15, 17, 13, 14, 7, 8, 11, 12];
export const KEY_POINTS = ['feet', 'shins', 'pelvis', 'stomach', 'chest', 'head', 'shoulderL', 'shoulderR'];
// Aim at what it can see: when the part it wants (head or chest) is behind cover, the visible body parts it falls
// back to, nearest first. PART_RADIUS: a part's half-size (units), for the fire tolerance.
const FALLBACK = {
  head: ['head', 'chest', 'shoulderL', 'shoulderR', 'stomach', 'pelvis', 'shins', 'feet'],
  chest: ['chest', 'stomach', 'shoulderL', 'shoulderR', 'head', 'pelvis', 'shins', 'feet'],
};
export const PART_RADIUS = { head: 4.3, chest: 9, stomach: 8, pelvis: 7, shoulderL: 4, shoulderR: 4, shins: 3.5, feet: 3 };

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

  // in view (on its screen) and not behind a wall
  inView(pt) {
    const bot = this.bot, a = anglesTo(bot.eyePos(), pt);
    return Math.abs(angleDiff(a.yaw, bot.yaw)) <= VIEW_H && Math.abs(a.pitch - bot.pitch) <= VIEW_V;
  }
  // Exposure lead (docs/GAME_THEORY.md law 2): a body shows before its eyes can see. Shoulders, arms, hands and legs
  // stick out ahead of the eye, so whoever is nearer the corner is seen first: it counts as seen when its head or
  // chest is visible, or the end of any limb capsule (EDGE_CAPS: arms, hands, legs, feet). research/ experiments can
  // turn it off with bot.lab.seeAny = false.
  canSee(target) {
    const bot = this.bot, eye = bot.eyePos(), w = bot.game.world;
    for (const pt of [target.headPos(), target.chestPos()])
      if (this.inView(pt) && w.los(eye, pt)) return true;
    if (bot.lab?.seeAny === false || !target.hitRig) return false;
    const caps = target.hitRig().caps;
    for (const i of EDGE_CAPS) for (const pt of [caps[i].a, caps[i].b])
      if (this.inView(pt) && w.los(eye, pt)) return true;
    return false;
  }

  // one sample per tick while the target is alive (seen: whether the bot could see it then; only seen samples
  // feed the movement prediction)
  record(now, target, seen = true) {
    const NECK = (h, c) => h.clone().lerp(c, NECK_K);
    const b = target.body, caps = target.hitRig().caps;
    const mid = (...ix) => { const v = new THREE.Vector3(); for (const i of ix) v.add(caps[i].a).add(caps[i].b); return v.multiplyScalar(0.5 / ix.length); };
    this.hist.push({
      t: now, seen, head: mid(0), chest: mid(5), neck: NECK(mid(0), mid(5)), // neck: just below the head (Full drill B aims there)
      // key body points (what a player reads from the model): KEY_POINTS order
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

  // The part to aim at: `want` (head or chest) if the bot saw it (line of sight, trackDelayMs ago), otherwise the
  // nearest visible part (FALLBACK), keeping `cur` while it stays visible so the aim doesn't flicker between parts.
  // A player aims at what shows: a head over a ledge, a shoulder past a corner, not at the wall in front of the chest.
  visiblePart(want, cur, now, P) {
    const eye = this.bot.eyePos(), w = this.bot.game.world, t = now - P.trackDelayMs / 1000;
    const vis = part => { const p = this.sample(part, t); return p && w.los(eye, p); };
    const order = FALLBACK[want] || FALLBACK.chest;
    if (vis(want)) return want;
    if (cur && cur !== want && order.includes(cur) && vis(cur)) return cur;
    for (const part of order) if (part !== want && vis(part)) return part;
    return want;
  }

  // the target's whole state (pos, vel, crouched, onGround) as the bot perceives it: trackDelayMs old
  state(now, P) { return this.stateAt(now - P.trackDelayMs / 1000); }
  stateAt(t) {
    const H = this.hist;
    if (!H.length) return null;
    for (let i = H.length - 1; i >= 0; i--) if (H[i].t <= t) return H[i];
    return H[0];
  }

  // Where the bot wants to aim at `part`: what it saw trackDelayMs ago, moved toward its movement prediction
  // (predict below) for the moment its hand will get there: now + the motor's own lag (aim.js motorLag), so it
  // makes up for both its eyes' delay and its hand trailing behind. anticipation (0..1) = how much it trusts that
  // prediction: 0 aims where it saw the target (lags behind a mover), 1 aims fully at the prediction.
  perceived(part, now, P) {
    const p = this.sample(part, now - P.trackDelayMs / 1000);
    if (!p) return null;
    const k = Math.min(1, P.anticipation ?? 0);
    if (k <= 0) return p;
    if (AIM_DEBUG.legacy) { // the old model, for comparisons: straight-line push along the velocity seen, by k × delay
      const q = this.sample(part, now - P.trackDelayMs / 1000 - 0.05);
      return q ? p.addScaledVector(p.clone().sub(q), (P.trackDelayMs / 1000 * k) / 0.05) : p;
    }
    const pr = this.predict(now, P, [motorLag(P)], part);
    return pr ? p.lerp(pr[0], k) : p;
  }

  // Movement prediction (used for aim by perceived above; drawn in Aim calibration). From the last time it SAW the target, as
  // old as its tracking delay, it plays the target's movement forward: the velocity it saw, plus the acceleration
  // it saw over the ACC_WINDOW before (fading out over ACC_TAU, so a stop it saw starting finishes, and a reversal
  // half happens), never faster than running speed, with gravity while in the air. Returns the predicted position
  // of `part` at now + each of `aheads` (seconds): aheads[0] = 0 is where it thinks it is right now.
  predict(now, P, aheads = [0, 0.1, 0.2, 0.3], part = 'head') {
    const H = this.hist, d = P.trackDelayMs / 1000;
    let i = H.length - 1;
    while (i >= 0 && (H[i].t > now - d || !H[i].seen)) i--;
    if (i < 1) return null;
    const s = H[i];
    let j = i; while (j > 0 && H[j - 1].seen && H[j - 1].t >= s.t - ACC_WINDOW) j--;
    const s0 = H[j], span = s.t - s0.t;
    const acc = span > 0.03 ? s.vel.clone().sub(s0.vel).divideScalar(span) : new THREE.Vector3();
    acc.y = 0;
    const pos = s.pos.clone(), vel = s.vel.clone(), off = s[part].clone().sub(s.pos);
    const world = this.bot.game.world, maxSp = 260;
    let air = !s.onGround, t = s.t;
    const out = [];
    for (const ah of aheads) {
      const until = now + ah;
      while (t < until - 1e-6) {
        const h = Math.min(PREDICT_DT, until - t);
        vel.x += acc.x * h; vel.z += acc.z * h;
        acc.multiplyScalar(Math.exp(-h / ACC_TAU));
        const sp = Math.hypot(vel.x, vel.z);
        if (sp > maxSp) { vel.x *= maxSp / sp; vel.z *= maxSp / sp; }
        if (air) vel.y -= MOVE.gravity * h;
        pos.addScaledVector(vel, h);
        if (air) { const gy = world.groundHeight(pos.x, pos.z, pos.y + 40); if (pos.y <= gy) { pos.y = gy; vel.y = 0; air = false; } }
        t += h;
      }
      out.push(pos.clone().add(off));
    }
    return out;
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
