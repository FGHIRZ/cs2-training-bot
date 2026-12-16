// Aim test, part 1: the drills you play. You stand still on the Aim range (movement is locked: only aim is
// measured) and go through three drills while your crosshair is recorded every tick (64 Hz):
//
//   1. Flicks    30 targets, one at a time (20 still, 10 strafing). Each appears once your crosshair has been still
//                for a moment, at a mix of small / medium / large angles. Shoot it as fast as you can, like in a fight:
//                one hit anywhere takes it down.
//   2. Tracking  20 s on a target strafing left and right (ADAD). Keep your crosshair on its head; no need to shoot.
//   3. Spray     3 full sprays (15+ bullets) at a still target's chest.
//
// Then fit.js turns the recording into bot settings, saved as the "You" bot level (profile.js).
import * as THREE from '../three.js';
import { Bot } from '../bot/index.js';
import { BOT_PRESETS } from '../config.js';
import { anglesTo, angleDiff, dirFromAngles } from '../physics.js';
import { measure, fit } from './fit.js';
import { saveProfile } from './profile.js';

const FLICKS = 30, MOVING = 9;  // 21 still targets (7 per size), 9 strafing (3 per size), in random order
const TRACK_SECS = 20, SPRAYS = 3, SPRAY_MIN = 15;
const STILL_MS = 0.25;  // s the crosshair must rest before a target appears
const STILL_SPEED = 25; // deg/s counted as "still"
const FLICK_TIMEOUT = 2.5;
const PAUSE = 2.5;      // s between drills
const AMPS = [[4, 12], [12, 25], [25, 45]]; // flick sizes (degrees); never past the edge of your screen (see spawnFlick)
const r3 = (v) => Math.round(v * 1000) / 1000;

