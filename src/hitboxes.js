import * as THREE from './three.js';
import { POSES } from './poses.js';
import { AIM_PITCH } from './config.js';

// CS2 player hitboxes: the 19 capsules of the "cstrike" hitbox set on agents/models/ctm_sas/ctm_sas.vmdl
// (name, damage group, radius). Their positions come from CS2's rifle animation clips, baked in poses.js.
export const CAPSULES = [
  ['head_0', 'head', 4.3], ['neck_0', 'neck', 3.5],
  ['pelvis', 'stomach', 6.0], ['spine_0', 'stomach', 6.0],
  ['spine_1', 'chest', 6.5], ['spine_2', 'chest', 6.2], ['spine_3', 'chest', 5.0],
  ['leg_upper_l', 'legs', 5.0], ['leg_upper_r', 'legs', 5.0], ['leg_lower_l', 'legs', 4.0], ['leg_lower_r', 'legs', 4.0],
  ['ankle_l', 'legs', 2.6], ['ankle_r', 'legs', 2.6],
  ['hand_l', 'arm', 2.3], ['hand_r', 'arm', 2.3],
  ['arm_upper_l', 'arm', 3.3], ['arm_lower_l', 'arm', 3.0], ['arm_upper_r', 'arm', 3.3], ['arm_lower_r', 'arm', 3.0],
];
const N = CAPSULES.length;

// Speeds (units/s) at which the blend reaches full walk / full run / full crouch-walk.
// CS2 drives this from its anim graph; these follow the game's movement speeds (walk ×0.52, crouch ×0.34 of 215).
export const GAIT = { walk: 112, run: 215, crouch: 73 };

const _ba = new THREE.Vector3(), _oa = new THREE.Vector3(), _oc = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

// Ray vs capsule (segment a-b, radius r). d must be normalised. Returns the entry distance or -1.
export function rayCapsule(o, d, a, b, r) {
  const ba = _ba.subVectors(b, a), oa = _oa.subVectors(o, a);
  const baba = ba.dot(ba), bard = ba.dot(d), baoa = ba.dot(oa), rdoa = d.dot(oa), oaoa = oa.dot(oa);
  const A = baba - bard * bard;
  if (A > 1e-9) {
    const B = baba * rdoa - baoa * bard, C = baba * oaoa - baoa * baoa - r * r * baba;
    const h = B * B - A * C;
    if (h < 0) return -1;
    const t = (-B - Math.sqrt(h)) / A, y = baoa + t * bard;
    if (y > 0 && y < baba) return t >= 0 ? t : -1;
  }
  let best = -1; // end spheres
  for (const c of [a, b]) {
    const oc = _oc.subVectors(o, c), B = d.dot(oc), h = B * B - (oc.dot(oc) - r * r);
    if (h >= 0) { const t = -B - Math.sqrt(h); if (t >= 0 && (best < 0 || t < best)) best = t; }
  }
  return best;
}

