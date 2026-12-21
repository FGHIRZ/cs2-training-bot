import * as THREE from './three.js';
import { MOVE } from './config.js';

const AX = ['x', 'y', 'z'];

// Ray vs axis-aligned box (slab test). Returns the full interval {tmin, tmax, axis, sign, exitAxis, exitSign}
// or null. `axis/sign` describe the entry face normal, `exitAxis/exitSign` the exit face normal.
export function rayAABBInterval(o, d, min, max, maxT = Infinity) {
  let tmin = -Infinity, tmax = Infinity, axis = -1, sign = 0, exitAxis = -1, exitSign = 0;
  for (let a = 0; a < 3; a++) {
    const k = AX[a], od = o[k], dd = d[k];
    if (Math.abs(dd) < 1e-12) {
      if (od < min[k] || od > max[k]) return null;
      continue;
    }
    let t1 = (min[k] - od) / dd, t2 = (max[k] - od) / dd, s = -1;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; s = 1; }
    if (t1 > tmin) { tmin = t1; axis = a; sign = s; }
    if (t2 < tmax) { tmax = t2; exitAxis = a; exitSign = -s; }
    if (tmin > tmax) return null;
  }
  if (tmax < 0 || tmin < 0 || tmin > maxT) return null;
  return { tmin, tmax, axis, sign, exitAxis, exitSign };
}

// Ray vs axis-aligned box (slab test). Returns {t, axis, sign} of the entry face, or null.
export function rayAABB(o, d, min, max, maxT = Infinity) {
  const h = rayAABBInterval(o, d, min, max, maxT);
  return h ? { t: h.tmin, axis: h.axis, sign: h.sign } : null;
}

export class World {
  constructor() { this.boxes = []; }
  clear() { this.boxes.length = 0; }
  add(min, max, opts = {}) {
    const b = { min: { x: min[0], y: min[1], z: min[2] }, max: { x: max[0], y: max[1], z: max[2] }, ...opts };
    this.boxes.push(b);
    return b;
  }
  overlaps(minx, miny, minz, maxx, maxy, maxz) {
    for (const b of this.boxes) {
      if (minx < b.max.x && maxx > b.min.x && miny < b.max.y && maxy > b.min.y && minz < b.max.z && maxz > b.min.z) return b;
    }
    return null;
  }
  raycast(o, d, maxT = Infinity) {
    let best = null;
    for (const b of this.boxes) {
      if (b.clip) continue; // player clips stop movement only: bullets and sight go through
      const h = rayAABB(o, d, b.min, b.max, best ? best.t : maxT);
      if (h && (!best || h.t < best.t)) { best = h; best.box = b; }
    }
    return best;
  }
  // All solid intervals along the ray, sorted and with overlapping intervals merged (for bullet penetration).
  raycastIntervals(o, d, maxT = Infinity) {
    const raw = [];
    for (const b of this.boxes) {
      if (b.clip) continue;
      const h = rayAABBInterval(o, d, b.min, b.max, maxT);
      if (h && h.tmax > h.tmin) raw.push({ ...h, box: b });
    }
    raw.sort((a, b) => a.tmin - b.tmin || a.tmax - b.tmax);
    const out = [];
    for (const h of raw) {
      const last = out[out.length - 1];
      if (last && h.tmin <= last.tmax + 1e-4) {
        if (h.tmax > last.tmax) {
          last.tmax = h.tmax;
          last.exitAxis = h.exitAxis;
          last.exitSign = h.exitSign;
        }
      } else out.push({ ...h });
    }
    return out;
  }
  // true if the segment a->b is unobstructed
  los(a, b) {
    const d = new THREE.Vector3().subVectors(b, a);
    const len = d.length();
    if (len < 1e-6) return true;
    d.divideScalar(len);
    return !this.raycast(a, d, len - 0.5);
  }
  // Floor under (x, z). Starts just above the highest walkable floor (128) so it finds the floor under
  // roofs, lintels and bridges instead of landing on top of them.
  groundHeight(x, z, fromY = 140) {
    const h = this.raycast({ x, y: fromY, z }, { x: 0, y: -1, z: 0 });
    return h ? fromY - h.t : 0;
  }
}

// A moving hull (player or bot), feet-centred.
export class Body {
  constructor(world) {
    this.world = world;
    this.pos = new THREE.Vector3();
    this.prev = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.onGround = false;
    this.crouched = false;
    this.walking = false; // walk key held (speed capped at 0.52 × weapon max speed)
    this.height = MOVE.standHeight;
    this.r = MOVE.hullRadius;
    this.eyeOffset = MOVE.standEye; // smoothed in render
    this.originShift = 0; // origin moves from air-crouching, consumed by the camera smoothing
    this.tagMul = 1; // speed cap from being shot (tag), recovers to 1
    this.duck = 0; this.duckStamina = 1; this.duckWant = false; // gradual crouch with hidden stamina (duckTick)
    this.justLanded = false; // touched the ground this tick (weapon landing inaccuracy)
  }
  get eye() { return MOVE.standEye + (MOVE.crouchEye - MOVE.standEye) * this.duck; }

