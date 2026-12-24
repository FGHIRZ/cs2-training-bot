// The dodging bot of the Full drill (fulldrill.js): one bot after another, each a rep that ends in a hit or a miss.
//
//   dodge     Headshot the dodger, Headshots on the beat. A bot dodges your crosshair (ADAD, forward / back, crouch,
//             juking away from where you aim, reacting to your crosshair with a delay set by its level).
//   duel      Peek duel. The same, but it also shoots back. It comes out from behind one of two walls or two boxes
//             (the boxes move every round), does a quick ADAD, then fires short bursts at your neck whenever it's
//             accurate (it stops or crouches to shoot): the recoil climbs into your head. Dodge and track at once.
import * as THREE from './three.js';
import { Bot } from './bot/index.js';
import { BOT_PRESETS } from './config.js';
import { anglesTo, angleDiff } from './physics.js';
import { counterStrafe } from './bot/movement.js';
import { moveBox } from './maps.js';

const START = [0, -1000];
// how the dodging bot plays, by difficulty: speed = share of the weapon's run speed, react = how old the crosshair
// it reads is (s), leg = how long it keeps a direction (s), stops = chance a new leg is a short stop (a free shot
// for you), juke = chance to dodge TOWARD your crosshair (a fake), stopToShoot = chance a new leg is a stop to
// shoot (duel), fireDelay = s before it may shoot at all (duel), mistake = chance a dodge goes wrong: it freezes
// for a moment, or reacts late and runs on through your crosshair (a window to punish)
export const LEVELS = {
  easy: { speed: 0.55, react: 0.34, leg: [0.45, 0.9], stops: 0.3, juke: 0.05, mistake: 0.35, stopToShoot: 0.45, fireDelay: 0.8 },
  medium: { speed: 0.8, react: 0.26, leg: [0.3, 0.7], stops: 0.18, juke: 0.15, mistake: 0.25, stopToShoot: 0.55, fireDelay: 0.5 },
  hard: { speed: 1, react: 0.19, leg: [0.18, 0.55], stops: 0.08, juke: 0.25, mistake: 0.18, stopToShoot: 0.65, fireDelay: 0.3 },
  pro: { speed: 1, react: 0.13, leg: [0.12, 0.45], stops: 0.03, juke: 0.35, mistake: 0.1, stopToShoot: 0.75, fireDelay: 0.15 },
};
const D2R = Math.PI / 180;
const rnd = (a, b) => a + Math.random() * (b - a);
const ms = (t) => t == null ? '—' : `${Math.round(t * 1000)} ms`;
const PART = { head: 'head', chest: 'chest', stomach: 'stomach', pelvis: 'pelvis', shoulderL: 'arm', shoulderR: 'arm', shins: 'leg', feet: 'leg' };
const partName = (g) => PART[g] || g || 'body';

// the Drill arena's movable walls: the duel's two walls with a gap
export function setWalls(g, { gap = false } = {}) {
  moveBox(g.mapGroup, 'gapWallL', ...(gap ? [-714, -700] : [-714, -4000]));
  moveBox(g.mapGroup, 'gapWallR', ...(gap ? [714, -700] : [714, -4000]));
  if (!gap) { moveBox(g.mapGroup, 'duelBoxL', 0, -4200); moveBox(g.mapGroup, 'duelBoxR', 0, -4300); } // placed by duelSpot
}

