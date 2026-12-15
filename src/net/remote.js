import { MOVE, WEAPONS } from '../config.js';
import { Body, angleDiff } from '../physics.js';
import { WeaponState } from '../weapon.js';
import { HitboxRig } from '../hitboxes.js';
import { BotView } from '../bot/view.js';
import * as THREE from '../three.js';

const clock = () => performance.now() / 1000;
const num = (v, lim = 1e5) => (Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);

// Another human in an online room. It sits in game.bots, so drawing, footsteps and bullet traces work as for a bot,
// but nothing is simulated: it plays back the snapshots that player sends, slightly in the past, so that there are
// always two to interpolate between.
export class RemotePlayer {
  constructor(game, id, name, color) {
    this.game = game; this.id = id; this.name = name; this.color = color;
    this.specId = 'net' + id; this.team = null;
    this.body = new Body(game.world);
    this.weapon = new WeaponState(WEAPONS.rifle);
    this.rig = new HitboxRig();
    this.view = new BotView(game, color);
    this.yaw = 0; this.pitch = 0; this.health = 100; this.armor = 100; this.helmet = true;
    this.alive = false; this.mesh.visible = false;
    this.snaps = []; this.off = null; this.jitter = 0.01;
  }
  get mesh() { return this.view.mesh; }
  render(alpha) { this.view.render(this, alpha); }
  updateSpecOverlays() {}
  dispose() { this.view.dispose(); }
  eyePos(out = new THREE.Vector3()) { return out.copy(this.body.pos).setY(this.body.pos.y + this.body.eye); }
  hitRig() { return this.rig.update(this.body.pos, this.yaw); }

  // snapshot: [sender time, spawn count, x, y, z, vx, vy, vz, yaw, pitch, duck, on ground, weapon, hp, armour, reloading]
  push(a) {
    if (!Array.isArray(a) || a.length < 16) return;
    const s = {
      t: num(a[0], 1e9), life: num(a[1], 1e9), x: num(a[2]), y: num(a[3]), z: num(a[4]), vx: num(a[5], 4000), vy: num(a[6], 4000), vz: num(a[7], 4000),
      yaw: num(a[8], 1e6), pitch: num(a[9], 90), duck: Math.max(0, Math.min(1, num(a[10]))), ground: !!a[11],
      w: Object.hasOwn(WEAPONS, a[12]) ? a[12] : 'rifle', hp: num(a[13], 100), ar: num(a[14], 100), rel: !!a[15],
    };
    const last = this.snaps[this.snaps.length - 1];
    if (last && s.t <= last.t) return;
    // how far their clock is behind ours (including the trip), and how much that wobbles
    const off = clock() - s.t;
    if (this.off === null || Math.abs(off - this.off) > 1) { this.off = off; this.snaps.length = 0; }
    this.jitter += (Math.abs(off - this.off) - this.jitter) * 0.05;
    this.off += (off - this.off) * 0.05;
    this.snaps.push(s);
    if (this.snaps.length > 64) this.snaps.shift();
  }

  // playback delay behind the newest snapshots: a bit over one send interval, more on a shaky connection
  get delay() { return Math.min(0.25, 0.045 + 3 * this.jitter); }

  tick(dt) {
    const b = this.body, S = this.snaps;
    b.prev.copy(b.pos);
    if (!S.length) return;
    const t = clock() - this.off - this.delay;
    while (S.length > 2 && S[1].t <= t) S.shift();
    let p = S[0], q = S[1] || p;
    if (q.t <= t) p = q;
    const same = p.life === q.life, k = q.t > p.t && same ? Math.max(0, Math.min(1, (t - p.t) / (q.t - p.t))) : 0;
    const mix = (n) => p[n] + (q[n] - p[n]) * k;
    b.pos.set(mix('x'), mix('y'), mix('z'));
    b.vel.set(mix('vx'), mix('vy'), mix('vz'));
    const late = p === q ? Math.min(0.08, t - p.t) : 0; // next snapshot is late: keep them moving for a moment
    if (late > 0) { b.pos.x += p.vx * late; b.pos.z += p.vz * late; }
    if (p.life !== this.life) { this.life = p.life; b.prev.copy(b.pos); } // respawned: don't slide across the map
    b.duck = mix('duck'); b.crouched = b.duck > 0.5; b.onGround = p.ground;
    b.height = b.crouched ? MOVE.crouchHeight : MOVE.standHeight;
    this.yaw = p.yaw + angleDiff(q.yaw, p.yaw) * k; this.pitch = mix('pitch');
    const newest = S[S.length - 1];
    this.health = newest.hp; this.armor = newest.ar;
    if (this.weapon.def.id !== WEAPONS[p.w].id) this.weapon = new WeaponState(WEAPONS[p.w]);
    this.rig.anim.step(dt, b.vel, this.yaw, b.duck, b.onGround, this.pitch);
  }

  // we hit them: only the red flash here. Their own game takes the damage off and tells everyone if they die.
  damage() { this.view.flash = 0.12; }
  setAlive(v) { this.alive = v; this.mesh.visible = v; }
}