  // Gradual crouch, once per tick (instead of setCrouch). The crouch amount moves toward the wanted state; its speed
  // depends on the hidden crouch stamina (MOVE.duck*): every press or release costs some, it refills over time.
  // In the air the hull switches at once, as before (crouch-jumps).
  get duckSpeed() {
    const k = Math.min(1, this.duckStamina / MOVE.duckFree);
    return (MOVE.duckSlowest + (1 - MOVE.duckSlowest) * k * k * (3 - 2 * k)) / MOVE.duckTime;
  }
  duckTick(want, dt) {
    if (want !== this.duckWant) this.duckStamina = Math.max(0, this.duckStamina - MOVE.duckCost);
    this.duckWant = want;
    this.duckStamina = Math.min(1, this.duckStamina + MOVE.duckRegen * dt);
    if (!this.onGround) { this.setCrouch(want); this.duck = this.crouched ? 1 : 0; return; }
    const step = this.duckSpeed * dt;
    let d = want ? Math.min(1, this.duck + step) : Math.max(0, this.duck - step);
    if (d <= 0.5 && this.crouched) { this.setCrouch(false); if (this.crouched) d = 0.51; } // ceiling: can't stand up
    else if (d > 0.5 && !this.crouched) this.setCrouch(true);
    this.duck = d;
  }
  get speed2d() { return Math.hypot(this.vel.x, this.vel.z); }

  place(x, z, yaw) {
    this.pos.set(x, this.world.groundHeight(x, z) + 0.05, z);
    this.prev.copy(this.pos);
    this.vel.set(0, 0, 0);
    this.onGround = true;
    this.setCrouch(false);
    this.duck = 0; this.duckStamina = 1; this.duckWant = false; this.tagMul = 1;
  }

  // shot in hitbox group `group`: slowed at once, top speed capped for a moment (MOVE.tag)
  tag(group) {
    const m = MOVE.tag[group] ?? 0.5;
    this.vel.x *= m; this.vel.z *= m;
    this.tagMul = Math.min(this.tagMul, m);
  }

  hits(x, y, z, h = this.height) {
    const r = this.r;
    return this.world.overlaps(x - r, y, z - r, x + r, y + h, z + r);
  }

  // In the air, Source/CS2 shrink the hull from the feet up: the origin rises by the height difference so the
  // eye stays put (this is what makes crouch-jumps clear higher ledges). On the ground it shrinks from the top.
  setCrouch(want) {
    const dh = MOVE.standHeight - MOVE.crouchHeight;
    if (want && !this.crouched) {
      if (!this.onGround) {
        if (this.hits(this.pos.x, this.pos.y + dh, this.pos.z, MOVE.crouchHeight)) return;
        this.pos.y += dh; this.prev.y += dh; this.originShift += dh;
      }
      this.crouched = true; this.height = MOVE.crouchHeight;
    } else if (!want && this.crouched) {
      const y = this.onGround ? this.pos.y : this.pos.y - dh;
      if (!this.hits(this.pos.x, y, this.pos.z, MOVE.standHeight)) {
        this.prev.y += y - this.pos.y; this.originShift += y - this.pos.y; this.pos.y = y;
        this.crouched = false; this.height = MOVE.standHeight;
      }
    }
  }

  // move along one axis, snapping out of anything we run into. Returns true if blocked.
  moveAxis(axis, delta) {
    if (!delta) return false;
    const p = this.pos;
    p[axis] += delta;
    let blocked = false;
    for (let i = 0; i < 4; i++) {
      const b = this.hits(p.x, p.y, p.z);
      if (!b) break;
      blocked = true;
      const E = 0.01;
      if (axis === 'y') p.y = delta > 0 ? b.min.y - this.height - E : b.max.y + E;
      else p[axis] = delta > 0 ? b.min[axis] - this.r - E : b.max[axis] + this.r + E;
    }
    return blocked;
  }

  _moveXZ(dx, dz) {
    return { bx: this.moveAxis('x', dx), bz: this.moveAxis('z', dz) };
  }

  moveXZ(dx, dz) {
    const start = this.pos.clone();
    const r1 = this._moveXZ(dx, dz);
    if (!(r1.bx || r1.bz) || !this.onGround) return r1;
    const end1 = this.pos.clone();
    // try stepping up
    this.pos.copy(start);
    this.moveAxis('y', MOVE.stepHeight);
    const r2 = this._moveXZ(dx, dz);
    this.moveAxis('y', -(this.pos.y - start.y) - 0.5);
    const d1 = (end1.x - start.x) ** 2 + (end1.z - start.z) ** 2;
    const d2 = (this.pos.x - start.x) ** 2 + (this.pos.z - start.z) ** 2;
    if (d2 > d1 + 0.01 && this.pos.y >= start.y - 0.1) return r2;
    this.pos.copy(end1);
    return r1;
  }