export class Drill {
  // opts: limit (s per rep), startGap (s before the first bot), level() / params() / levelName() (how good the bot is now),
  // stay (dodge: you keep your place from bot to bot), multi (dodge: misses don't end the rep), silent, fireGap() (duel)
  constructor(game, kind, opts = {}) {
    this.game = game; this.kind = kind; this.opts = opts;
    this.set = []; this.recent = [];
    this.hist = [];
    this.bots = [];
    const g = game;
    setWalls(g, { gap: kind === 'duel' });
    g.lockMove = false;
    const b = this.mk(0xd9822b, kind === 'dodge');
    b.drillMove = (bot, now) => this.dodgeMove(bot, now);
    // duel: short bursts at your neck while it's accurate (stopped or crouched to shoot); the recoil climbs into the head
    if (kind === 'duel') b.lab = { intent: 'head', forcePart: 'neck', fire: { len: [2, 4], pause: 0.12 } };
    g.player.spawn(...START, 180);
    this.phase = 'gap'; this.until = g.now + opts.startGap; this.rep = null;
  }

  mk(color, passive, weapon = 'rifle') {
    const g = this.game, b = new Bot(g, { ...BOT_PRESETS.easy }, color, weapon);
    b.passive = passive; b.alive = false; b.mesh.visible = false;
    g.bots.push(b); this.bots.push(b);
    return b;
  }
  hideAll() { for (const b of this.bots) { b.alive = false; b.mesh.visible = false; } }
  dispose() {
    this.done = true; this.game.lockMove = false;
    // take its bots out of the game (startMode has already cleared them when the whole mode changes)
    const g = this.game;
    for (const b of this.bots) if (g.bots.includes(b)) { b.alive = false; b.mesh.visible = false; b.dispose(); }
    g.bots = g.bots.filter(b => !this.bots.includes(b));
  }
  levelName() { return this.opts.levelName(); }

  // ---------------------------------------------------------------- per tick
  tick() {
    const g = this.game, now = g.now, p = g.player;
    this.hist.push([now, p.yaw, p.pitch]);
    if (this.hist.length > 80) this.hist.shift();
    if (this.phase === 'gap') { if (now >= this.until) this.startRep(); return; }
    if (this.phase === 'live') this.dodgeTick(now);
  }

  startRep() {
    const g = this.game, now = g.now, p = g.player;
    g.setCenter('', '');
    this.phase = 'live';
    const P = { ...(this.opts.params ? this.opts.params() : g.botParams()) };
    if (!this.opts.stay) p.spawn(...START, 180);
    const L = this.lvl = this.opts.level(), b = this.bots[0];
    b.p = { ...P, counterStrafe: true }; // it only shoots when accurate, whatever the level
    if (!this.opts.stay) this.fillMag();
    const r = this.rep = { t0: now, limit: this.opts.limit, ticks: 0, on: 0, firstOn: null, lastFlip: -9, latSign: 0, prev: [], mistakes: [] };
    // duel: unlimited bullets, but fireGap seconds apart (onShot holds the trigger back)
    if (this.kind === 'duel') {
      // out of sight behind one of the walls or boxes; after a random wait it runs out, pre-aimed at you. The moment it
      // shows it does a quick ADAD (intro: [direction, seconds]), so it's hard to hit on the peek. The clock starts there
      const s = this.duelSpot(), o = s.out;
      const intro = [[o, rnd(0.2, 0.28)], [-o, rnd(0.14, 0.2)], [o, rnd(0.17, 0.25)], [-o, rnd(0.13, 0.2)]];
      b.spawn(s.x, s.z, 'hold', { lookAt: p.eyePos() }); b.helmet = true;
      b.preaimOff = { y: 0, p: 0 };
      b.dz = { c: s.c, until: Infinity, lat: 0, fwd: 0, crouchUntil: 0, stop: true, dodged: false, lastLat: 1, peekAt: now + rnd(0.4, 1.6), out: o, intro };
      r.from = s.from;
      b.holdFireUntil = Infinity;
      r.hidden = true;
    } else {
      const d = rnd(330, 600), [x, z] = this.opts.stay ? this.ahead() : [START[0] + rnd(-200, 200), START[1] + d];
      b.spawn(x, z, 'hold', { lookAt: p.eyePos() }); b.helmet = true;
      b.preaimOff = { y: 0, p: 0 };
      b.dz = { c: [x, z], until: now + rnd(0.1, 0.35), lat: Math.random() < 0.5 ? -1 : 1, fwd: 0, crouchUntil: 0, stop: false, dodged: false, lastLat: 1 };
    }
  }

