import * as THREE from '../three.js';
import { MOVE } from '../config.js';
import { dirFromAngles } from '../physics.js';
import { KEY_POINTS } from '../bot/perception.js';
// The AI's decision layer: a small recurrent neural network (54 inputs -> 24 tanh -> 17 outputs) that decides every
// 1/32 s (two ticks, fine enough to time a counter-strafe) how to move, where on the enemy to aim and whether to shoot. It never touches the raw aim: reaction time, the delay
// in what it sees, the aim motor and spray control stay the bot's fixed skill (AI_AIM in config.js). The genome is
// the network's weights (ai/evolve.js evolves them).
//
// What it sees (all relative to its lane direction: forward = toward the enemy's spawn, side = to its right):
//   whether it has noticed the enemy (after its reaction time), the distance, the enemy's sideways offset, sideways
//   and forward speed, crouching, in the air (all as it perceives them, late by its tracking delay), its own speeds,
//   whether it's slow enough to be accurate, crouched, in the air, how far its crosshair is from where it wants to
//   aim, the recoil, its health, the damage it has dealt, whether the enemy just shot or it just got hit, round time,
//   a 0.6 s clock (sin, cos: lets it keep a rhythm), its position across the lane (walls), its last move and shot,
//   how long ago it noticed the enemy, whether the enemy is accurate right now (slow and on the ground), the time
//   since its own last shot, how quick its crouch is right now (crouch stamina, as a player feels it), where the
//   enemy is aiming relative to it (sideways and up/down, in degrees, and how fast that offset is changing: read
//   from the enemy's model, so late by the tracking delay and blurred by a degree or so), how fast it and the enemy
//   move compared with the accurate-speed limit (1 = right at the limit, below = accurate), where the enemy's body
//   is on its screen relative to its crosshair (feet, shins, pelvis, stomach, chest, head and both shoulders, in
//   degrees, as perceived: late by the tracking delay), and 4 memory values:
//   outputs it wrote last decision and reads back (lets it keep a plan or a rhythm going).
// What it decides:
//   sideways   left / right / let go (coast) / stop (counter-strafe)   } drawn from the network's odds, so it can
//   forward    forward / back / nothing                               } be unpredictable on purpose
//   walk, crouch, jump
//   aim point X, Y on the enemy: X sideways (-20..20 units from its centre line), Y up the body along its parts as it
//     perceives them (AIM_CHAIN: 0 feet, 0.2 shins, 0.4 pelvis, 0.55 stomach, 0.72 chest, 0.95 head, 1 top of the
//     head), so a height means the same body part whatever the pose; the aim motor then gets it there
//   shoot (fires when the crosshair is where it believes the aim point is, like the scripted bots)
export const N_MEM = 4, N_IN = 50 + N_MEM, N_HID = 24, N_OUT = 13 + N_MEM;
export const AIM_X_UNITS = 20; // aim point X range (units each side)
// aim height Y -> body point (perception key, Y at that point); above the head: + 4 units at Y = 1
export const AIM_CHAIN = [['feet', 0], ['shins', 0.2], ['pelvis', 0.4], ['stomach', 0.55], ['chest', 0.72], ['head', 0.95]];
export const N_W = N_IN * N_HID + N_HID + N_HID * N_OUT + N_OUT;
export const DECIDE = 1 / 32; // s between decisions

export function randomGenome(scale = 0.5) {
  const w = new Float32Array(N_W);
  for (let i = 0; i < N_W; i++) w[i] = (Math.random() * 2 - 1) * scale;
  return w;
}

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const randn = () => { let u = 0; while (!u) u = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random()); };
// index in [a, b) drawn with softmax(o[a..b)) odds
function pick(o, a, b) {
  let mx = -Infinity; for (let i = a; i < b; i++) mx = Math.max(mx, o[i]);
  let s = 0; for (let i = a; i < b; i++) s += Math.exp(o[i] - mx);
  let r = Math.random() * s;
  for (let i = a; i < b; i++) { r -= Math.exp(o[i] - mx); if (r <= 0) return i; }
  return b - 1;
}
export const AIM_READ_BLUR = 1.2; // degrees of noise on the enemy-aim reading (it's read from a model, not exact)
const _d = new THREE.Vector3(), _c = new THREE.Vector3();
// where a perceived enemy state is aiming relative to point c: { lat (deg, + = to the bot's right), up (deg) }
function aimOffset(s, c, sx, sz) {
  dirFromAngles(s.yaw, s.pitch, _d);
  const ex = c.x - s.eye.x, ey = c.y - s.eye.y, ez = c.z - s.eye.z;
  const t = Math.max(50, ex * _d.x + ey * _d.y + ez * _d.z);
  const ox = s.eye.x + _d.x * t - c.x, oy = s.eye.y + _d.y * t - c.y, oz = s.eye.z + _d.z * t - c.z;
  const k = 180 / Math.PI / t;
  return { lat: (ox * sx + oz * sz) * k, up: oy * k };
}
const LAT = ['left', 'right', 'coast', 'stop'], FWD = ['forward', 'back', 'none'];

