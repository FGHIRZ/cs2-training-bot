// Walks a Body along a nav-grid path. Produces the per-tick inputs for Body.simulate:
//   { wx, wz, speed, jump, crouch, done }
// The path is a smoothed list of node ids (NavGrid.smooth): straight segments between corners, plus the node pairs
// around every drop and jump (smooth never skips those).
//   - a waypoint counts as reached within REACH units horizontally (closer for the last one) and within a step in height
//   - steering stays on the planned segment (the line smooth() checked): aim at the body's projection on the segment
//     plus a short lookahead, so cutting a waypoint early never drags the hull across a corner
//   - a waypoint more than a step above the feet is a jump: jump once close to the ledge, crouch in the air (the
//     crouch-jump lifts the feet ~18 units higher), stand up after landing
//   - no progress for STUCK_T seconds -> re-plan from the nearest node (the caller gets `replanned`)
import { MOVE } from '../config.js';

const REACH = 18, REACH_LAST = 8, JUMP_DIST = 34, STUCK_T = 0.8, LOOKAHEAD = 20;

export class NavFollower {
  constructor(nav) { this.nav = nav; this.clear(); }

  clear() { this.nodes = null; this.points = null; this.i = 0; this.goal = -1; this.done = true; this.jumps = 0; this.replans = 0; }

  // plan from the body's position to goal node (extraCost: optional per-node cost for A*). Returns false if no path.
  plan(body, goal, extraCost = null) {
    const nav = this.nav, a = nav.nearest(body.pos);
    const raw = nav.findPath(a, goal, extraCost);
    if (!raw) { this.clear(); return false; }
    this.goal = goal; this.extraCost = extraCost;
    this.nodes = nav.smooth(raw);
    this.points = this.nodes.map(n => nav.pos(n));
    this.i = this.nodes.length > 1 ? 1 : 0;
    this.done = false;
    this.bestD = Infinity; this.lastProgress = null; this.airCrouch = false;
    return true;
  }

  // follow a given raw node path (e.g. spawn -> chosen entry -> goal); re-plans go straight to its last node
  planNodes(body, raw) {
    if (!raw || !raw.length) { this.clear(); return false; }
    const nav = this.nav, a = nav.nearest(body.pos);
    if (a >= 0 && raw[0] !== a) { const lead = nav.findPath(a, raw[0]); if (lead) raw = lead.concat(raw.slice(1)); }
    this.goal = raw[raw.length - 1]; this.extraCost = null;
    this.nodes = nav.smooth(raw);
    this.points = this.nodes.map(n => nav.pos(n));
    this.i = this.nodes.length > 1 ? 1 : 0;
    this.done = false;
    this.bestD = Infinity; this.lastProgress = null; this.airCrouch = false;
    return true;
  }

  // a point `ahead` units further along the path from the body (for look-ahead checks)
  lookAhead(body, ahead) {
    if (this.done || !this.points) return null;
    let x = body.pos.x, z = body.pos.z, left = ahead;
    for (let i = this.i; i < this.points.length; i++) {
      const p = this.points[i], d = Math.hypot(p.x - x, p.z - z);
      if (d >= left) { const t = left / d; return { x: x + (p.x - x) * t, y: p.y, z: z + (p.z - z) * t }; }
      left -= d; x = p.x; z = p.z;
    }
    const e = this.points[this.points.length - 1];
    return { x: e.x, y: e.y, z: e.z };
  }

  // inputs for this tick. speed: wish speed to use on straight segments. now: game time (s).
  step(body, now, speed) {
    const out = { wx: 0, wz: 0, speed, jump: false, crouch: false, done: this.done, replanned: false };
    if (this.done || !this.points) return out;
    if (this.lastProgress === null) this.lastProgress = now;
    const last = this.points.length - 1;
    let p = this.points[this.i];
    let dx = p.x - body.pos.x, dz = p.z - body.pos.z, d = Math.hypot(dx, dz);
    let rise = p.y - body.pos.y;
    // reached? (for a raised waypoint we must actually be up there)
    while (d < (this.i === last ? REACH_LAST : REACH) && Math.abs(rise) <= MOVE.stepHeight + 1 && body.onGround) {
      if (this.i === last) { this.done = true; out.done = true; return out; }
      this.i++; this.bestD = Infinity; this.lastProgress = now;
      p = this.points[this.i]; dx = p.x - body.pos.x; dz = p.z - body.pos.z; d = Math.hypot(dx, dz); rise = p.y - body.pos.y;
    }
    // steer at the point LOOKAHEAD ahead of our projection on the segment prev -> p (flat segments only: on drops
    // and jumps just head for the waypoint)
    let tx = p.x, tz = p.z;
    const q = this.points[this.i - 1];
    if (q && Math.abs(q.y - p.y) <= MOVE.stepHeight) {
      const sx = p.x - q.x, sz = p.z - q.z, L = Math.hypot(sx, sz);
      if (L > 1) {
        const ux = sx / L, uz = sz / L;
        const t = Math.min(L, Math.max(0, (body.pos.x - q.x) * ux + (body.pos.z - q.z) * uz) + LOOKAHEAD);
        tx = q.x + ux * t; tz = q.z + uz * t;
      }
    }
    const ax = tx - body.pos.x, az = tz - body.pos.z, ad = Math.hypot(ax, az);
    if (ad > 1e-3) { out.wx = ax / ad; out.wz = az / ad; }
    // slow down into the final point so we stop on it instead of sliding past
    if (this.i === last && d < 60) out.speed = Math.max(60, speed * d / 60);

    const up = p.y - body.pos.y;
    if (up > MOVE.stepHeight + 1) {
      if (body.onGround && d < JUMP_DIST) { out.jump = true; this.jumps++; this.airCrouch = true; }
    }
    // crouch while airborne after a jump; stand once we land
    if (this.airCrouch) { if (body.onGround && !out.jump) this.airCrouch = false; else out.crouch = !body.onGround; }

    // progress watchdog
    if (d < this.bestD - 4) { this.bestD = d; this.lastProgress = now; }
    else if (now - this.lastProgress > STUCK_T) {
      this.replans++;
      out.replanned = true;
      if (!this.plan(body, this.goal, this.extraCost)) { out.done = true; }
    }
    return out;
  }

  // remaining path as world points, for drawing
  remaining(body) {
    if (this.done || !this.points) return null;
    return [{ x: body.pos.x, y: body.pos.y, z: body.pos.z }, ...this.points.slice(this.i)];
  }
}