  // stay: a spot in front of you, wherever you are and look; further round only when a wall is in the way
  ahead() {
    const p = this.game.player, o = p.body.pos, old = this.bots[0].body.pos;
    for (let i = 0; i < 80; i++) {
      const a = (p.yaw + rnd(-1, 1) * (20 + i * 2.2)) * D2R, d = rnd(330, 600), x = o.x - Math.sin(a) * d, z = o.z - Math.cos(a) * d;
      if (Math.max(Math.abs(x), Math.abs(z)) > 1000 || (this.set.length && i < 40 && Math.hypot(x - old.x, z - old.z) < 120)) continue; // never the same place
      if (this.game.world.los(p.eyePos(), new THREE.Vector3(x, 64, z))) return [x, z];
    }
    return [0, 0];
  }

  // duel: a new layout and where the bot hides in it. Two boxes go somewhere between the walls (one left, one right);
  // it can be behind either wall or either side of a box, near or far. Returns its spot, the way out (world x) and the
  // centre of the area it dodges in. 0.53: how wide you see through the gap, per unit of distance
  duelSpot() {
    const box = {};
    do for (const [k, s] of [['L', -1], ['R', 1]]) {
      const D = rnd(430, 720); box[k] = { x: s * rnd(0.18, 0.55) * 0.53 * D, z: START[1] + D, D };
    } while (box.R.x - box.L.x < 130);
    const spots = [];
    for (const s of [-1, 1]) {
      const D = rnd(420, 760);
      spots.push({ from: 'wall', x: s * (0.53 * D + rnd(60, 140)), z: START[1] + D, out: -s, c: [s * 60 + rnd(-60, 60), START[1] + D] });
    }
    for (const k of ['L', 'R']) {
      const b = box[k], other = box[k === 'L' ? 'R' : 'L'];
      moveBox(this.game.mapGroup, 'duelBox' + k, b.x, b.z);
      for (const out of [-1, 1]) {
        const gap = (other.x - b.x) * out;
        if (gap > 0 && gap < 190 && Math.abs(other.z - b.z) < 90) continue; // the other box is in the way
        spots.push({ from: 'box', x: b.x * (b.D + 50) / b.D, z: b.z + rnd(44, 60), out, c: [b.x + out * 110, b.z + 20] });
      }
    }
    return spots[Math.floor(Math.random() * spots.length)];
  }

  fillMag() {
    const w = this.game.player.weapon;
    if (w.def.melee) return;
    if (w.reloading) w.reloadEnd = 0;
    w.ammo = w.def.mag;
  }

  finish(ok, label, extra = {}) {
    const g = this.game, r = { ok, label, ...extra };
    this.set.push(r);
    this.recent.unshift(r); this.recent.length = Math.min(this.recent.length, 8);
    this.hideAll();
    if (!g.headless && !this.opts.silent) { if (ok) g.sound.kill(); else g.sound._beep?.(200, 0.2, 0.18, 'triangle'); }
    if (ok || this.opts.silent) g.setCenter('', ''); // points pop instead
    else g.setCenter('✗', label, '#ff7070');
    this.phase = 'gap'; this.until = g.now + 1.0;
    this.rep = null;
  }