export class Brain {
  constructor(genome) {
    this.w = genome;
    this.x = new Float32Array(N_IN); this.h = new Float32Array(N_HID); this.o = new Float32Array(N_OUT);
    this.mem = new Float32Array(N_MEM);
    this.reset(0);
  }

  reset(now) {
    this.next = now; this.t0 = now; this.mem?.fill(0);
    this.act = { lat: 2, fwd: 2, walk: false, crouch: false, jump: false, aimX: 0, aimY: 0.7, shoot: false };
  }

  // called every tick; returns the current decision (re-decided every DECIDE s)
  tick(bot, now) {
    if (now >= this.next) {
      this.next = now + DECIDE;
      this.observe(bot, now);
      this.forward();
      const o = this.o, a = this.act;
      // sideways and forward are rolled from the network's odds (softmax), not just the top choice: a strafe
      // direction or leg length can be a coin flip (unpredictable, like a player's), and a confident network still
      // always picks the same
      a.lat = pick(o, 0, 4); a.fwd = pick(o, 4, 7) - 4;
      a.walk = o[7] > 0; a.crouch = o[8] > 0; a.jump = o[9] > 0;
      a.aimX = Math.tanh(o[10]); a.aimY = 1 / (1 + Math.exp(-o[11])); a.shoot = o[12] > 0;
      for (let i = 0; i < N_MEM; i++) this.mem[i] = Math.tanh(o[13 + i]);
    }
    return this.act;
  }

  forward() {
    const w = this.w, x = this.x, h = this.h, o = this.o;
    let k = 0;
    for (let j = 0; j < N_HID; j++) {
      let s = 0;
      for (let i = 0; i < N_IN; i++) s += w[k++] * x[i];
      h[j] = s;
    }
    for (let j = 0; j < N_HID; j++) h[j] = Math.tanh(h[j] + w[k++]);
    for (let j = 0; j < N_OUT; j++) {
      let s = 0;
      for (let i = 0; i < N_HID; i++) s += w[k++] * h[i];
      o[j] = s;
    }
    for (let j = 0; j < N_OUT; j++) o[j] += w[k++];
  }