// Blends the baked clips like a simple locomotion graph:
//  ground: idle -> walk -> run (or idle_crouch -> crouch-walk), four-way by movement direction relative to facing,
//          with one shared cycle phase advanced by distance travelled;
//  air:    jump takeoff (one-shot, only after a jump) -> in-air loop, crouched in-air when ducking, same direction split;
//  then the aim-pitch approximation (AIM_PITCH) on the upper body.
const TORSO = [4, 5, 6], HEAD = [0, 1], ARMS = [13, 14, 15, 16, 17, 18];
const JUMP_BLEND = 0.1; // seconds of cross-fade from takeoff into the in-air loop
export class Animator {
  constructor() {
    this.phase = Math.random();
    this.airTime = 0; this.airPhase = 0; this.jumped = false; this.wasGround = true;
    this.local = new Float32Array(N * 6); // blended capsule endpoints, character-local
    this.weights = [];
  }
  // vel: world velocity {x, y, z}; yawDeg: facing (0 = -Z, positive = left); pitchDeg: positive = looking up;
  // crouch: 0 standing .. 1 crouched (true / false work too); on the ground the two pose sets blend by it
  step(dt, vel, yawDeg, crouch, onGround = true, pitchDeg = 0) {
    const c = Math.max(0, Math.min(1, +crouch)), crouched = c >= 0.5;
    const y = yawDeg * Math.PI / 180, sn = Math.sin(y), cs = Math.cos(y);
    const fwd = -vel.x * sn - vel.z * cs, right = vel.x * cs - vel.z * sn;
    const speed = Math.hypot(fwd, right);
    let n = Math.max(0, fwd), s = Math.max(0, -fwd), e = Math.max(0, right), w = Math.max(0, -right);
    const tot = n + s + e + w || 1; n /= tot; s /= tot; e /= tot; w /= tot;
    const W = this.weights; W.length = 0;
    // [clip, weight, time]: time = normalised phase for loops, seconds for one-shots
    const dirs = (gait, k, t, still) => {
      if (k <= 0) return;
      const m = still ? Math.min(1, speed / GAIT.walk) : 1;
      if (still) W.push([gait + '_stand', k * (1 - m), t]);
      for (const [d, dw] of [['n', n], ['s', s], ['e', e], ['w', w]]) if (dw > 0) W.push([gait + '_' + d, k * m * dw, t]);
    };

    if (!onGround) {
      if (this.wasGround) { this.airTime = 0; this.airPhase = 0; this.jumped = vel.y > 100; }
      this.airTime += dt;
      const loopDur = POSES[crouched ? 'inair_crouch_stand' : 'inair_stand'].duration;
      this.airPhase = (this.airPhase + dt / loopDur) % 1;
      if (crouched) dirs('inair_crouch', 1, this.airPhase, true);
      else {
        const jd = POSES.jump_stand.duration;
        const j = this.jumped ? Math.min(1, Math.max(0, (jd - this.airTime) / JUMP_BLEND)) : 0;
        dirs('jump', j, this.airTime, true);
        dirs('inair', 1 - j, this.airPhase, true);
      }
    } else {
      if (c > 0) {
        const m = Math.min(1, speed / GAIT.crouch);
        W.push(['idle_crouch', c * (1 - m), 0]); dirs('crouch', c * m, -1);
      }
      if (c < 1) {
        const m = Math.min(1, speed / GAIT.walk), k = Math.min(1, Math.max(0, (speed - GAIT.walk) / (GAIT.run - GAIT.walk)));
        W.push(['idle', (1 - c) * (1 - m), 0]); dirs('walk', (1 - c) * m * (1 - k), -1); dirs('run', (1 - c) * m * k, -1);
      }
    }
    this.wasGround = onGround;

    // ground cycle: advance the shared phase so the feet keep pace with the ground
    let cycle = 0, mw = 0;
    for (const [c, k, t] of W) { const P = POSES[c]; if (t === -1 && P.speed) { cycle += k * P.speed * P.duration; mw += k; } }
    if (mw > 0 && speed > 1) this.phase = (this.phase + dt * speed / (cycle / mw)) % 1;

    const L = this.local; L.fill(0);
    for (const [c, k, t0] of W) {
      if (k <= 0) continue;
      const P = POSES[c], F = P.frames;
      let A, B, t;
      if (P.loop === false) { // one-shot, clamp at the end
        const f = Math.min(1, t0 / P.duration) * (F.length - 1), i0 = Math.min(Math.floor(f), F.length - 1);
        A = F[i0]; B = F[Math.min(i0 + 1, F.length - 1)]; t = f - i0;
      } else {
        const f = (t0 === -1 ? this.phase : t0) * F.length, i0 = Math.floor(f) % F.length;
        A = F[i0]; B = F[(i0 + 1) % F.length]; t = f - Math.floor(f);
      }
      for (let j = 0; j < N; j++) for (let q = 0; q < 6; q++) L[j * 6 + q] += k * (A[j][q] + (B[j][q] - A[j][q]) * t);
    }
    if (pitchDeg) this.applyPitch(pitchDeg);
    return this;
  }
  // rotate capsules about the character's right axis around a pivot (looking up = positive)
  _tilt(idx, py, pz, deg) {
    const r = deg * Math.PI / 180, c = Math.cos(r), s = Math.sin(r), L = this.local;
    for (const j of idx) for (const o of [j * 6, j * 6 + 3]) {
      const yy = L[o + 1] - py, zz = L[o + 2] - pz;
      L[o + 1] = py + yy * c - zz * s; L[o + 2] = pz + yy * s + zz * c;
    }
  }
  applyPitch(pitch) {
    const L = this.local, mid = (j, q) => (L[j * 6 + q] + L[j * 6 + 3 + q]) / 2;
    const torso = pitch * AIM_PITCH.torso, rest = pitch - torso;
    // spine bends from the top of spine_0 (the stomach capsule above the pelvis)
    const sy = Math.max(L[3 * 6 + 1], L[3 * 6 + 4]), sz = mid(3, 2);
    this._tilt([...TORSO, ...HEAD, ...ARMS], sy, sz, torso);
    // head turns about the neck, arms (and gun) about the upper chest, for the rest of the pitch
    this._tilt(HEAD, mid(1, 1), mid(1, 2), rest);
    this._tilt(ARMS, mid(6, 1), mid(6, 2), rest);
  }
}