  // ---------------------------------------------------------------- dodging bot
  dodgeTick(now) {
    const r = this.rep, p = this.game.player, b = this.bots[0];
    b.preaimPoint.copy(p.eyePos()); b.preaimOff = { y: 0, p: 0 };
    if (this.kind === 'duel' && p.weapon.ammo < 5) { if (p.weapon.reloading) p.weapon.reloadEnd = 0; p.weapon.ammo = p.weapon.def.mag; } // never empty
    if (r.hidden) {
      // duel: it's behind its wall. The rep starts when you can see its head
      if (!this.game.world.los(p.eyePos(), b.headPos())) return;
      r.hidden = false; r.t0 = now;
      const adad = b.dz.intro.reduce((a, l) => a + l[1], 0); // no shot during its opening ADAD
      b.holdFireUntil = now + Math.max(adad, this.lvl.fireDelay) + rnd(0, 0.2);
    }
    // duel: a short tick the moment you become accurate (slow enough on the ground for a perfect first bullet)
    if (this.kind === 'duel') {
      // slow enough on the ground, and recovered from your last tap (spread back to its resting value, recoil reset)
      const w = p.weapon, base = p.body.crouched ? w.def.inacc.crouch : w.def.inacc.stand;
      const acc = w.isAccurate(p.body) && w.recoilIdx === 0 && w.penalty <= base * 1.15 + 1e-6 && now >= w.nextFire; // and ready to fire
      if (acc && !r.wasAcc && now - (r.cueAt ?? -9) > 0.2) { r.cueAt = now; if (!this.game.headless) this.game.sound._beep(1300, 0.08, 0.4, 'square'); }
      r.wasAcc = acc;
    }
    // how much of the rep your crosshair spent on its head, and when it last turned around (on your screen)
    const st = this.aimState(), sg = Math.abs(st.lat) > 60 ? Math.sign(st.lat) : 0;
    r.ticks++;
    if (Math.hypot(st.ex, st.ey) <= 0.5) { r.on++; r.firstOn ??= now - r.t0; }
    if (sg && r.latSign && sg !== r.latSign) r.lastFlip = now;
    if (sg) r.latSign = sg;
    if (!p.alive) this.finish(false, 'it killed you', { died: true, prev: r.prev, ...this.repStats() });
    else if (now - r.t0 > r.limit) this.finish(false, `time's up (${r.limit} s)${r.firstOn != null ? ` · on its head ${Math.round(100 * r.on / r.ticks)}% of the time` : ''}`, { prev: r.prev, ...this.repStats() });
  }

  // your crosshair against its head right now, in head-widths: ex > 0 crosshair right of the head, ey > 0 above.
  // lat: the head's sideways speed on your screen (u/s, > 0 moving right)
  aimState() {
    const p = this.game.player, b = this.bots[0], eye = p.eyePos(), head = b.headPos(), a = anglesTo(eye, head);
    const dist = eye.distanceTo(head), hw = 2 * Math.atan(5 / Math.max(50, dist)) / D2R, y = p.yaw * D2R;
    return { ex: angleDiff(a.yaw, p.yaw) / hw, ey: (p.pitch - a.pitch) / hw, lat: b.body.vel.x * Math.cos(y) - b.body.vel.z * Math.sin(y), speed: b.body.speed2d, duck: b.body.duck || 0, dist };
  }
  repStats() { const r = this.rep; return { on: r.ticks ? r.on / r.ticks : 0, firstOn: r.firstOn, mistakes: r.mistakes?.length || 0 }; }

  // the player's crosshair as it was t seconds ago
  sampleAt(t) {
    const h = this.hist;
    for (let i = h.length - 1; i >= 0; i--) if (h[i][0] <= t) return h[i];
    return h[0];
  }

