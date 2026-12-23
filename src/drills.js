// Exercises: short, scored drills on the Drill arena (maps.js `drills`). Each drill is a series of reps (a set);
// every rep ends in ✓ or ✗ with a one-line reason, and the HUD keeps your streak, the set's score and the last reps.
//
//   strafe    Counter-strafe. Strafe A/D in the lane; once you're moving at full speed a target pops up ahead.
//             Stop and tap it. Your first shot decides: it must be accurate (stopped) and hit. Shows how long you
//             took to become accurate and to shoot.
//   peek      Jiggle & shoulder peek. A bot holds the corner you come out of. Bait its shot with a quick shoulder or
//             jiggle peek (it shoots and misses), then peek again right after its shot and kill it while it
//             recovers. Real bullets both ways; you get hurt.
//   transfer  Spray transfer. Three targets close together: kill all three in one spray (no letting go).
//   dodge     Headshot the dodger. A bot dodges your crosshair (ADAD, forward / back, crouch, juking away from where you
//             aim, reacting to your crosshair with a delay set by the difficulty). One bullet: a headshot or
//             nothing. Timed.
//   evade     Dodge bullets. The reverse: a bot stands and tracks your head, shooting whenever it's on you (its aim and
//             timing are the difficulty's). You can't shoot; dodge until the time runs out. Every one of its shots
//             is logged with what you were doing (strafing, just changed direction, slow, crouched, in the air).
//   duel      Peek duel. The same, but it also shoots back. It comes out from behind one of two walls or two boxes
//             (the boxes move every round), does a quick ADAD, then fires short bursts at your neck whenever it's
//             accurate (it stops or crouches to shoot): the recoil climbs into your head. Dodge and track at once.
import * as THREE from './three.js';
import { Bot } from './bot/index.js';
import { BOT_PRESETS } from './config.js';
import { anglesTo, angleDiff } from './physics.js';
import { counterStrafe } from './bot/movement.js';
import { BRIEFS } from './brief.js';
import { moveBox } from './maps.js';

export const DRILL_INFO = {
  strafe: { name: 'Counter-strafe', reps: 20, help: 'Strafe A / D between the yellow lines. When a target pops up, stop and tap it: only your first shot counts.' },
  peek: { name: 'Jiggle peek', reps: 10, help: 'A bot holds your corner. Show yourself for an instant so it shoots and misses, then peek right after its shot and kill it.' },
  transfer: { name: 'Spray transfer', reps: 10, help: 'Hold Mouse1 and kill all three without letting go.' },
  dodge: { name: 'Headshot the dodger', reps: 12, help: 'It dodges your crosshair. One bullet: headshot it before the time runs out.' },
  evade: { name: 'Dodge bullets', reps: 10, help: 'It follows your head and shoots whenever it is on you. You can\'t shoot: strafe, change direction, crouch and jump until the time runs out.' },
  duel: { name: 'Peek duel', reps: 12, help: 'It comes out from behind a wall or a box, dodges and shoots at your head. Headshot it first: unlimited bullets, one shot a second.' },
};

const START = [0, -1000];
const WALL_AT = [-400, -600], WALL_AWAY = [-950, 1250];
const COVER = [-200, -780];           // peek drill: your spot behind the peek wall's east end (x -100)
const PEEK = [-40, -780];             // ...and where you're out in the open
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
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '—';
const avg = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const PART = { head: 'head', chest: 'chest', stomach: 'stomach', pelvis: 'pelvis', shoulderL: 'arm', shoulderR: 'arm', shins: 'leg', feet: 'leg' };
const partName = (g) => PART[g] || g || 'body';

function loadBest() { try { return JSON.parse(localStorage.getItem('drillBest') || '{}'); } catch { return {}; } }
function saveBest(all) { try { localStorage.setItem('drillBest', JSON.stringify(all)); } catch { /* private mode */ } }

// the Drill arena's movable walls: the counter-strafe lane's invisible walls, and the duel's two walls with a gap
export function setWalls(g, { lane = false, gap = false } = {}) {
  for (const k of ['laneMarkW', 'laneMarkE']) { const m = g.mapGroup?.userData.movable[k]; if (m) m.mesh.visible = lane; }
  moveBox(g.mapGroup, 'gapWallL', ...(gap ? [-714, -700] : [-714, -4000]));
  moveBox(g.mapGroup, 'gapWallR', ...(gap ? [714, -700] : [714, -4000]));
  if (!gap) { moveBox(g.mapGroup, 'duelBoxL', 0, -4200); moveBox(g.mapGroup, 'duelBoxR', 0, -4300); } // placed by duelSpot
  moveBox(g.mapGroup, 'laneW', ...(lane ? [-224, -1000] : [1200, 1200]));
  moveBox(g.mapGroup, 'laneE', ...(lane ? [224, -1000] : [1200, 1200]));
  moveBox(g.mapGroup, 'laneS', ...(lane ? [0, -1124] : [1200, 1200]));
  moveBox(g.mapGroup, 'laneN', ...(lane ? [0, -876] : [1200, 1200]));
}