export class AimTest {
  constructor(game) {
    this.game = game;
    const p = game.player, [x, z] = [0, -1100];
    p.spawn(x, z, 0);
    this.eye = p.eyePos();
    this.yaw0 = anglesTo(this.eye, new THREE.Vector3(0, 64, 0)).yaw;
    p.yaw = this.yaw0; p.pitch = 0;
    game.lockMove = true;
    const mk = (color) => { const b = new Bot(game, { ...BOT_PRESETS.medium }, color, 'rifle'); b.passive = true; b.alive = false; b.mesh.visible = false; game.bots.push(b); return b; };
    this.still = mk(0xd9822b); this.mover = mk(0xc0643a);
    // the order of the flicks: size bin and still / strafing, shuffled
    this.plan = [];
    for (let i = 0; i < FLICKS; i++) this.plan.push({ amp: i % AMPS.length, moving: i < MOVING });
    for (let i = this.plan.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.plan[i], this.plan[j]] = [this.plan[j], this.plan[i]]; }
    this.rec = { version: 1, weapon: p.primary, date: new Date().toISOString(), flicks: [], track: null, sprays: [] };
    this.phase = 'intro'; this.until = game.now + 3; this.cur = null; this.stillSince = game.now;
    this.lastAng = [p.yaw, p.pitch]; this.result = null; this.progress = 0;
    game.setCenter('Aim test', 'Movement is locked: just aim and shoot.\nFirst drill: flicks. Starting…');
  }

  dispose() {
    this.game.lockMove = false;
    this.done = true;
  }

  hide(b) { b.alive = false; b.mesh.visible = false; }
  angTo(v) { return anglesTo(this.game.player.eyePos(), v); }

  // ---------------------------------------------------------------- per tick
  tick() {
    const g = this.game, now = g.now, p = g.player;
    // how fast the crosshair moves (deg/s): targets only appear while you're resting
    const sp = Math.hypot(angleDiff(p.yaw, this.lastAng[0]), p.pitch - this.lastAng[1]) / (1 / 64);
    this.lastAng = [p.yaw, p.pitch];
    if (sp > STILL_SPEED) this.stillSince = now;
    for (const b of [this.still, this.mover]) if (b.alive) { b.health = 100; b.weapon.ammo = b.weapon.def.mag; }
    // never reload during the test: the magazine stays full (and a reload you started yourself is cancelled)
    const w = p.weapon;
    if (!w.def.melee) { w.ammo = w.def.mag; if (w.reloading) w.reloadEnd = 0; }

    if (this.phase === 'intro' && now >= this.until) { this.phase = 'flicks'; this.cur = null; this.waitAt = null; g.setCenter('', ''); }
    if (this.phase === 'flicks') this.flickTick(now, sp);
    else if (this.phase === 'pause' && now >= this.until) this.startNext();
    else if (this.phase === 'track') this.trackTick(now);
    else if (this.phase === 'spray') this.sprayTick(now);
  }

  flickTick(now) {
    const c = this.cur;
    if (!c) {
      // wait for a resting crosshair, then a short random delay
      if (this.waitAt == null) { if (now - this.stillSince >= STILL_MS) this.waitAt = now + 0.3 + Math.random() * 0.7; return; }
      if (now - this.stillSince < 0.05) { this.waitAt = null; return; } // moved again: start over
      if (now >= this.waitAt) this.spawnFlick(now);
      return;
    }
    const t = c.bot, h = this.angTo(t.headPos()), ch = this.angTo(t.chestPos()), p = this.game.player;
    c.rec.samples.push([r3(now - c.t0), r3(p.yaw), r3(p.pitch), r3(h.yaw), r3(h.pitch), r3(ch.yaw), r3(ch.pitch)]);
    if (now - c.t0 > FLICK_TIMEOUT) this.endFlick(false);
  }

  spawnFlick(now) {
    const g = this.game, p = g.player, { amp: ai, moving } = this.plan[this.rec.flicks.length];
    const [lo, hi] = AMPS[ai];
    const bot = moving ? this.mover : this.still;
    let ok = false;
    for (let tries = 0; tries < 30 && !ok; tries++) {
      // stay inside what you can see: 85% of half the screen's horizontal field of view
      const cam = g.camera, half = Math.atan(Math.tan(cam.fov * Math.PI / 360) * cam.aspect) * 180 / Math.PI * 0.85;
      const amp = Math.min(lo + Math.random() * (hi - lo), half);
      let yaw = p.yaw + (Math.random() < 0.5 ? amp : -amp);
      if (Math.abs(angleDiff(yaw, this.yaw0)) > 60) yaw = p.yaw - (yaw - p.yaw);
      if (Math.abs(angleDiff(yaw, this.yaw0)) > 62) continue;
      const dist = 400 + Math.random() * 700, d = dirFromAngles(yaw, 0);
      const x = this.eye.x + d.x * dist, z = this.eye.z + d.z * dist;
      if (Math.abs(x) > 1380 || z < -1250 || z > 700) continue;
      if (moving) bot.spawn(x, z, 'strafe', { strafeBounds: [x - 170, x + 170], lookAt: this.eye });
      else bot.spawn(x, z, 'hold', { lookAt: this.eye });
      bot.passive = true;
      ok = g.world.los(p.eyePos(), bot.headPos()) && g.world.los(p.eyePos(), bot.chestPos());
    }
    if (!ok) { this.hide(bot); this.waitAt = null; return; }
    this.cur = { bot, t0: now, rec: { moving, dist: r3(bot.body.pos.distanceTo(this.eye)), samples: [], shot: null } };
    this.game.sound.roundStart?.();
  }

  endFlick(hit) {
    const c = this.cur;
    this.rec.flicks.push(c.rec);
    this.hide(c.bot);
    if (hit) this.game.sound.kill();
    this.cur = null; this.waitAt = null;
    if (this.rec.flicks.length >= FLICKS) this.pause('track', 'Next: tracking', 'Keep your crosshair on the strafing target\'s head for 20 s. No need to shoot.');
  }

  pause(next, title, sub) {
    this.phase = 'pause'; this.next = next; this.until = this.game.now + PAUSE;
    this.game.setCenter(title, sub);
  }

  startNext() {
    const g = this.game, now = g.now;
    g.setCenter('', '');
    if (this.next === 'track') {
      const d = dirFromAngles(this.yaw0, 0), x = this.eye.x + d.x * 900, z = this.eye.z + d.z * 900;
      this.mover.spawn(x, z, 'strafe', { strafeBounds: [x - 260, x + 260], lookAt: this.eye });
      this.mover.passive = true;
      this.phase = 'track'; this.t0 = now; this.rec.track = { samples: [] };
    } else if (this.next === 'spray') {
      const d = dirFromAngles(this.yaw0, 0);
      this.still.spawn(this.eye.x + d.x * 520, this.eye.z + d.z * 520, 'hold', { lookAt: this.eye });
      this.still.passive = true;
      this.phase = 'spray'; this.spray = null;
    }
  }

  trackTick(now) {
    const p = this.game.player, h = this.angTo(this.mover.headPos());
    this.rec.track.samples.push([r3(now - this.t0), r3(p.yaw), r3(p.pitch), r3(h.yaw), r3(h.pitch)]);
    if (now - this.t0 >= TRACK_SECS) {
      this.hide(this.mover);
      this.pause('spray', 'Next: spray', `Aim at the target's chest and hold Mouse1 for a full spray. ${SPRAYS} sprays.`);
    }
  }

  sprayTick(now) {
    const s = this.spray;
    if (s && now - s.last > 0.3) { // spray over
      if (s.shots.length >= SPRAY_MIN) this.rec.sprays.push({ shots: s.shots });
      else this.game.setCenter('', `Hold Mouse1 longer: at least ${SPRAY_MIN} bullets`);
      this.spray = null;
      if (this.rec.sprays.length >= SPRAYS) { this.hide(this.still); this.finish(); }
    }
  }

  // ---------------------------------------------------------------- shots (from Game.playerShoot)
  // pre: the recoil offset before this bullet ({ p, y } degrees): aim point = view + recoil, without random spread
  onShot(now, pre, hit) {
    const p = this.game.player, ay = r3(p.yaw - pre.y), ap = r3(p.pitch + pre.p);
    if (this.phase === 'flicks' && this.cur) {
      const c = this.cur;
      if (!c.rec.shot) c.rec.shot = { t: r3(now - c.t0), ay, ap, group: hit.bot === c.bot ? hit.group : null };
      if (hit.bot === c.bot) this.endFlick(true);
    } else if (this.phase === 'spray' && this.still.alive) {
      const t = this.angTo(this.still.chestPos());
      this.spray ||= { shots: [], last: now };
      this.spray.last = now;
      if (this.spray.shots.length < 30) this.spray.shots.push({ ay, ap, ty: r3(t.yaw), tp: r3(t.pitch) });
    }
  }

  // ---------------------------------------------------------------- analysis
  async finish() {
    this.phase = 'fit';
    this.game.setCenter('Analysing your aim…', 'Fitting a bot to your numbers');
    const m = measure(this.rec);
    const res = await fit(m, (f) => { this.progress = f; });
    if (this.done) return;
    const prof = saveProfile({ date: this.rec.date, base: res.base, params: res.params, measured: summary(m), bot: summarySim(res.sim), recording: this.rec });
    this.result = prof;
    this.phase = 'done';
    this.game.setCenter('Your aim is saved', `Bot level "You" is ready (closest preset: ${cap(res.base)}).\nPress Esc to see it in the menu.`);
  }

  hud() {
    const ph = this.phase, n = this.rec.flicks.length;
    const step = ph === 'intro' || ph === 'flicks' || (ph === 'pause' && this.next === 'track') ? 1 : ph === 'track' || (ph === 'pause' && this.next === 'spray') ? 2 : 3;
    const what = {
      intro: 'Get ready', pause: 'Next drill in a moment',
      flicks: `Flicks: ${n} / ${FLICKS}. ${this.cur ? '<b>Shoot it!</b>' : '<b>Hold your mouse still</b>: a target pops up somewhere on screen.'}`,
      track: `Tracking: ${Math.max(0, Math.ceil(TRACK_SECS - (this.game.now - this.t0)))} s left. Stay on the head.`,
      spray: `Spray: ${this.rec.sprays.length} / ${SPRAYS}. Hold Mouse1 on the chest (${SPRAY_MIN}+ bullets).${this.spray ? ` ${this.spray.shots.length} bullets…` : ''}`,
      fit: `Analysing… ${Math.round(this.progress * 100)}%`,
      done: 'Done. "You" is now a bot level everywhere (Esc → menu).',
    }[ph];
    return `<h4>Aim test · step ${Math.min(step, 3)} of 3</h4><div>${what}</div>
      <div class="k" style="margin-top:6px">Esc → Restart starts over · movement is locked</div>`;
  }
}