  // The dodging bot's movement (Bot.drillMove). It reads your crosshair `react` s late: when it's close to its head
  // it breaks away from it (or, now and then, jukes toward it), sometimes ducking; otherwise random ADAD legs with
  // some forward / back, short crouches and the odd stop. In the duel it also stops (counter-strafes) to shoot.
  dodgeMove(bot, now) {
    const p = this.game.player, b = bot.body, d = bot.dz, L = this.lvl || this.opts.level();
    if (!d || this.phase !== 'live') return { wx: 0, wz: 0, speed: 0 };
    if (d.peekAt != null) {
      // duel: wait behind its wall or box, then run out; once it shows, the opening ADAD
      if (now < d.peekAt) return { wx: 0, wz: 0, speed: 0 };
      if (this.rep?.hidden) return { wx: d.out, wz: 0, speed: bot.weapon.def.maxSpeed };
      d.peekAt = null; d.stop = false; d.until = now; d.legEnd = now + d.intro[0][1];
    }
    if (d.intro?.length) {
      if (now >= d.legEnd) { d.intro.shift(); if (d.intro.length) d.legEnd = now + d.intro[0][1]; }
      if (d.intro.length) return { wx: d.intro[0][0], wz: 0, speed: bot.weapon.def.maxSpeed * L.speed, walk: false };
    }
    const s = this.sampleAt(now - L.react);
    const eye = p.eyePos(), head = bot.headPos(), a = anglesTo(eye, head);
    const offY = angleDiff(a.yaw, s[1]), offP = a.pitch - s[2];
    const r = Math.atan(5 / Math.max(50, eye.distanceTo(head))) / D2R; // head radius on your screen (deg)
    const off = Math.hypot(offY, offP) / r;
    const y = p.yaw * D2R, Rx = Math.cos(y), Rz = -Math.sin(y), Fx = -Math.sin(y), Fz = -Math.cos(y);
    const rx = b.pos.x - d.c[0], rz = b.pos.z - d.c[1], lat = rx * Rx + rz * Rz, dep = rx * Fx + rz * Fz;
    if (off < 4 && !d.dodged && Math.random() < (L.mistake ?? 0)) {
      // a mistake: it freezes next to your crosshair, or reacts late and runs on through it. A short window
      d.dodged = true;
      const kind = Math.random() < 0.5 ? 'freeze' : 'late';
      d.stop = kind === 'freeze';
      d.until = now + (kind === 'freeze' ? rnd(0.22, 0.38) : rnd(0.22, 0.35));
      this.rep?.mistakes?.push({ kind, t0: now, t1: d.until });
    } else if (off < 4 && !d.dodged) {
      // your crosshair is on it: break away from it (offY > 0: its head is left of your crosshair, keep going left)
      d.dodged = true; d.stop = false;
      d.lat = offY > 0 ? -1 : 1;
      if (Math.random() < L.juke) d.lat *= -1;
      if (Math.abs(offP) < 2.5 * Math.max(1, off) && Math.random() < 0.4) d.crouchUntil = now + rnd(0.25, 0.6);
      d.until = now + rnd(...L.leg);
    } else if (now >= d.until || (this.kind === 'duel' && !d.opened && now >= (bot.holdFireUntil ?? 0) && bot.seenAt !== null)) {
      // duel: the moment it may shoot, it cuts its leg short and stops to shoot (its opening shot)
      const open = this.kind === 'duel' && !d.opened && now >= (bot.holdFireUntil ?? 0) && bot.seenAt !== null;
      if (open) d.opened = true;
      d.dodged = false;
      const shoot = open || (this.kind === 'duel' && now >= (bot.holdFireUntil ?? 0) && bot.seenAt !== null && Math.random() < L.stopToShoot);
      d.stop = shoot || Math.random() < L.stops;
      if (d.stop) {
        d.until = now + (shoot ? rnd(0.4, 0.75) : rnd(0.15, 0.35));
        if (shoot && Math.random() < 0.3) d.crouchUntil = d.until; // or a crouch to shoot
      } else {
        d.lat = Math.random() < 0.65 ? -d.lastLat : (Math.random() < 0.5 ? -1 : 1);
        d.fwd = Math.random() < 0.3 ? (Math.random() < 0.5 ? -1 : 1) : 0;
        if (Math.random() < 0.15) d.crouchUntil = now + rnd(0.2, 0.5);
        d.until = now + rnd(...L.leg);
      }
    }
    // stay in its area: 230 units each side, 140 nearer / further
    if (lat > 230) d.lat = -1; else if (lat < -230) d.lat = 1;
    if (dep > 140) d.fwd = -1; else if (dep < -140) d.fwd = 1;
    if (this.kind === 'duel') {
      // a box or wall in its way: turn around. Lost from your sight behind one: come back out, whichever side is open
      if (d.stop || b.speed2d > 60) d.freeAt = now;
      if (now - (d.freeAt ?? now) > 0.15) { d.lat = -d.lat || 1; d.fwd = 0; d.until = now + 0.3; d.freeAt = now; }
      const W = this.game.world;
      if (W.los(eye, head)) d.lostAt = null;
      else if ((d.lostAt ??= now) + 0.15 < now) {
        const open = [-1, 1].find(s => [60, 120].some(k => W.los(eye, head.clone().add(new THREE.Vector3(s * k * Rx, 0, s * k * Rz)))));
        if (open) { d.lat = open; d.fwd = 0; d.stop = false; d.until = now + 0.2; }
      }
    }
    if (d.lat) d.lastLat = d.lat;
    const crouch = now < d.crouchUntil;
    if (d.stop) return { ...counterStrafe(bot), crouch, walk: false };
    let wx = d.lat * Rx + d.fwd * Fx * 0.8, wz = d.lat * Rz + d.fwd * Fz * 0.8;
    const n = Math.hypot(wx, wz) || 1;
    return { wx: wx / n, wz: wz / n, speed: bot.weapon.def.maxSpeed * L.speed, crouch, walk: false };
  }