export class Drill {
  // opts (the Full drill, fulldrill.js): reps (Infinity: no end of set), limit (s per rep), level() / params() /
  // levelName() (difficulty ramps), stay (dodge: you keep your place from bot to bot), multi (dodge: misses don't end the rep), lane / gap (walls), quiet, startGap
  constructor(game, kind, opts = {}) {
    this.game = game; this.kind = kind; this.info = DRILL_INFO[kind]; this.opts = opts;
    this.reps = opts.reps ?? (kind === 'dodge' || kind === 'duel' ? Math.max(5, +game.settings.drillReps || 20) : kind === 'evade' ? Math.max(3, +game.settings.evadeReps || 10) : this.info.reps);
    this.set = []; this.recent = []; this.setNo = 1; this.streak = 0;
    this.best = loadBest()[kind] || { streak: 0, set: 0 };
    this.hist = [];
    this.bots = [];
    const g = game;
    moveBox(g.mapGroup, 'peekWall', ...(kind === 'peek' ? WALL_AT : WALL_AWAY));
    // counter-strafe: shut the lane with invisible walls on the yellow lines (bullets go through); parked otherwise
    setWalls(g, { lane: opts.lane ?? kind === 'strafe', gap: opts.gap ?? kind === 'duel' });
    g.lockMove = false;
    if (kind === 'strafe') this.mk(0x7a8cff, true);
    if (kind === 'transfer') for (let i = 0; i < 3; i++) this.mk(0x7a8cff, true);
    if (kind === 'peek') this.mk(0x3d7fe0, false, 'rifle2').stand = true;
    if (kind === 'evade') {
      // it stands still (always accurate) and aims at your head
      const b = this.mk(0xc04040, false);
      b.drillMove = () => ({ wx: 0, wz: 0, speed: 0 });
      b.lab = { intent: 'head', forcePart: opts.botAim || 'head', ...(opts.botFire ? { fire: opts.botFire } : {}) }; // opts.botAim: part it aims at; opts.botFire: { len, pause } forces its bursts
    }
    if (kind === 'dodge' || kind === 'duel') {
      const b = this.mk(0xd9822b, kind === 'dodge');
      b.drillMove = (bot, now) => this.dodgeMove(bot, now);
      // duel: short bursts at your neck while it's accurate (stopped or crouched to shoot); the recoil climbs into the head
      if (kind === 'duel') b.lab = { intent: 'head', forcePart: 'neck', fire: { len: [2, 4], pause: 0.12 } };
    }
    const p = g.player;
    if (kind === 'peek') p.spawn(...COVER, 150); else p.spawn(...START, 180);
    this.phase = 'gap'; this.until = g.now + (opts.startGap ?? 2.5); this.rep = null;
    if (!opts.quiet) { g.brief({ ...BRIEFS[kind], info: this.usesLevel() ? `${this.levelName()} bot` : '' }); if (!g.headless) this.until = g.now; }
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
  level() {
    if (this.opts.level) return this.opts.level();
    const pr = this.game.settings.botPreset;
    return LEVELS[pr === 'hardpro' ? (this.game.duelLevel || 'hard') : pr] || LEVELS.hard;
  }
  levelName() {
    if (this.opts.levelName) return this.opts.levelName();
    const pr = this.game.settings.botPreset;
    const k = pr === 'hardpro' ? (this.game.duelLevel || 'hard') : pr;   // Hard / Pro: whichever the last duel round left
    return { easy: 'Easy', medium: 'Medium', hard: 'Hard', pro: 'Pro', custom: 'Custom' }[k] || 'Hard';
  }
  usesLevel() { return this.kind === 'peek' || this.kind === 'dodge' || this.kind === 'duel' || this.kind === 'evade'; }

  // ---------------------------------------------------------------- per tick
  tick() {
    const g = this.game, now = g.now, p = g.player;
    this.hist.push([now, p.yaw, p.pitch]);
    if (this.hist.length > 80) this.hist.shift();
    if (this.phase === 'gap') { if (now >= this.until) this.startRep(); return; }
    if (this.phase !== 'live') return;
    if (this.kind === 'strafe') this.strafeTick(now);
    else if (this.kind === 'transfer') this.transferTick(now);
    else if (this.kind === 'peek') this.peekTick(now);
    else if (this.kind === 'evade') this.evadeTick(now);
    else this.dodgeTick(now);
  }

  startRep() {
    const g = this.game, now = g.now, p = g.player;
    g.setCenter('', '');
    this.phase = 'live';
    if (this.set.length >= this.reps) { this.set = []; this.setNo++; }
    const P = { ...(this.opts.params ? this.opts.params() : this.game.botParams()) };
    if (this.kind === 'strafe') {
      this.rep = { state: 'move', movingSince: null, popAt: null };
    } else if (this.kind === 'transfer') {
      this.fillMag();
      const eye = p.eyePos(), cx = rnd(-250, 250), z0 = START[1] + rnd(430, 700), sp = rnd(80, 170);
      const shape = ['line', 'stagger', 'diag'][Math.floor(Math.random() * 3)], dir = Math.random() < 0.5 ? -1 : 1;
      this.bots.forEach((b, i) => {
        const x = cx + (i - 1) * sp;
        const z = z0 + (shape === 'stagger' ? (i % 2 ? 90 : -40) : shape === 'diag' ? dir * (i - 1) * 110 : 0);
        b.spawn(x, z, 'hold', { lookAt: eye }); b.stand = true; b.helmet = true;
      });
      this.rep = { t0: now, first: null, kills: 0, shots: 0, sprays: 0, lastShot: -9 };
    } else if (this.kind === 'peek') {
      p.spawn(...COVER, 150);
      const b = this.bots[0], w = g.world;
      b.p = P;
      const eyeAt = (x, z) => new THREE.Vector3(x, w.groundHeight(x, z) + 64, z);
      let spot = null;
      for (let i = 0; i < 60 && !spot; i++) {
        const x = rnd(-80, 320), z = rnd(-220, 260), e = eyeAt(x, z);
        if (w.los(e, eyeAt(...COVER)) || w.los(e, eyeAt(COVER[0] + 40, COVER[1]))) continue; // must not see you in cover
        if (!w.los(e, eyeAt(...PEEK))) continue;                                              // must see you out
        spot = [x, z];
      }
      spot ||= [-40, 250];
      b.spawn(...spot, 'hold', { lookAt: eyeAt(PEEK[0] - 50, PEEK[1]) }); b.stand = true; b.helmet = true;
      p.yaw = anglesTo(p.eyePos(), b.eyePos()).yaw; p.pitch = 0;
      this.rep = { t0: now, baits: 0, lastBait: -9, hitsTaken: 0, lastShot: -9 };
    } else if (this.kind === 'evade') {
      p.spawn(...START, 180);
      const b = this.bots[0], d = rnd(450, 750), x = START[0] + rnd(-250, 250), z = START[1] + d;
      b.p = { ...P, counterStrafe: true };
      b.spawn(x, z, 'hold', { lookAt: p.eyePos() }); b.helmet = true;
      b.holdFireUntil = now + 0.8; // a moment to get moving
      this.rep = { t0: now, limit: this.opts.limit ?? (+this.game.settings.surviveTime || 6), shots: [], lastFlip: -9, latSign: 0, moves: {} };
    } else {
      if (!this.opts.stay) p.spawn(...START, 180);
      const L = this.lvl = this.level(), b = this.bots[0];
      b.p = { ...P, counterStrafe: true }; // it only shoots when accurate, whatever the level
      if (!this.opts.stay) this.fillMag();
      const r = this.rep = { t0: now, limit: this.opts.limit ?? (+this.game.settings.drillTime || 4), ticks: 0, on: 0, firstOn: null, lastFlip: -9, latSign: 0, prev: [], mistakes: [] };
      // duel: unlimited bullets, but one shot a second (onShot holds the trigger back)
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
    this.streak = ok ? this.streak + 1 : 0;
    const all = loadBest(), best = all[this.kind] || { streak: 0, set: 0 };
    if (this.streak > best.streak) best.streak = this.streak;
    this.hideAll();
    if (!g.headless && !this.opts.silent) { if (ok) g.sound.kill(); else g.sound._beep?.(200, 0.2, 0.18, 'triangle'); }
    this.phase = 'gap';
    if (this.set.length >= this.reps) {
      const n = this.set.filter(x => x.ok).length, score = Math.round(100 * n / this.set.length);
      if (score > best.set) best.set = score;
      g.setCenter(`Set ${this.setNo}: ${n} / ${this.set.length}`, this.summary(this.set), score >= 70 ? '#7dff9a' : '#fff');
      this.until = g.now + 4.5;
    } else {
      if (this.opts.quiet && (ok || this.opts.silent)) g.setCenter('', ''); // the Full drill: points pop instead
      else g.setCenter(ok ? '✓' : '✗', label, ok ? '#7dff9a' : '#ff7070');
      this.until = g.now + (this.kind === 'peek' ? 1.6 : 1.0);
    }
    this.best = best; all[this.kind] = best; saveBest(all);
    this.rep = null;
    if (this.set.length >= this.reps && (this.kind === 'dodge' || this.kind === 'duel')) this.endSet();
    else if (this.set.length >= this.reps && this.kind === 'evade') this.endEvade();
  }

  // ---------------------------------------------------------------- counter-strafe
  strafeTick(now) {
    const r = this.rep, p = this.game.player, b = p.body, max = p.weapon.def.maxSpeed;
    if (r.state === 'move') {
      const moving = b.onGround && b.speed2d > 0.7 * max;
      if (!moving) { r.movingSince = null; r.popAt = null; return; }
      r.movingSince ??= now;
      if (r.popAt == null && now - r.movingSince > 0.15) r.popAt = now + rnd(0.15, 1.0);
      if (r.popAt != null && now >= r.popAt) this.popTarget(now);
    } else if (r.state === 'up') {
      if (r.accurateAt == null && p.weapon.isAccurate(b)) r.accurateAt = now;
      if (now - r.t0 > 1.0) this.finish(false, 'too slow (1 s)', { acc: false });
    }
  }

  popTarget(now) {
    const g = this.game, p = g.player, eye = p.eyePos(), b = this.bots[0];
    for (let i = 0; i < 20; i++) {
      const yaw = p.yaw + (Math.random() < 0.5 ? -1 : 1) * rnd(2, 20), dist = rnd(550, 1000);
      const x = eye.x - Math.sin(yaw * D2R) * dist, z = eye.z - Math.cos(yaw * D2R) * dist;
      if (Math.abs(x) > 1150 || z < -750 || z > 1150) continue;
      b.lab = Math.random() < 0.2 ? { crouch: true } : null;
      b.spawn(x, z, 'hold', { lookAt: eye }); b.stand = true;
      this.rep = { state: 'up', t0: now, speed0: p.body.speed2d, accurateAt: p.weapon.isAccurate(p.body) ? now : null };
      if (!g.headless) g.sound.roundStart();
      return;
    }
  }

  // ---------------------------------------------------------------- spray transfer
  transferTick(now) {
    const r = this.rep, w = this.game.player.weapon;
    if (now - r.t0 > 6) this.finish(false, `${r.kills} / 3 in 6 s`, { kills: r.kills });
    else if (r.first !== null && w.ammo === 0 && r.kills < 3) this.finish(false, `${r.kills} / 3, magazine empty`, { kills: r.kills });
  }

  // ---------------------------------------------------------------- jiggle / shoulder peek
  peekTick(now) {
    const r = this.rep, p = this.game.player;
    if (!p.alive) this.finish(false, `it killed you${r.baits ? ` (after ${r.baits} baited shot${r.baits > 1 ? 's' : ''})` : ''}`, { baits: r.baits });
    else if (now - r.t0 > 15) this.finish(false, 'timeout (15 s)', { baits: r.baits });
  }

  // ---------------------------------------------------------------- survive (you dodge, it aims)
  evadeTick(now) {
    const r = this.rep, p = this.game.player, b = this.bots[0];
    b.preaimPoint.copy(p.eyePos()); b.preaimOff = { y: 0, p: 0 };
    // your sideways speed as it sees you: when you change direction
    const ay = anglesTo(b.eyePos(), p.eyePos()).yaw * D2R, lat = p.body.vel.x * Math.cos(ay) - p.body.vel.z * Math.sin(ay);
    const sg = Math.abs(lat) > 60 ? Math.sign(lat) : 0;
    if (sg && r.latSign && sg !== r.latSign) r.lastFlip = now;
    if (sg) r.latSign = sg;
    const st = this.youState(now); r.moves[st] = (r.moves[st] || 0) + 1;
    const t = now - r.t0, hits = r.shots.filter(x => x.part), extra = { t, shots: r.shots, moves: r.moves };
    if (!p.alive) {
      const last = hits.at(-1)?.part;
      this.finish(false, `dead after ${t.toFixed(1)} s${last ? ` (${last === 'head' ? 'headshot' : partName(last)})` : ''} · it fired ${r.shots.length}, hit ${hits.length}`, { ...extra, died: true, part: last });
    } else if (t >= r.limit) this.finish(true, `survived ${r.limit} s · it fired ${r.shots.length}, hit ${hits.length}`, extra);
  }
  // what you're doing right now, for its shots: in the air, crouched, slow (< 80 u/s: an easy target), just changed
  // direction (< 0.2 s ago), or strafing
  youState(now) {
    const b = this.game.player.body;
    if (!b.onGround) return 'air';
    if (b.duck > 0.5) return 'crouch';
    if (b.speed2d < 80) return 'still';
    if (now - this.rep.lastFlip < 0.2) return 'turn';
    return 'strafe';
  }
  endEvade() {
    const g = this.game, set = this.set;
    this.phase = 'done';
    const rec = { version: 1, kind: 'evade', date: new Date().toISOString(), level: this.levelName(), limit: +g.settings.surviveTime || 6, reps: set };
    let hist = []; try { hist = JSON.parse(localStorage.getItem('evadeHist') || '[]'); } catch { /* ignore */ }
    hist.unshift(rec); hist.length = Math.min(hist.length, 30);
    try { localStorage.setItem('evadeHist', JSON.stringify(hist)); } catch { /* private mode */ }
    if (!g.headless) {
      const n = (+localStorage.getItem('evadeN') || 0) + 1; localStorage.setItem('evadeN', n);
      fetch('/demo', { method: 'POST', headers: { 'X-Demo': `evade/r${String(n).padStart(3, '0')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(rec) }).catch(() => {});
    }
    const ok = set.filter(r => r.ok).length;
    g.setCenter(`Survived: ${ok} / ${set.length}`, 'Your results are in the menu (Esc). Play to go again.', ok / set.length >= 0.7 ? '#7dff9a' : '#fff');
    showEvadeReport();
    if (!g.headless && document.pointerLockElement) document.exitPointerLock();
  }

  // ---------------------------------------------------------------- dodging bot
  dodgeTick(now) {
    const r = this.rep, p = this.game.player, b = this.bots[0];
    b.preaimPoint.copy(p.eyePos()); b.preaimOff = { y: 0, p: 0 };
    if (this.kind === 'duel' && p.weapon.ammo < 5) { if (p.weapon.reloading) p.weapon.reloadEnd = 0; p.weapon.ammo = p.weapon.def.mag; } // never empty
    if (r.missedAt != null) {
      // you're out of bullets: it kills you, or you survive its punishment for 3 s (still a ✗)
      if (!p.alive) this.finish(false, `${r.missLabel} · it killed you`, { ...r.missRec, died: true });
      else if (now - r.missedAt > 3) this.finish(false, `${r.missLabel} · it let you live`, r.missRec);
      return;
    }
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

  // end of a Headshot the dodger / Peek duel set: save it, show the results in the menu
  endSet() {
    const g = this.game, set = this.set;
    this.phase = 'done';
    const rec = { version: DODGE_VERSION, kind: this.kind, date: new Date().toISOString(), sens: g.settings.sens, level: this.levelName(), limit: +g.settings.drillTime || 4, sum: dodgeSummary(set), reps: set };
    const hist = loadDodge(); (hist[this.kind] ||= []).unshift(rec); hist[this.kind].length = Math.min(hist[this.kind].length, 30);
    saveDodge(hist);
    if (!g.headless) {
      const n = (+localStorage.getItem('dodgeN') || 0) + 1; localStorage.setItem('dodgeN', n);
      fetch('/demo', { method: 'POST', headers: { 'X-Demo': `dodge/r${String(n).padStart(3, '0')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(rec) }).catch(() => {});
    }
    const sm = rec.sum;
    g.setCenter(`Headshots: ${sm.hs} / ${sm.n}`, 'Your results are in the menu (Esc). Play to go again.', sm.hs / sm.n >= 0.7 ? '#7dff9a' : '#fff');
    showDodgeReport(this.kind);
    if (!g.headless && document.pointerLockElement) document.exitPointerLock();
  }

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
    const p = this.game.player, b = bot.body, d = bot.dz, L = this.lvl || this.level();
    if (!d || this.phase !== 'live') return { wx: 0, wz: 0, speed: 0 };
    if (d.punish && d.peekAt != null) d.peekAt = null;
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
    if (off < 4 && !d.dodged && !d.punish && Math.random() < (L.mistake ?? 0)) {
      // a mistake: it freezes next to your crosshair, or reacts late and runs on through it. A short window
      d.dodged = true;
      const kind = Math.random() < 0.5 ? 'freeze' : 'late';
      d.stop = kind === 'freeze';
      d.until = now + (kind === 'freeze' ? rnd(0.22, 0.38) : rnd(0.22, 0.35));
      this.rep?.mistakes?.push({ kind, t0: now, t1: d.until });
    } else if (off < 4 && !d.dodged && !d.punish) {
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
      const shoot = open || (this.kind === 'duel' && now >= (bot.holdFireUntil ?? 0) && bot.seenAt !== null && (d.punish || Math.random() < L.stopToShoot));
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
    if (this.kind === 'strafe') {
      if (this.phase !== 'live' || r?.state !== 'up') return true;
      const t = now - r.t0, part = mine ? hit.group : null, stop = r.accurateAt != null ? r.accurateAt - r.t0 : null;
      const ok = info.accurate && !!part;
      const label = !info.accurate ? `moving shot (${Math.round(info.speed)} u/s) · ${ms(t)}`
        : `${part ? (part === 'head' ? 'headshot' : partName(part) + ' hit') : 'missed'} · ${ms(t)} · accurate after ${ms(stop)}`;
      this.finish(ok, label, { t, acc: info.accurate, part, stop });
      return true;
    }
    if (this.kind === 'transfer') {
      if (this.phase !== 'live') return true;
      r.shots++;
      if (now - r.lastShot > this.game.player.weapon.def.fireInterval * 1.8) r.sprays++;
      r.lastShot = now; r.first ??= now;
      return false;
    }
    if (this.kind === 'peek') { if (r) r.lastShot = now; return false; }
    if (this.kind === 'evade') return true; // survive: no shooting
    // dodge: one bullet. duel: three
    if (this.phase !== 'live' || r.missedAt != null) return true;   // after your last bullet nothing else counts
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
    if (this.kind === 'duel') this.game.player.weapon.nextFire = now + (this.opts.fireGap ? this.opts.fireGap() : DUEL_FIRE_GAP); // next shot in a second at the earliest
    if (!ok && (this.kind === 'duel' || this.opts.multi)) {
      // a miss: the rep goes on (duel: your next shot comes a second later; multi: misses never end the rep)
      r.prev.push({ ...rec, ok: false }); r.lastMiss = label;
      return true;
    }
    if (ok) { this.finish(true, label + (r.prev.length ? ` (bullet ${r.prev.length + 1})` : ''), { ...rec, prev: r.prev }); return true; }
    if (this.kind === 'duel') {
      // duel: you missed your last bullet and you're out. The rep isn't over: it comes for you (dodgeTick ends it)
      r.left = 0;
      r.missedAt = now; r.missLabel = `${r.prev.length + 1} misses · last: ${label}`; r.missRec = { ...rec, prev: r.prev };
      this.game.player.weapon.ammo = 0;
      const b = this.bots[0];
      if (b.dz) {
        const d = b.dz; d.punish = true; d.opened = false;
        if (r.hidden) { d.peekAt = null; d.stop = false; d.until = now + 0.7; } // shot before its peek: it comes out
      }
      b.holdFireUntil = Math.min(b.holdFireUntil ?? now, now + 0.15);
      r.hidden = false;
      return true;
    }
    this.finish(ok, label, rec);
    return true;
  }

  onKill(bot) {
    const r = this.rep, now = this.game.now, p = this.game.player;
    if (this.phase !== 'live' || !r) return;
    if (this.kind === 'transfer') {
      r.kills++;
      if (r.kills < 3) return;
      const t = now - r.first, one = r.sprays === 1;
      this.finish(one, one ? `3 kills in one spray · ${t.toFixed(2)} s · ${r.shots} bullets` : `3 kills but ${r.sprays} sprays · ${t.toFixed(2)} s`, { t, shots: r.shots, sprays: r.sprays });
    } else if (this.kind === 'peek') {
      const dt = now - r.lastBait, punish = r.baits > 0 && dt < 0.6, dmg = 100 - p.health;
      const label = (punish ? `punished its shot (${ms(dt)} after it)` : r.baits ? `killed it (${r.baits} baited)` : 'killed it, no bait') + (dmg ? ` · took ${dmg}` : ' · no damage');
      this.finish(true, label, { punish, baits: r.baits, dmg });
    }
  }

  // a bot of the drill fired (peek: a shot that misses you while you're only peeking, not shooting, is a baited
  // shot)
  onBotShot(bot, hit) {
    const r = this.rep, now = this.game.now;
    if (this.kind === 'evade' && this.phase === 'live' && r) {
      const p = this.game.player;
      r.shots.push({ t: now - r.t0, part: hit.player ? hit.group : null, you: this.youState(now), sp: Math.round(p.body.speed2d) });
      return;
    }
    if (this.kind !== 'peek' || this.phase !== 'live' || !r) return;
    if (hit.player) r.hitsTaken++;
    else if (now - r.lastShot > 0.4) { r.baits++; r.lastBait = now; }
  }

  // ---------------------------------------------------------------- results
  summary(set) {
    const ok = set.filter(r => r.ok);
    if (this.kind === 'strafe') {
      const acc = set.filter(r => r.acc), hits = set.filter(r => r.part), heads = set.filter(r => r.part === 'head');
      return `accurate ${pct(acc.length, set.length)} · hit ${pct(hits.length, set.length)} · headshots ${pct(heads.length, set.length)} · shot after ${ms(avg(ok.map(r => r.t)))} · accurate after ${ms(avg(set.filter(r => r.stop != null).map(r => r.stop)))}`;
    }
    if (this.kind === 'transfer') return `one-spray ${pct(ok.length, set.length)} · ${avg(ok.map(r => r.t))?.toFixed(2) ?? '—'} s · ${Math.round(avg(ok.map(r => r.shots)) ?? 0)} bullets`;
    if (this.kind === 'evade') {
      const shots = set.flatMap(r => r.shots || []), dead = set.filter(r => !r.ok);
      return `survived ${pct(ok.length, set.length)} · dead after ${avg(dead.map(r => r.t))?.toFixed(1) ?? '—'} s on average · its hit rate ${pct(shots.filter(x => x.part).length, shots.length)}`;
    }
    if (this.kind === 'peek') return `won ${pct(ok.length, set.length)} · punished ${set.filter(r => r.punish).length} · baited shots ${avg(set.map(r => r.baits || 0))?.toFixed(1)} a rep · damage taken ${Math.round(avg(ok.map(r => r.dmg)) ?? 0)}`;
    return `headshots ${pct(ok.length, set.length)} · in ${ms(avg(ok.map(r => r.t)))} · missed ${set.filter(r => !r.ok && r.t != null && !r.part).length} · body ${set.filter(r => r.part && r.part !== 'head').length} · timeouts / deaths ${set.filter(r => r.t == null).length}`;
  }

  hud() {
    const g = this.game, now = g.now, r = this.rep, set = this.set, n = set.length, ok = set.filter(x => x.ok).length;
    const lvl = this.usesLevel() ? ` · ${this.levelName()} bot` : '';
    let live = '';
    if (this.phase === 'live' && r) {
      if (this.kind === 'strafe') live = r.state === 'move' ? '<b>Strafe A / D</b>: a target pops up once you\'re at full speed' : '<b>Stop and tap it!</b>';
      else if (this.kind === 'transfer') live = `Kills <b>${r.kills} / 3</b> · bullets ${r.shots}${r.sprays > 1 ? ' · <span class="no">you let go</span>' : ''}`;
      else if (this.kind === 'evade') {
        const left = Math.max(0, r.limit - (now - r.t0)), w = Math.round(120 * left / r.limit), hits = r.shots.filter(x => x.part).length;
        live = `Stay alive · <span style="display:inline-block;width:120px;height:8px;background:#333;vertical-align:middle"><span style="display:block;height:8px;width:${w}px;background:#7dff9a"></span></span> ${left.toFixed(1)} s · its shots ${r.shots.length} · hits on you ${hits} · health ${Math.max(0, Math.ceil(g.player.health))}`;
      }
      else if (this.kind === 'peek') live = `Baited shots <b>${r.baits}</b> · health ${Math.max(0, Math.ceil(g.player.health))}`;
      else if (r.missedAt != null) live = '<span class="no"><b>Out of bullets.</b> It\'s coming for you.</span>';
      else if (this.kind === 'duel' && !r.hidden && g.player.weapon.nextFire > now) live = `<b>Next shot in ${(g.player.weapon.nextFire - now).toFixed(1)} s</b>${r.lastMiss ? ` · <span class="no">${r.lastMiss}</span>` : ''}`;
      else if (r.hidden) live = 'It\'s hiding: get ready for its peek…';
      else {
        const left = Math.max(0, r.limit - (now - r.t0)), w = Math.round(120 * left / r.limit);
        live = `One bullet · <span style="display:inline-block;width:120px;height:8px;background:#333;vertical-align:middle"><span style="display:block;height:8px;width:${w}px;background:${left < 1 ? '#ff6b6b' : '#7fb2ff'}"></span></span> ${left.toFixed(1)} s`;
      }
    }
    return {
      score: this.info.name,
      timer: `Set ${this.setNo} · rep ${Math.min(n + (this.phase === 'live' ? 1 : 0), this.reps)} / ${this.reps}${lvl}`,
      drill: `<h4>${this.info.name}</h4>
        <div class="k">${BRIEFS[this.kind].goal}</div>
        <div style="margin-top:4px">${live}</div>
        <div><span class="k">This set:</span> <b>${ok} / ${n}</b> · <span class="k">streak</span> <b>${this.streak}</b> · <span class="k">best streak</span> ${this.best.streak}${this.best.set ? ` · <span class="k">best set</span> ${this.best.set}%` : ''}</div>
        ${n ? `<div class="k">${this.summary(set)}</div>` : ''}
        <div style="margin-top:6px">${this.recent.map(x => `<div class="${x.ok ? 'ok' : 'no'}">${x.ok ? '✓' : '✗'} ${x.label}</div>`).join('')}</div>`,
    };
  }
}

// ---------------------------------------------------------------- Headshot the dodger / Peek duel results (menu)
const DODGE_VERSION = 1;
const DUEL_FIRE_GAP = 1.0;   // Peek duel: one shot a second, unlimited bullets
// every bullet of the set: the misses before the last one (rep.prev), then the rep's last shot
const shotsOf = (set) => set.flatMap(r => [...(r.prev || []), ...(r.t == null ? [] : [r])]);
function loadDodge() { try { const h = JSON.parse(localStorage.getItem('dodgeHist') || '{}'); return h && typeof h === 'object' ? h : {}; } catch { return {}; } }
function saveDodge(h) { try { localStorage.setItem('dodgeHist', JSON.stringify(h)); } catch { /* private mode */ } }
const med = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };

export function dodgeSummary(set) {
  const fired = shotsOf(set), miss = fired.filter(r => !r.ok), kills = set.filter(r => r.ok);
  return {
    n: set.length, hs: kills.length, fired: fired.length, perKill: avg(kills.map(r => 1 + (r.prev?.length || 0))),
    t: avg(set.filter(r => r.ok).map(r => r.t)), err: med(fired.map(r => Math.hypot(r.ex ?? 0, r.ey ?? 0))),
    body: miss.filter(r => r.part).length, missed: miss.filter(r => !r.part).length,
    timeouts: set.filter(r => r.t == null && !r.died).length, deaths: set.filter(r => r.died).length,
    moving: fired.filter(r => !r.acc).length,
  };
}

// what the bot was doing when you shot
const STATES = [
  ['stopped', 'it was stopped', r => r.speed < 60],
  ['turn', 'it had just turned around (< 0.25 s)', r => r.speed >= 60 && r.turn < 0.25],
  ['moving', 'it was strafing', r => r.speed >= 60 && r.turn >= 0.25],
  ['crouch', 'it was crouching', r => r.duck > 0.3],
];

function findings(set) {
  const out = [], fired = shotsOf(set), miss = fired.filter(r => !r.ok);
  const behind = miss.filter(r => r.along != null && r.along < -0.5).length, ahead = miss.filter(r => r.along != null && r.along > 0.5).length;
  const above = miss.filter(r => r.ey > 0.5), below = miss.filter(r => r.ey < -0.5).length;
  if (behind >= 2 && behind >= 2 * ahead) out.push(`<b>${behind} of ${miss.length} misses were behind the head</b>: you shot while your crosshair was still catching up with it. Shoot once you're on it (or a touch ahead), not on the way there.`);
  else if (ahead >= 2 && ahead >= 2 * behind) out.push(`<b>${ahead} of ${miss.length} misses were ahead of the head</b>: you over-led it, or it turned around and your shot went where it would have been. Lead less; let it come to your crosshair.`);
  else if (behind + ahead >= 3) out.push(`Misses both behind (${behind}) and ahead (${ahead}) of the head: no single habit, it's the timing of its turns.`);
  if (above.length >= 2 && above.length > below) {
    const ducked = above.filter(r => r.duck > 0.3).length;
    out.push(`<b>${above.length} misses above the head</b>${ducked ? ` (${ducked} while it was crouching: follow it down)` : ''}.`);
  } else if (below >= 2) out.push(`<b>${below} misses below the head</b>: your crosshair sits too low. Keep it at head height.`);
  const to = set.filter(r => r.t == null && !r.died);
  if (to.length >= 2) {
    const on = avg(to.map(r => r.on || 0));
    out.push(on > 0.12 ? `<b>${to.length} timeouts</b>, yet you were on its head ${Math.round(on * 100)}% of those reps: you had chances and held fire. Trust the shot when you're on it.`
      : `<b>${to.length} timeouts</b>: you rarely got onto its head in those reps (${Math.round(on * 100)}% of the time). Tracking, not the trigger, is the problem there.`);
  }
  const mv = fired.filter(r => !r.acc).length;
  if (mv) out.push(`${mv} shot${mv > 1 ? 's' : ''} while you were moving (inaccurate): stand still to shoot.`);
  for (const [, lab, f] of STATES) {
    const g = fired.filter(f); if (g.length < 3) continue;
    const rate = g.filter(r => r.ok).length / g.length, all = fired.length ? fired.filter(r => r.ok).length / fired.length : 0;
    if (rate < all - 0.25) out.push(`Weak spot: when ${lab}, only ${g.filter(r => r.ok).length} of ${g.length} shots were headshots.`);
  }
  const nm = set.reduce((a, r) => a + (r.mistakes || 0), 0), inWin = fired.filter(r => r.window);
  if (nm >= 3) {
    const hsW = inWin.filter(r => r.ok).length;
    out.push(inWin.length / nm < 0.4
      ? `<b>It made ${nm} mistakes</b> (froze or ran on through your crosshair) and you shot during only ${inWin.length} of them (${hsW} headshot${hsW === 1 ? '' : 's'}). Those are the moments to punish: watch for them.`
      : `<b>You shot during ${inWin.length} of its ${nm} mistakes</b>: ${hsW} headshot${hsW === 1 ? '' : 's'}${inWin.length ? `, ${ms(med(inWin.map(r => r.react)))} after the mistake started` : ''}.`);
  }
  if (!out.length) out.push('No clear pattern in your misses this set.');
  return out;
}

// your shots around its head, turned so that it was moving to the right: left = behind it, right = ahead of it
function shotMap(set) {
  const S = 220, c = S / 2, k = 40, lim = 2.6;
  const dots = shotsOf(set).filter(r => r.ex != null).map(r => {
    const x = Math.max(-lim, Math.min(lim, r.along ?? r.ex)), y = Math.max(-lim, Math.min(lim, r.ey));
    const col = r.ok ? '#6fcf6f' : r.part ? '#f0a63a' : '#ff6b6b';
    return `<circle cx="${(c + x * k).toFixed(1)}" cy="${(c - y * k).toFixed(1)}" r="4" ${r.along == null ? `fill="none" stroke="${col}" stroke-width="1.5"` : `fill="${col}"`}/>`;
  }).join('');
  return `<svg viewBox="0 0 ${S} ${S}" width="${S}" height="${S}" style="flex:none;background:#151515;border-radius:4px">
    <line x1="0" x2="${S}" y1="${c}" y2="${c}" stroke="#333"/><line y1="0" y2="${S}" x1="${c}" x2="${c}" stroke="#333"/>
    <circle cx="${c}" cy="${c}" r="${k / 2}" fill="none" stroke="#888"/><circle cx="${c}" cy="${c}" r="${k * 1.5}" fill="none" stroke="#333" stroke-dasharray="2 3"/>
    <g fill="#888" font-size="10"><text x="4" y="${c - 4}">behind</text><text x="${S - 4}" y="${c - 4}" text-anchor="end">ahead</text><text x="${c + 4}" y="12">above</text><text x="${c + 4}" y="${S - 5}">below</text></g>
    ${dots}</svg>`;
}

export function showDodgeReport(kind) {
  const el = document.getElementById('dodge-report');
  if (!el) return;
  const hist = (loadDodge()[kind] || []).filter(h => h.version === DODGE_VERSION);
  if (!hist.length) { el.innerHTML = '<p class="note">No results yet: play a set.</p>'; return; }
  const h = hist[0], s = h.sum, set = h.reps, fired = shotsOf(set);
  const box = (v, lab) => `<div><b>${v}</b><span class="k">${lab}</span></div>`;
  const row = (lab, g) => g.length ? `<tr><td>${lab}</td><td>${g.length}</td><td>${g.filter(r => r.ok).length} <span class="k">(${pct(g.filter(r => r.ok).length, g.length)})</span></td></tr>` : '';
  const states = STATES.map(([, lab, f]) => row(lab, fired.filter(f))).join('')
    + row('it had made a mistake (froze / ran late)', fired.filter(r => r.window)) + row('no mistake: it was dodging you', fired.filter(r => !r.window));
  // compare sensitivities over the saved sets
  const bySens = new Map();
  for (const x of hist) { const k = (+x.sens).toFixed(2); const a = bySens.get(k) || { sets: 0, hs: 0, n: 0, t: [], err: [] }; a.sets++; a.hs += x.sum.hs; a.n += x.sum.n; if (x.sum.t != null) a.t.push(x.sum.t); if (x.sum.err != null) a.err.push(x.sum.err); bySens.set(k, a); }
  const cmp = bySens.size > 1 ? `<h4 style="margin:10px 0 4px">By sensitivity (all your saved sets)</h4><table class="ac-t"><tr class="k"><td>Sensitivity</td><td>Sets</td><td>Headshots</td><td>Time to headshot</td><td>Typical miss</td></tr>
    ${[...bySens].sort((a, b) => a[0] - b[0]).map(([k, a]) => `<tr><td>${k}</td><td>${a.sets}</td><td>${a.hs} / ${a.n} <span class="k">(${pct(a.hs, a.n)})</span></td><td>${ms(avg(a.t))}</td><td>${avg(a.err)?.toFixed(1) ?? '—'} hw</td></tr>`).join('')}</table>
    <div class="k" style="font-size:12px">A few sets each are needed before the difference means much (a single set is noisy). Alternate them: 1.0, 0.75, 0.75, 1.0.</div>` : '';
  el.innerHTML = `<div class="ac-report"><div class="k">${new Date(h.date).toLocaleString()} · sensitivity ${(+h.sens).toFixed(2)} · ${h.level} bot · ${h.limit} s</div>
    <div class="ac-sum">${box(`${s.hs} / ${s.n}`, 'headshots')}${box(ms(s.t), 'time to headshot')}${box(s.err != null ? s.err.toFixed(1) : '—', 'typical miss (head-widths)')}${kind === 'duel' && s.perKill != null ? box(s.perKill.toFixed(1), 'shots per kill') : ''}${box(`${s.timeouts}${kind === 'duel' ? ` · ${s.deaths}` : ''}`, kind === 'duel' ? 'timeouts · deaths' : 'timeouts')}</div>
    <div style="display:flex;gap:12px;align-items:flex-start;margin:8px 0;flex-wrap:wrap">${shotMap(set)}
      <div style="flex:1;min-width:200px"><div class="ac-find">${findings(set).map(f => `<div>${f}</div>`).join('')}</div>
      <div class="k" style="margin-top:6px;font-size:12px">Map: where your crosshair was when you shot, around its head (circle = the head, dashed ring = 1.5 head-widths from it), turned so it was moving right. Green headshot, orange body, red miss; hollow = it was standing still.</div></div></div>
    ${states ? `<table class="ac-t"><tr class="k"><td>When you shot</td><td>Shots</td><td>Headshots</td></tr>${states}</table>` : ''}
    <table class="ac-t" style="margin-top:8px"><tr class="k"><td>Recent sets</td><td>Sens</td><td>Bot</td><td>Headshots</td><td>Time</td><td>Typical miss</td></tr>
    ${hist.slice(0, 8).map(x => `<tr><td>${new Date(x.date).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${(+x.sens).toFixed(2)}</td><td>${x.level}</td><td>${x.sum.hs} / ${x.sum.n}</td><td>${ms(x.sum.t)}</td><td>${x.sum.err?.toFixed(1) ?? '—'} hw</td></tr>`).join('')}</table>
    ${cmp}</div>`;
}

// ---------------------------------------------------------------- Dodge bullets results (menu)
const YOU = [
  ['strafe', 'strafing at speed'],
  ['turn', 'just changed direction (< 0.2 s)'],
  ['still', 'slow or stopped (< 80 u/s)'],
  ['crouch', 'crouching'],
  ['air', 'in the air'],
];
export function showEvadeReport() {
  const el = document.getElementById('evade-report');
  if (!el) return;
  let hist = []; try { hist = JSON.parse(localStorage.getItem('evadeHist') || '[]'); } catch { /* ignore */ }
  if (!hist.length) { el.innerHTML = '<p class="note">No results yet: play a set.</p>'; return; }
  const h = hist[0], set = h.reps, shots = set.flatMap(r => r.shots || []), hits = shots.filter(x => x.part);
  const ok = set.filter(r => r.ok), dead = set.filter(r => !r.ok);
  const ticks = {}; let all = 0;
  for (const r of set) for (const [k, v] of Object.entries(r.moves || {})) { ticks[k] = (ticks[k] || 0) + v; all += v; }
  const by = YOU.map(([k, lab]) => { const g = shots.filter(x => x.you === k); return { k, lab, n: g.length, hit: g.filter(x => x.part).length, head: g.filter(x => x.part === 'head').length, time: all ? (ticks[k] || 0) / all : 0 }; });
  const out = [], all5 = by.filter(x => x.n >= 5), rate = (x) => x.hit / x.n, overall = shots.length ? hits.length / shots.length : 0;
  if (all5.length >= 2) {
    const best = all5.reduce((a, x) => rate(x) < rate(a) ? x : a), worst = all5.reduce((a, x) => rate(x) > rate(a) ? x : a);
    if (rate(worst) - rate(best) > 0.15) out.push(`<b>It hits you most when you're ${worst.lab}</b> (${pct(worst.hit, worst.n)} of its shots) and least when you're ${best.lab} (${pct(best.hit, best.n)}).`);
  }
  const still = by.find(x => x.k === 'still');
  if (still.time > 0.2) out.push(`You spent <b>${Math.round(still.time * 100)}% of the time slow or stopped</b>: that's when it's easiest to hit. Keep moving.`);
  const air = by.find(x => x.k === 'air');
  if (air.n >= 3 && rate(air) > overall + 0.1) out.push(`Jumping doesn't save you: you land on a predictable path (${pct(air.hit, air.n)} of its shots in the air hit).`);
  const heads = hits.filter(x => x.part === 'head').length;
  if (dead.length) out.push(`${dead.length} death${dead.length > 1 ? 's' : ''}, ${heads} headshot${heads === 1 ? '' : 's'} taken; you died after ${avg(dead.map(r => r.t)).toFixed(1)} s on average.`);
  if (!out.length) out.push('No clear weak spot in your movement this set.');
  const box = (v, lab) => `<div><b>${v}</b><span class="k">${lab}</span></div>`;
  el.innerHTML = `<div class="ac-report"><div class="k">${new Date(h.date).toLocaleString()} · ${h.level} bot · survive ${h.limit} s</div>
    <div class="ac-sum">${box(`${ok.length} / ${set.length}`, 'survived')}${box(pct(hits.length, shots.length), 'its hit rate')}${box(shots.length ? (shots.length / set.length).toFixed(1) : '—', 'its shots a round')}${box(dead.length ? `${avg(dead.map(r => r.t)).toFixed(1)} s` : '—', 'time to die')}</div>
    <div class="ac-find" style="margin:8px 0">${out.map(f => `<div>${f}</div>`).join('')}</div>
    <table class="ac-t"><tr class="k"><td>When it shot, you were</td><td>Your time</td><td>Its shots</td><td>Hits</td><td>Headshots</td></tr>
    ${by.map(x => `<tr><td>${x.lab}</td><td>${Math.round(x.time * 100)}%</td><td>${x.n}</td><td>${x.hit} <span class="k">(${pct(x.hit, x.n)})</span></td><td>${x.head}</td></tr>`).join('')}</table>
    <table class="ac-t" style="margin-top:8px"><tr class="k"><td>Recent sets</td><td>Bot</td><td>Time</td><td>Survived</td><td>Its hit rate</td></tr>
    ${hist.slice(0, 8).map(x => { const sh = x.reps.flatMap(r => r.shots || []); return `<tr><td>${new Date(x.date).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${x.level}</td><td>${x.limit} s</td><td>${x.reps.filter(r => r.ok).length} / ${x.reps.length}</td><td>${pct(sh.filter(y => y.part).length, sh.length)}</td></tr>`; }).join('')}</table></div>`;
}