  // Source-style movement integration for one tick.
  simulate(wishX, wishZ, wishSpeed, jump, dt) {
    const v = this.vel, wasGround = this.onGround;
    wishSpeed *= this.tagMul;
    this.tagMul = Math.min(1, this.tagMul + dt / MOVE.tagRecover);
    if (this.onGround) {
      if (jump) { // jumping works while crouched too (stays ducked), as in CS2
        v.y = MOVE.jumpImpulse;
        this.onGround = false;
        this._accel(wishX, wishZ, wishSpeed, MOVE.airAccelerate, dt, MOVE.airCap);
      } else {
        const sp = Math.hypot(v.x, v.z);
        if (sp > 0.1) {
          const control = Math.max(sp, MOVE.stopSpeed);
          const ns = Math.max(sp - control * MOVE.friction * dt, 0);
          v.x *= ns / sp; v.z *= ns / sp;
        } else { v.x = 0; v.z = 0; }
        this._accel(wishX, wishZ, wishSpeed, MOVE.accelerate, dt);
      }
    } else {
      this._accel(wishX, wishZ, wishSpeed, MOVE.airAccelerate, dt, MOVE.airCap);
    }
    v.y = Math.max(v.y - MOVE.gravity * dt, -2000);

    this.prev.copy(this.pos);
    const dx = v.x * dt, dy = v.y * dt, dz = v.z * dt;
    const n = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz)) / 8));
    let landed = false, bx = false, bz = false;
    for (let i = 0; i < n; i++) {
      const r = this.moveXZ(dx / n, dz / n);
      bx ||= r.bx; bz ||= r.bz;
      const hitY = this.moveAxis('y', dy / n);
      if (hitY) { if (dy < 0) landed = true; v.y = 0; }
    }
    if (bx) v.x = 0;
    if (bz) v.z = 0;
    this.onGround = landed;
    this.justLanded = landed && !wasGround;
  }

  // Source/CS2 ground + air acceleration. Ground acceleration uses max(250, wishSpeed) (CS:GO/CS2's
  // kAccelerationScale): otherwise any wish speed under stopSpeed*friction/accel (~75.6 u/s, e.g. crouch-walking
  // with an AK at 0.34 × 215 = 73.1) would be slower than ground friction and the body could never get moving.
  _accel(wx, wz, wishSpeed, accel, dt, cap) {
    if (!wishSpeed || (!wx && !wz)) return;
    const v = this.vel;
    const cur = v.x * wx + v.z * wz;
    const target = cap ? Math.min(wishSpeed, cap) : wishSpeed;
    const add = target - cur;
    if (add <= 0) return;
    const a = Math.min(accel * dt * (cap ? wishSpeed : Math.max(250, wishSpeed)), add);
    v.x += a * wx; v.z += a * wz;
  }
}

// angle helpers. yaw 0 looks down -Z, positive yaw turns left; pitch positive looks up. Degrees.
const D2R = Math.PI / 180;
export function dirFromAngles(yawDeg, pitchDeg, out = new THREE.Vector3()) {
  const y = yawDeg * D2R, p = pitchDeg * D2R;
  return out.set(-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p));
}
export function anglesTo(from, to) {
  const dx = to.x - from.x, dy = to.y - from.y, dz = to.z - from.z;
  return { yaw: Math.atan2(-dx, -dz) / D2R, pitch: Math.atan2(dy, Math.hypot(dx, dz)) / D2R };
}
export function angleDiff(a, b) { // shortest signed a-b in degrees
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  return d;
}
export function randn() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// Humanoid hitboxes (feet-centred, axis aligned) used for the player.
export function humanHitboxes(pos, eye) {
  const e = pos.y + eye;
  return [
    { group: 'head', min: { x: pos.x - 5.5, y: e - 6, z: pos.z - 5.5 }, max: { x: pos.x + 5.5, y: e + 7, z: pos.z + 5.5 } },
    { group: 'chest', min: { x: pos.x - 10, y: e - 22, z: pos.z - 7 }, max: { x: pos.x + 10, y: e - 6, z: pos.z + 7 } },
    { group: 'stomach', min: { x: pos.x - 9, y: e - 34, z: pos.z - 6.5 }, max: { x: pos.x + 9, y: e - 22, z: pos.z + 6.5 } },
    { group: 'legs', min: { x: pos.x - 9, y: pos.y, z: pos.z - 6 }, max: { x: pos.x + 9, y: e - 34, z: pos.z + 6 } },
  ];
}