  observe(bot, now) {
    const x = this.x, b = bot.body, f = bot.laneDir, tgt = bot.foe(), P = bot.p, a = this.act;
    const sx = -f.z, sz = f.x; // side (right)
    const reacted = bot.seenAt !== null && now >= bot.reactAt;
    // the enemy as perceived (late by trackDelayMs); before noticing it, where it spawned
    const seen = reacted ? bot.perception.state(now, P) : null;
    const ep = seen ? seen.pos : bot.foeSpawn;
    const dx = ep.x - b.pos.x, dz = ep.z - b.pos.z;
    x[0] = 1;
    x[1] = reacted ? 1 : 0;
    x[2] = Math.hypot(dx, dz) / 1600;
    x[3] = clamp((dx * sx + dz * sz) / 400, -2, 2);
    x[4] = seen ? (seen.vel.x * sx + seen.vel.z * sz) / 250 : 0;
    x[5] = seen ? -(seen.vel.x * f.x + seen.vel.z * f.z) / 250 : 0;
    x[6] = seen?.crouched ? 1 : 0;
    x[7] = seen && !seen.onGround ? 1 : 0;
    x[8] = (b.vel.x * sx + b.vel.z * sz) / 250;
    x[9] = (b.vel.x * f.x + b.vel.z * f.z) / 250;
    x[10] = bot.weapon.isAccurate(b) ? 1 : 0;
    x[11] = b.duck; // 0 standing .. 1 crouched (crouching takes time)
    x[12] = b.onGround ? 0 : 1;
    const d = bot.aimDbg;
    x[13] = d && reacted ? clamp(Math.hypot(((d.wy - bot.yaw + 540) % 360) - 180, d.wp - bot.pitch) / 3, 0, 2) : 0;
    x[14] = bot.weapon.recoilIdx / 10;
    x[15] = bot.health / 100;
    x[16] = (bot.dealt || 0) / 100;
    x[17] = tgt.lastShotAt !== undefined ? Math.max(0, 1 - (now - tgt.lastShotAt) / 0.5) : 0;
    x[18] = Math.max(0, 1 - (now - bot.lastHurtAt) / 0.5);
    x[19] = Math.min(1, (now - this.t0) / 4);
    x[20] = Math.sin(now * 2 * Math.PI / 0.6); x[21] = Math.cos(now * 2 * Math.PI / 0.6);
    x[22] = clamp((b.pos.x * sx + b.pos.z * sz) / 450, -1.2, 1.2);
    x[23] = a.lat === 0 ? -1 : a.lat === 1 ? 1 : 0;
    x[24] = a.shoot ? 1 : 0;
    x[25] = reacted ? Math.min(1, now - bot.reactAt) : 0;
    x[26] = seen && seen.onGround && Math.hypot(seen.vel.x, seen.vel.z) < tgt.weapon.def.maxSpeed * 0.34 ? 1 : 0;
    x[27] = bot.lastShotAt !== undefined ? Math.min(1, (now - bot.lastShotAt) / 0.5) : 1;
    x[28] = b.duckSpeed * MOVE.duckTime; // 1 = crouch at full speed, lower = spammed too much
    // where the enemy aims, relative to its chest (deg): sideways, up / down, and how fast the sideways part changes
    if (seen && seen.eye) {
      const c = bot.chestPos(_c), o = aimOffset(seen, c, sx, sz);
      const prev = bot.perception.stateAt(seen.t - 0.0625), po = prev && prev.eye ? aimOffset(prev, c, sx, sz) : o;
      x[29] = clamp((o.lat + randn() * AIM_READ_BLUR) / 6, -2, 2);
      x[30] = clamp((o.up + randn() * AIM_READ_BLUR) / 6, -2, 2);
      x[31] = clamp((o.lat - po.lat) / 0.0625 / 150, -2, 2);
    } else { x[29] = 2; x[30] = 0; x[31] = 0; }
    // speed / accurate-speed limit (34% of the weapon's max speed): 1 = at the limit, under 1 = accurate (if on the
    // ground); shows how close a counter-strafe is to done. Its own, and the enemy's as perceived.
    x[32] = Math.min(3, b.speed2d / (bot.weapon.def.maxSpeed * MOVE.accurateFraction));
    x[33] = seen ? Math.min(3, Math.hypot(seen.vel.x, seen.vel.z) / (tgt.weapon.def.maxSpeed * MOVE.accurateFraction)) : 0;
    // where the enemy's body points are on its screen, relative to the crosshair (degrees / 10; + = right, up)
    if (seen) {
      const e = bot.eyePos(_c);
      for (let q = 0; q < KEY_POINTS.length; q++) {
        const k = 34 + 2 * q, p = seen[KEY_POINTS[q]];
        const dx = p.x - e.x, dy = p.y - e.y, dz = p.z - e.z;
        const yaw = Math.atan2(-dx, -dz) * 180 / Math.PI, pitch = Math.atan2(dy, Math.hypot(dx, dz)) * 180 / Math.PI;
        x[k] = clamp(-(((yaw - bot.yaw + 540) % 360) - 180) / 10, -3, 3);
        x[k + 1] = clamp((pitch - bot.pitch) / 10, -3, 3);
      }
    } else x.fill(0, 34, 50);
    for (let i = 0; i < N_MEM; i++) x[50 + i] = this.mem[i];
  }

  // readable current decision, for the spectator HUD
  describe() {
    const a = this.act, parts = [];
    if (a.lat < 2) parts.push(LAT[a.lat]); else if (a.lat === 3) parts.push('stop');
    if (a.fwd < 2) parts.push(FWD[a.fwd]);
    if (a.walk) parts.push('walk'); if (a.crouch) parts.push('crouch'); if (a.jump) parts.push('jump');
    let near = AIM_CHAIN[0]; for (const c of AIM_CHAIN) if (Math.abs(c[1] - a.aimY) < Math.abs(near[1] - a.aimY)) near = c;
    parts.push(`aims ${near[0]}${Math.abs(a.aimX) > 0.25 ? (a.aimX > 0 ? ', right side' : ', left side') : ''}`);
    if (a.shoot) parts.push('<b>shoot</b>');
    return parts.join(' · ');
  }
}