// World-space capsules for one character, for hit detection.
export class HitboxRig {
  constructor() {
    this.anim = new Animator();
    this.caps = CAPSULES.map(([name, group, r]) => ({ name, group, r, a: new THREE.Vector3(), b: new THREE.Vector3() }));
  }
  update(pos, yawDeg) {
    const yr = yawDeg * Math.PI / 180, c = Math.cos(yr), s = Math.sin(yr), L = this.anim.local;
    this.caps.forEach((cap, j) => {
      const o = j * 6;
      cap.a.set(pos.x + L[o] * c + L[o + 2] * s, pos.y + L[o + 1], pos.z - L[o] * s + L[o + 2] * c);
      cap.b.set(pos.x + L[o + 3] * c + L[o + 5] * s, pos.y + L[o + 4], pos.z - L[o + 3] * s + L[o + 5] * c);
    });
    return this;
  }
  trace(o, d, maxT) {
    let best = null;
    for (const cap of this.caps) {
      const t = rayCapsule(o, d, cap.a, cap.b, cap.r);
      if (t >= 0 && t < maxT && (!best || t < best.t)) best = { t, group: cap.group, name: cap.name };
    }
    return best;
  }
}

// Visible body made of the hitbox capsules (local space; parent it to a group carrying position and yaw).
export function buildCapsuleBody(materialFor) {
  const g = new THREE.Group(), idle = POSES.idle.frames[0];
  CAPSULES.forEach(([name, group, r], j) => {
    const c = idle[j], len = Math.hypot(c[3] - c[0], c[4] - c[1], c[5] - c[2]); // bone-rigid: same length in every pose
    const m = new THREE.Mesh(new THREE.CapsuleGeometry(r, len, 4, 12), materialFor(group));
    m.castShadow = true;
    m.userData = { group, name };
    g.add(m);
  });
  return g;
}
const _a = new THREE.Vector3(), _b = new THREE.Vector3();
// pose the capsule meshes from an Animator's current local endpoints
export function poseCapsuleBody(g, anim) {
  const L = anim.local;
  g.children.forEach((m, j) => {
    const o = j * 6;
    _a.set(L[o], L[o + 1], L[o + 2]); _b.set(L[o + 3], L[o + 4], L[o + 5]);
    m.position.addVectors(_a, _b).multiplyScalar(0.5);
    const len = _a.distanceTo(_b);
    if (len > 1e-4) m.quaternion.setFromUnitVectors(_up, _b.sub(_a).divideScalar(len));
  });
}