  // ---------------------------------------------------------------- events (main.js)
  // a shot of yours. Returns true when the drill handles it (no damage done).
  onShot(now, hit, info) {
    const r = this.rep, mine = hit.bot && this.bots.includes(hit.bot) ? hit.bot : null;
    if (this.phase !== 'live') return true;
    const t = now - r.t0, part = mine ? hit.group : null, ok = part === 'head';
    const st = this.aimState(), mv = Math.abs(st.lat) > 60, along = mv ? st.ex * Math.sign(st.lat) : null;
    const where = [];
    if (along != null && Math.abs(along) > 0.5) where.push(`${Math.abs(along).toFixed(1)} head-widths ${along < 0 ? 'behind' : 'ahead'}`);
    else if (along == null && Math.abs(st.ex) > 0.5) where.push(`${Math.abs(st.ex).toFixed(1)} head-widths ${st.ex < 0 ? 'left' : 'right'}`);
    if (Math.abs(st.ey) > 0.5) where.push(`${Math.abs(st.ey).toFixed(1)} ${st.ey > 0 ? 'above' : 'below'}`);
    const label = (ok ? `headshot · ${ms(t)}` : (part ? `${partName(part)} hit, not the head` : 'missed') + (where.length ? ` · ${where.join(', ')}` : '')) + (info.accurate ? '' : ' (you were moving)');
    const mk = r.mistakes?.at(-1), win = mk && now >= mk.t0 && now <= mk.t1 + 0.1 ? mk : null; // shot in (or just after) its mistake
    if (win) win.shot = true;
    const rec = { t, part, acc: info.accurate, ex: st.ex, ey: st.ey, along, speed: st.speed, duck: st.duck, turn: now - r.lastFlip, dist: st.dist, window: win?.kind ?? null, react: win ? now - win.t0 : null, ...this.repStats() };
    if (this.kind === 'duel') this.game.player.weapon.nextFire = now + this.opts.fireGap(); // the earliest next shot
    if (!ok && (this.kind === 'duel' || this.opts.multi)) {
      // a miss: the rep goes on (multi: misses never end it)
      r.prev.push({ ...rec, ok: false }); r.lastMiss = label;
      return true;
    }
    if (ok) { this.finish(true, label + (r.prev.length ? ` (bullet ${r.prev.length + 1})` : ''), { ...rec, prev: r.prev }); return true; }
    this.finish(false, label, rec);
    return true;
  }
}