const cap = (s) => s[0].toUpperCase() + s.slice(1);
const ms = (v) => Number.isFinite(v) ? Math.round(v * 1000) : null;
const dg = (v) => Number.isFinite(v) ? +v.toFixed(2) : null;
function summary(m) {
  const b = m.bins;
  return {
    reactionMs: ms(m.react),
    flickMs: b.map(x => x ? ms(x.tShot) : null), flickErr: b.map(x => x ? dg(x.errShot) : null),
    trackErr: dg(m.track?.absY), trackLagMs: ms(m.track?.lag),
    sprayErr: m.spray ? dg(m.spray.map(x => x?.abs ?? NaN).filter(Number.isFinite).reduce((a, x, _, l) => a + x / l.length, 0)) : null,
    headStill: dg(m.headStill), headMoving: dg(m.headMoving), flicks: m.n.flicks,
  };
}
function summarySim(s) {
  return {
    flickMs: s.bins.map(x => x ? ms(x.tShot) : null), flickErr: s.bins.map(x => x ? dg(x.errShot) : null),
    trackErr: dg(s.track?.absY), trackLagMs: ms(s.track?.lag),
    sprayErr: s.spray ? dg(s.spray.map(x => x?.abs ?? NaN).filter(Number.isFinite).reduce((a, x, _, l) => a + x / l.length, 0)) : null,
  };
}
