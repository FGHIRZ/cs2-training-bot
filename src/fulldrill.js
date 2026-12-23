// Full drill (Exercises → Full drill): six steps in a row, each a few minutes, each getting harder as it goes.
//
//   A  Stop at the gap (stopring.js). A sphere inside a cylinder with one gap; you're on a ring around it. Strafe to
//      where the gap faces you, stop, shoot the sphere through it: one move, one stop, one bullet, or you do it again. Then the gap moves; it narrows as you go.
//   B  Shoot under fire. A bot tracks your head and shoots whenever it's on you; an alarm beeps faster and higher as
//      its crosshair closes on your head. The gun works as in a match (tap, burst or spray). Points: every
//      bullet fired while stopped that lands inside the circle around it. Die and you respawn, your combo gone. Always 1 minute.
//   C  Headshot the dodger. One bullet, headshot the dodging bot. It starts slow and clumsy (makes lots of mistakes)
//      and ends sharp.
//   D  Headshots on the beat. A ring closes on your crosshair at a rising tempo, with music on it (music.js): strafe, stop
//      and tap when it meets the green circle, and headshot an easy dodging bot with those taps. The beat never stops:
//      kill a bot and the next one appears in front of you, wherever you are.
//   E  Peek duel, adaptive. It peeks from anywhere, dodges and shoots back at your neck; the accurate tick is on. It
//      starts between Medium and Hard, gets harder each time you win and a bit easier each time you lose.
//   F  Burst control (sprayladder.js). Short sprays often, long ones rarely; always 2 minutes.
//
// Every step scores points on one scale, with a combo (score.js).
// Each step reuses the exercise engine (drills.js Drill, with opts) or the Tempo judge below. At the end: results
// per step in the menu, saved to research/demos/full/rNNN.json.
import { Drill, LEVELS, setWalls } from './drills.js';
import { SprayLadder, LADDER_SECS, ladderLine } from './sprayladder.js';
import { StopRing } from './stopring.js';
import { Score, POINTS, num } from './score.js';
import { Music } from './music.js';
import { BRIEFS } from './brief.js';
import { ROOMS } from './rooms.js';
import { BOT_PRESETS } from './config.js';
import { anglesTo, angleDiff } from './physics.js';

const START = [0, -1000];
const CIRCLE_R = 45; // B: radius (units) of the circle around the bot you shoot for points
const E_START = 0.25, E_WIN = 0.07, E_LOSE = 0.05; // E: bot level (0 Medium, 0.5 Hard, 1 Pro) at the start, and its steps
const D2R = Math.PI / 180;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const avg = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '—';
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

// what each step says before it starts is in brief.js; its room is in rooms.js
export const STEPS = [
  { id: 'A', name: BRIEFS.A.title, goal: BRIEFS.A.goal, room: 'orbit' },
  { id: 'B', name: BRIEFS.B.title, goal: BRIEFS.B.goal, room: 'canyon' },
  { id: 'C', name: BRIEFS.C.title, goal: BRIEFS.C.goal, room: 'garden' },
  { id: 'D', name: BRIEFS.D.title, goal: BRIEFS.D.goal, room: 'neon' },
  { id: 'E', name: BRIEFS.E.title, goal: BRIEFS.E.goal, room: 'snow' },
  { id: 'F', name: BRIEFS.F.title, goal: BRIEFS.F.goal, room: 'lagoon' },
];
// minutes per step, by Length
const F_MINS = LADDER_SECS / 60;
const LENGTHS = { short: [1, 1, 1, 1, 1, F_MINS], normal: [2, 1, 2.5, 2.5, 3, F_MINS], long: [3, 1, 3, 3, 3, F_MINS] };

// the dodging bot below Easy: slow, long predictable legs, lots of stops and mistakes, no fakes
const EASY0 = { speed: 0.42, react: 0.45, leg: [0.6, 1.1], stops: 0.4, juke: 0, mistake: 0.5, stopToShoot: 0.35, fireDelay: 1.1 };
function lerpLevel(a, b, k) {
  const o = {};
  for (const key of Object.keys(b)) {
    const x = a[key] ?? b[key], y = b[key];
    o[key] = Array.isArray(y) ? y.map((v, i) => x[i] + (v - x[i]) * k) : x + (y - x) * k;
  }
  return o;
}
function lerpParams(a, b, k) {
  const o = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key], y = b[key];
    o[key] = typeof x === 'number' && typeof y === 'number' ? x + (y - x) * k : (k < 0.5 ? x ?? y : y ?? x);
  }
  return o;
}

// E: bot level k: 0 Medium, 0.5 Hard, 1 Pro
const duelLevel = (k) => k < 0.5 ? lerpLevel(LEVELS.medium, LEVELS.hard, k * 2) : lerpLevel(LEVELS.hard, LEVELS.pro, k * 2 - 1);
const duelParams = (k) => k < 0.5 ? lerpParams(BOT_PRESETS.medium, BOT_PRESETS.hard, k * 2) : lerpParams(BOT_PRESETS.hard, BOT_PRESETS.pro, k * 2 - 1);
export const duelName = (k) => k <= 0.02 ? 'Medium' : k < 0.48 ? 'Medium+' : k <= 0.52 ? 'Hard' : k < 0.98 ? 'Hard+' : 'Pro';

// ---------------------------------------------------------------- the metronome and its judge
const WIN = 0.25;   // a shot counts for a click if it's within ±250 ms of it (generous on purpose)
class Tempo {
  constructor(game, bpmFrom, bpmTo, rampSecs) {
    this.game = game; this.t0 = game.now; this.from = bpmFrom; this.to = bpmTo; this.ramp = rampSecs;
    this.next = game.now + 1.2; this.beats = []; this.shots = [];
    this.strafed = true; this.wasAcc = false; this.cueAt = -9; this.streak = 0; this.best = 0; this.last = '';
  }
  bpm(now) { return this.from + (this.to - this.from) * clamp01((now - this.t0) / this.ramp); }
  tick(now) {
    const g = this.game, p = g.player, b = p.body, w = p.weapon;
    if (b.onGround && b.speed2d >= 0.5 * w.def.maxSpeed) this.strafed = true; // half speed counts as a strafe
    // the accurate tick: slow enough on the ground, spread and recoil recovered
    const base = b.crouched ? w.def.inacc.crouch : w.def.inacc.stand;
    const acc = w.isAccurate(b) && w.recoilIdx === 0 && w.penalty <= base * 1.15 + 1e-6;
    if (acc && !this.wasAcc) this.cueAt = now; // shown by the ACCURATE light (no sound: sounds only judge your taps)
    this.wasAcc = acc;
    // the click
    if (now >= this.next) {
      if (this.beats.at(-1)?.at !== this.next) this.beats.push({ at: this.next, shot: false, judged: false }); // (an early shot may have made it)
      this.next += 60 / this.bpm(this.next); // the music computes the same times (music.js)
    }
    // a click you let pass
    for (const bt of this.beats) if (!bt.judged && now > bt.at + WIN) {
      bt.judged = true;
      if (!bt.shot) { this.streak = 0; this.last = 'missed a click'; this.flash = { text: 'missed the beat', ok: false, at: now }; this.onSkip?.(); }
    }
    // keep the gun loaded: the tempo needs taps, not reloads
    if (w.ammo < 5 && !w.def.melee) { if (w.reloading) w.reloadEnd = 0; w.ammo = w.def.mag; }
  }
  // a shot of yours: on the click, accurate, and after a strafe?
  onShot(now, info) {
    let bt = null, dtMin = Infinity;
    for (const x of this.beats) { const dt = now - x.at; if (Math.abs(dt) < Math.abs(dtMin)) { dtMin = dt; bt = x; } }
    const dtNext = now - this.next; if (Math.abs(dtNext) < Math.abs(dtMin)) { dtMin = dtNext; bt = null; }
    // a shot a touch before the coming click counts for it (the click itself still sounds on time)
    const onBeat = Math.abs(dtMin) <= WIN, beat = onBeat ? (bt || this.beats[this.beats.push({ at: this.next, shot: false, judged: false }) - 1]) : null;
    let why = null;
    if (!onBeat) why = Math.abs(dtMin) < 0.5 ? (dtMin < 0 ? `early (${Math.round(-dtMin * 1000)} ms)` : `late (${Math.round(dtMin * 1000)} ms)`) : 'off the beat';
    else if (beat.shot) why = 'two shots on one click';
    else if (!info.accurate) why = `moving (${Math.round(info.speed)} u/s)`;
    else if (!this.strafed) why = 'no strafe since your last shot';
    if (beat) beat.shot = true;
    this.strafed = false;
    const ok = !why;
    this.shots.push({ t: now - this.t0, ok, why, dt: onBeat ? dtMin : null, bpm: Math.round(this.bpm(now)) });
    if (ok) { this.streak++; this.best = Math.max(this.best, this.streak); this.last = `✓ on the click (${dtMin >= 0 ? '+' : ''}${Math.round(dtMin * 1000)} ms)`; }
    else { this.streak = 0; this.last = `✗ ${why}`; this.onBad?.(why); }
    this.flash = { text: ok ? '✓' : why, ok, at: now };
    return ok;
  }
  // ---- what you see (drawn every frame from FullDrill.hud): around the crosshair a ring closes in on the click
  // (the target ring turns green during the ±150 ms window); under it STRAFE (you've been at strafing speed since your
  // last tap) and ACCURATE lights, your speed with its two marks, and the last tap's verdict
  draw(now) {
    if (this.game.headless || typeof document === 'undefined') return;
    let el = this.el;
    if (!el) {
      el = this.el = document.createElement('div');
      el.id = 'tempo-ov';
      el.style.cssText = 'position:fixed;left:50%;top:50%;pointer-events:none;z-index:6;font:600 13px system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000';
      el.innerHTML = `<svg width="260" height="260" style="position:absolute;left:-130px;top:-130px;overflow:visible">
          <circle id="tov-target" cx="130" cy="130" r="22" fill="none" stroke-width="3"/>
          <circle id="tov-ring" cx="130" cy="130" r="120" fill="none" stroke="#fff" stroke-width="2"/></svg>
        <div style="position:absolute;left:-120px;top:120px;width:240px;text-align:center">
          <div><span id="tov-strafe" style="padding:2px 8px;border-radius:4px;margin-right:6px">STRAFE</span><span id="tov-acc" style="padding:2px 8px;border-radius:4px">ACCURATE</span></div>
          <div style="position:relative;height:8px;background:rgba(0,0,0,.55);margin:8px 20px 0;border-radius:4px">
            <div id="tov-speed" style="position:absolute;left:0;top:0;bottom:0;background:#7fb2ff;border-radius:4px"></div>
            <div id="tov-m1" style="position:absolute;top:-3px;bottom:-3px;width:2px;background:#7dff9a"></div>
            <div id="tov-m2" style="position:absolute;top:-3px;bottom:-3px;width:2px;background:#ffd34d"></div></div>
          <div id="tov-flash" style="margin-top:8px;font-size:18px"></div></div>`;
      document.body.appendChild(el);
      this.q = (id) => el.querySelector('#' + id);
    }
    el.style.display = document.getElementById('menu')?.classList.contains('hidden') === false ? 'none' : ''; // not over the menu
    const q = this.q, p = this.game.player, b = p.body, max = p.weapon.def.maxSpeed, I = 60 / this.bpm(now);
    // nearest click: the last one (within its window) or the coming one
    const last = this.beats.at(-1), sinceLast = last ? now - last.at : Infinity, toNext = this.next - now;
    const inWin = sinceLast <= WIN || toNext <= WIN;
    const u = sinceLast <= WIN ? 0 : Math.max(0, Math.min(1, toNext / I));
    const ring = q('tov-ring'), target = q('tov-target');
    ring.setAttribute('r', (22 + 98 * u).toFixed(1));
    ring.setAttribute('stroke-opacity', (0.35 + 0.65 * (1 - u)).toFixed(2));
    target.setAttribute('stroke', inWin ? '#7dff9a' : 'rgba(255,255,255,.45)');
    target.setAttribute('stroke-width', inWin ? 5 : 3);
    const pill = (el, on, col) => { el.style.background = on ? col : 'rgba(0,0,0,.45)'; el.style.color = on ? '#000' : 'rgba(255,255,255,.45)'; };
    pill(q('tov-strafe'), this.strafed, '#7fb2ff');
    pill(q('tov-acc'), this.wasAcc, '#7dff9a');
    const W = 200, full = 260;
    q('tov-speed').style.width = `${Math.min(1, b.speed2d / full) * W}px`;
    q('tov-m1').style.left = `${max * 0.34 / full * W}px`;   // accurate below this
    q('tov-m2').style.left = `${max * 0.5 / full * W}px`;    // strafing speed above this
    const f = this.flash, fl = q('tov-flash');
    if (f && now - f.at < 0.8) { fl.textContent = f.text; fl.style.color = f.ok ? '#7dff9a' : '#ff7070'; fl.style.opacity = String(1 - (now - f.at) / 0.8); }
    else { fl.textContent = ''; }
  }
  dispose() { this.el?.remove(); this.el = null; }

  stats() {
    const sh = this.shots, ok = sh.filter(x => x.ok), why = (k) => sh.filter(x => x.why && x.why.startsWith(k)).length;
    return {
      clicks: this.beats.length, good: ok.length, shots: sh.length, missedClicks: this.beats.filter(b => !b.shot).length,
      moving: why('moving'), early: why('early'), late: why('late'), off: why('off'), noStrafe: why('no strafe'), double: why('two'),
      timing: avg(ok.map(x => Math.abs(x.dt))), best: this.best, peakBpm: Math.round(this.bpm(this.game.now)),
    };
  }
  line(now) {
    const s = this.stats();
    return `♩ <b>${Math.round(this.bpm(now))} BPM</b> · good ${s.good} / ${s.clicks} clicks · streak <b>${this.streak}</b> (best ${this.best})${this.last ? ` · <span class="${this.last.startsWith('✓') ? 'ok' : 'no'}">${this.last}</span>` : ''}`;
  }
}

// ---------------------------------------------------------------- the full drill
export class FullDrill {
  constructor(game) {
    this.game = game;
    const len = LENGTHS[game.settings.fullLen] || LENGTHS.normal;
    this.mins = len;
    this.idx = Math.max(0, STEPS.findIndex(s => s.id === game.settings.fullStart));
    this.results = {};
    this.date = new Date().toISOString();
    game.lockMove = false;
    this.score = new Score(game, bestTotal(game.settings.fullLen || 'normal'));
    this.intro();
  }

  get step() { return STEPS[this.idx]; }
  dur() { return this.mins[this.idx] * 60; }
  prog() { return clamp01((this.game.now - this.t0) / (this.dur() * 0.9)); } // reaches the top at 90% of the step

  // done: the result of the step you just finished, shown above the next one
  intro(done) {
    const g = this.game, s = this.step;
    this.phase = 'intro'; this.until = g.now + (g.headless ? 5 : 0); // on screen, the briefing waits for you
    g.dress(s.room);
    this.ladder?.dispose(); this.ladder = null;
    this.inner?.dispose(); this.inner = null; this.tempo?.dispose(); this.tempo = null; g.lockMove = false;
    setWalls(g, { lane: s.id === 'B' }); // B: a sideways corridor so you can't circle the bot (D: free, slow tempos need room; A: its own ring)
    g.player.spawn(...START, 180);
    this.ring?.dispose(); this.ring = s.id === 'A' ? new StopRing(g, this.score) : null; // already there while you read; puts you on its ring
    g.setCenter('', '');
    g.brief({ ...BRIEFS[s.id], tag: `Step ${this.idx + 1} of ${STEPS.length} · ${ROOMS[s.room].name}`, info: `${this.mins[this.idx]} min`, step: [this.idx, STEPS.length], done });
  }

  begin() {
    const g = this.game, s = this.step, k = () => this.prog();
    this.phase = 'run'; this.t0 = g.now; this.alarmAt = 0; this.score.begin();
    g.setCenter('', '');
    const base = { reps: Infinity, quiet: true, startGap: 0.4 };
    if (s.id === 'A') this.ring.begin();
    if (s.id === 'B') this.inner = new Drill(g, 'evade', { ...base, lane: true, botAim: 'neck', botFire: { len: [2, 5], pause: 0.35 }, limit: Infinity, params: () => BOT_PRESETS.medium, levelName: () => 'Medium' });
    if (s.id === 'C') { this.inner = new Drill(g, 'dodge', { ...base, limit: 4, level: () => lerpLevel(EASY0, LEVELS.hard, k()), levelName: () => `${Math.round(k() * 100)}%` }); g.lockMove = true; } // C: you can't move, only aim
    if (s.id === 'D') {
      this.tempo = new Tempo(g, 35, 70, this.dur() * 0.75);
      this.inner = new Drill(g, 'dodge', { ...base, limit: Infinity, multi: true, silent: true, stay: true, level: () => lerpLevel(EASY0, LEVELS.easy, k()), levelName: () => 'Easy' });
      this.music = new Music(g, (t) => this.tempo.bpm(t), this.tempo.next);
      this.tempo.onBad = (why) => this.score.fail(why.startsWith('moving') ? `You shot while moving${why.slice(6)}` : why.startsWith('no strafe') ? 'No strafe before that shot' : why.startsWith('two') ? 'Two shots on one beat' : `Off the beat: ${why}`, POINTS.lose.D);
      this.tempo.onSkip = () => { this.score.miss(0.5); if (!g.headless) g.sound._beep(120, 0.12, 0.3, 'sawtooth'); }; // no tap on a beat: half the combo
    }
    if (s.id === 'E') {
      this.eK = this.ePeak = E_START;
      this.inner = new Drill(g, 'duel', { ...base, limit: 4, fireGap: () => 0.6, level: () => duelLevel(this.eK), params: () => duelParams(this.eK), levelName: () => `${duelName(this.eK)} (${Math.round(this.eK * 100)}%)` });
    }
    if (s.id === 'F') this.ladder = new SprayLadder(g, { inFull: true, onBurst: (ok, n) => { if (ok) this.score.good(POINTS.F * n, { level: Math.min(3, n - 2) }); else this.score.miss(); } });
    // for the feedback page: each bot as [seconds into the step, result (1 kill / 0.5 body on tempo / 0 miss or time up /
    // -1 it killed you), ms to the headshot (D: or the body shot) or null, difficulty 0..1]
    this.events = []; this.bLives = []; this.bRaw = []; this.bPts = 0; this.bShots = { good: 0, moving: 0, out: 0 }; this.bBuzzAt = -9; this.onCircle = this.ready = false;
    if (this.inner) {
      const fin = this.inner.finish.bind(this.inner);
      this.inner.finish = (ok, label, extra = {}) => {
        this.events.push([+(g.now - this.t0).toFixed(2), extra.half ? 0.5 : ok ? 1 : extra.died ? -1 : 0, (ok || extra.half) && extra.t != null ? Math.round(extra.t * 1000) : null, +(s.id === 'E' ? this.eK : this.prog()).toFixed(2)]);
        if (s.id === 'B') { this.bLives.push(this.bPts); this.bRaw.push(extra.t ?? 0); label = `${this.bPts} good bullets · ${label}`; this.bPts = 0; } // B: a death ends a life
        if (s.id === 'E') { this.eK = clamp01(this.eK + (ok ? E_WIN : -E_LOSE)); this.ePeak = Math.max(this.ePeak, this.eK); }
        // the points (D's are given shot by shot, in tempoShot)
        const S = this.score, at = this.over(this.inner.bots[0]);
        if (s.id === 'C' && ok) S.good(POINTS.C + POINTS.Cfast * clamp01(1 - (extra.t - 0.4) / 3), { k: 1 + this.prog(), w: 2, at, level: extra.t < 1.2 ? 3 : 2, word: 'HEADSHOT' });
        else if (s.id === 'E' && ok) S.good(POINTS.E, { k: 1 + 2 * this.eK, w: 2, at, level: 3, word: 'DUEL WON' });
        else if (s.id !== 'D') S.miss();
        const out = fin(ok, label, extra);
        if (s.id === 'D') this.inner.until = g.now; // the next bot at once
        return out;
      };
    }
  }

  tick() {
    const g = this.game, now = g.now;
    if (this.phase === 'intro' || this.phase === 'run') this.ring?.tick(now, this.phase === 'run' ? this.prog() : 0);
    if (this.phase === 'intro') { if (now >= this.until) this.begin(); return; }
    if (this.phase === 'between') { if (now >= this.until) { if (this.idx < STEPS.length - 1) { this.idx++; this.intro(); } else this.finish(); } return; }
    if (this.phase !== 'run') return;
    this.inner?.tick();
    this.tempo?.tick(now); this.music?.tick(now, this.tempo.streak);
    if (this.step.id === 'B') { this.alarm(now); this.circleTick(now); }
    if (this.ladder) { this.ladder.tick(); if (this.ladder.over) this.endStep(); return; } // its own clock
    if (now - this.t0 >= this.dur()) this.endStep();
  }

  // B: the circle around the bot: its centre, and how far a point is from it on your screen, in circle radii
  circle() { const b = this.inner?.bots[0]; return b.headPos().clone().lerp(b.chestPos(), 0.5); }
  offCircle(yaw, pitch) {
    const c = this.circle(), eye = this.game.player.eyePos(), a = anglesTo(eye, c);
    return Math.hypot(angleDiff(a.yaw, yaw), a.pitch - pitch) / (Math.atan(CIRCLE_R / Math.max(50, eye.distanceTo(c))) / D2R);
  }
  bLive() { return !!this.inner?.bots[0]?.alive && this.game.player.alive && this.inner.phase === 'live'; }
  // B: are you on the circle, and stopped? (the circle's colour)
  circleTick(now) {
    const p = this.game.player, w = p.weapon;
    this.onCircle = this.ready = false;
    if (w.ammo < 5 && !w.def.melee) { if (w.reloading) w.reloadEnd = 0; w.ammo = w.def.mag; } // never empty
    if (!this.bLive()) return;
    this.onCircle = this.offCircle(p.yaw, p.pitch) <= 1;
    this.ready = w.isAccurate(p.body);
  }
  // B: a bullet of yours: a point if you were stopped and it went through the circle. No limit on how you fire
  circleShot(now, hit, info) {
    const g = this.game;
    if (!this.bLive()) return true;
    const a = anglesTo(g.player.eyePos(), hit.point), inside = this.offCircle(a.yaw, a.pitch) <= 1;
    const why = !info.accurate ? 'moving' : !inside ? 'out' : 'good';
    this.bShots[why]++;
    if (why === 'good') this.bPts++;
    if (why === 'good') this.score.good(POINTS.B, { w: 0.2, level: -1 });
    else this.bFlash = { text: why === 'moving' ? 'you were moving' : 'outside the circle', at: now };
    if (!g.headless) {
      if (why !== 'good' && now - this.bBuzzAt > 0.4) { this.bBuzzAt = now; g.sound._beep(170, 0.1, 0.35, 'sawtooth'); } // not on every bullet of a spray
    }
    return true;
  }

  // B: beeps faster and higher as the bot's crosshair closes on your head (silent beyond 8 head-widths)
  alarm(now) {
    const g = this.game, p = g.player, b = this.inner?.bots[0];
    if (!b?.alive || !p.alive) return;
    const eye = b.eyePos(), head = p.eyePos(), a = anglesTo(eye, head), dist = eye.distanceTo(head);
    const err = Math.hypot(angleDiff(a.yaw, b.yaw), a.pitch - b.pitch), hw = 2 * Math.atan(5 / Math.max(50, dist)) / D2R;
    const e = err / hw, danger = clamp01(1 - (e - 0.5) / 7.5);
    this.danger = danger;
    if (danger <= 0 || now < this.alarmAt) return;
    if (!g.headless) g.sound._beep(500 + 900 * danger, 0.05, 0.12 + 0.25 * danger, 'square');
    this.alarmAt = now + 0.4 - 0.33 * danger;
  }

  endStep() {
    const g = this.game, s = this.step, r = { mins: this.mins[this.idx] };
    const set = this.inner?.set || [];
    if (this.tempo) {
      r.tempo = this.tempo.stats();
      // every tap: [seconds into the step, good 1/0, ms off the click (null = off the beat), BPM, why it failed (code)]
      const code = (w) => !w ? '' : w.startsWith('moving') ? 'm' : w.startsWith('early') ? 'e' : w.startsWith('late') ? 'l' : w.startsWith('off') ? 'o' : w.startsWith('no strafe') ? 'n' : w.startsWith('two') ? 'd' : '?';
      r.taps = this.tempo.shots.map(x => [+x.t.toFixed(2), x.ok ? 1 : 0, x.dt != null ? Math.round(x.dt * 1000) : null, x.bpm, code(x.why)]);
      r.skipped = this.tempo.beats.filter(b => !b.shot).map(b => +(b.at - this.tempo.t0).toFixed(2)); // clicks with no tap
    }
    if (this.ring) { Object.assign(r, this.ring.result()); this.ring.dispose(); this.ring = null; }
    if (this.events?.length) r.ev = this.events;
    if (s.id === 'B') {
      // lifePts: points of each life; lives: how long each lasted (s)
      const pts = [...this.bLives], raw = [...this.bRaw];
      if (this.inner.rep && g.player.alive) { pts.push(this.bPts); raw.push(g.now - this.inner.rep.t0); } // the life still going when time ran out
      r.lifePts = pts; r.best = Math.max(0, ...pts); r.points = pts.reduce((a, v) => a + v, 0); r.avgPts = avg(pts); r.my = this.bShots;
      r.deaths = set.length; r.lives = raw.map(x => +x.toFixed(2)); r.longest = Math.max(0, ...raw); r.avgLife = avg(raw);
      const shots = set.flatMap(x => x.shots || []).concat(this.inner.rep?.shots || []);
      r.shots = shots.length; r.hits = shots.filter(x => x.part).length;
    } else if (this.inner) {
      r.reps = set.length; r.wins = set.filter(x => x.ok).length; r.half = set.filter(x => x.half).length;
      r.deaths = set.filter(x => x.died).length;
      const half = Math.floor(set.length / 2);
      r.firstHalf = [set.slice(0, half).filter(x => x.ok).length, half];
      r.secondHalf = [set.slice(half).filter(x => x.ok).length, set.length - half];
      r.time = avg(set.filter(x => x.ok).map(x => x.t));
      r.caught = set.flatMap(x => [...(x.prev || []), x]).filter(x => x.window).length;
      r.mistakes = set.reduce((a, x) => a + (x.mistakes || 0), 0);
    }
    if (s.id === 'E') { r.peak = +this.ePeak.toFixed(2); r.last = +this.eK.toFixed(2); } // bot level reached
    if (s.id === 'D') r.free = true; // no time limit per bot
    if (this.ladder) { Object.assign(r, this.ladder.result()); this.ladder.dispose(); this.ladder = null; }
    r.score = this.score.step;
    this.results[s.id] = r;
    this.inner?.dispose(); this.inner = null;
    this.tempo?.dispose(); this.tempo = this.music = null; this.danger = 0;
    if (g.headless) { this.phase = 'between'; this.until = g.now + 5; return; }
    g.sound._beep(880, 0.12, 0.35, 'triangle'); setTimeout(() => g.sound._beep(1320, 0.25, 0.35, 'triangle'), 110);
    if (this.idx < STEPS.length - 1) { this.idx++; this.intro({ name: s.name, ...sumUp(s.id, r) }); return; }
    // the last one: every result on one screen, then the menu
    const rows = STEPS.filter((x) => this.results[x.id]).map((x) => { const q = sumUp(x.id, this.results[x.id]); return [x.name, q.value, q.note, q.best]; });
    const total = this.score.total, best = this.score.best, whole = rows.length === STEPS.length;
    this.phase = 'over'; this.save(false);
    g.brief({ title: `${num(total)} points`, goal: `${whole && best != null ? total > best ? `New best! It was ${num(best)}.` : `Your best is ${num(best)}.` : 'Full drill done.'} Longest combo: ${this.score.top}.`, tag: 'Results', table: rows, step: [STEPS.length, STEPS.length], go: 'Finish', count: false, onStart: () => this.finish() });
  }

  // a run is kept twice: in this browser (localStorage 'fullHist', the last 100) and on disk
  // (research/demos/full/rNNN.json, every run; the feedback page reads both, so clearing the browser loses nothing)
  save(partial) {
    const g = this.game;
    if (this.saved || !Object.keys(this.results).length) return;
    this.saved = true;
    const rec = { version: 2, date: this.date, sens: g.settings.sens, len: g.settings.fullLen || 'normal', partial: partial || undefined, score: this.score.total, results: this.results };
    let hist = []; try { hist = JSON.parse(localStorage.getItem('fullHist') || '[]'); } catch { /* ignore */ }
    hist.unshift(rec); hist.length = Math.min(hist.length, 100);
    try { localStorage.setItem('fullHist', JSON.stringify(hist)); } catch { try { hist.length = 30; localStorage.setItem('fullHist', JSON.stringify(hist)); } catch { /* full or private mode */ } }
    if (!g.headless) {
      const n = (+localStorage.getItem('fullN') || 0) + 1; localStorage.setItem('fullN', n);
      fetch('/demo', { method: 'POST', headers: { 'X-Demo': `full/r${String(n).padStart(3, '0')}`, 'Content-Type': 'application/json' }, body: JSON.stringify(rec) }).catch(() => {});
    }
  }

  finish() {
    const g = this.game;
    this.phase = 'done';
    setWalls(g, {});
    this.save(false);
    g.setCenter('Full drill done', 'Esc → menu → "Open the feedback page" for your charts and progress.', '#7dff9a');
    showFullReport();
    if (!g.headless && document.pointerLockElement) document.exitPointerLock();
  }

  dispose() {
    if (this.phase !== 'done' && this.phase !== 'over') this.save(true); // quit midway: keep the steps you finished
    this.ladder?.dispose(); this.ladder = null; this.ring?.dispose(); this.ring = null;
    this.inner?.dispose(); this.inner = null; this.tempo?.dispose(); this.tempo = null; this.music = null; this.timerEl?.remove(); this.timerEl = null; this.ringEl?.remove(); this.ringEl = null; this.nameEl?.remove(); this.nameEl = null; this.score.dispose(); this.done = true; }

  // events from main.js
  onShot(now, hit, info) {
    if (this.phase !== 'run') return true;
    if (this.ring) return this.ring.onShot(now, hit, info);
    if (this.ladder) return this.ladder.onShot(now, hit);
    if (this.step.id === 'D') return this.tempoShot(now, hit, info);
    if (this.step.id === 'B') return this.circleShot(now, hit, info);
    if (!this.inner) return true;
    // E: a body hit scores a little (only a headshot wins)
    if (this.step.id === 'E' && this.inner.phase === 'live' && !this.inner.rep.hidden && hit.group !== 'head' && this.inner.bots.includes(hit.bot)) this.score.good(POINTS.Edmg, { k: 1 + 2 * this.eK, w: 0, at: this.over(hit.bot), word: 'hit' });
    return this.inner.onShot(now, hit, info);
  }
  // D: only a tap that's on tempo and accurate can hit. Headshot = kill; body = half a kill (ends the bot too).
  // The closer to the beat, the more points: at your crosshair for the tap, above the bot for the hit
  tempoShot(now, hit, info) {
    const T = this.tempo, inner = this.inner, S = this.score, k = 1 + this.prog();
    this.game.mouseDown = false; // a tap is one bullet
    if (!T.onShot(now, info)) return inner.onShot(now, { ...hit, bot: null, group: null }, info); // doesn't count, whatever it hit
    const off = Math.abs(T.shots.at(-1).dt), q = off <= 0.07 ? 2 : off <= 0.14 ? 1 : 0;
    const mine = hit?.bot && inner.bots.includes(hit.bot), part = mine && inner.phase === 'live' ? hit.group : null, at = part && this.over(hit.bot);
    S.good(POINTS.D.tap[q], { k, w: 0.5, level: part ? -1 : q === 2 ? 1 : 0, word: ['good', 'great', 'PERFECT'][q] });
    if (!part) return inner.onShot(now, hit, info);
    if (part === 'head') { // the show grows with the timing and the combo
      const level = Math.min(4, q + 1 + (S.mult >= 3 ? 1 : 0));
      S.good(POINTS.D.head[q], { k, at, level, word: level === 4 ? 'JACKPOT!' : ['HEADSHOT', 'SUPER!', 'PERFECT HEADSHOT'][q] });
      return inner.onShot(now, hit, info);
    }
    S.good(POINTS.D.body, { k, w: 0, at, level: 1, word: 'body' });
    inner.onShot(now, { ...hit, bot: null, group: null }, info);          // logged as a miss of the head…
    if (inner.phase === 'live') inner.finish(false, `½ body shot on tempo (${part})`, { half: true, t: now - inner.rep.t0, prev: inner.rep.prev }); // …and scores half
    return true;
  }
  over(bot) { const v = bot.headPos().clone(); v.y += 14; return v; } // just above its head
  onKill(bot, head) { this.inner?.onKill(bot, head); }
  onBotShot(bot, hit) { this.inner?.onBotShot(bot, hit); }

  // C: his name above his head
  drawName() {
    if (this.game.headless) return;
    const b = this.inner?.bots[0], show = this.phase === 'run' && this.step.id === 'C' && b?.alive && !document.getElementById('menu')?.checkVisibility(), p = show && this.score.screen(this.over(b));
    if (!p) { if (this.nameEl) this.nameEl.style.display = 'none'; return; }
    const el = this.nameEl ||= document.body.appendChild(Object.assign(document.createElement('div'), { id: 'bot-name', textContent: 'Connard' }));
    el.style.display = ''; el.style.transform = `translate(${p[0]}px, ${p[1]}px) translate(-50%, -100%)`;
  }

  // B: the circle around the bot: green = shoot now, yellow = you're on it but still moving,
  // red dashes = you're off it. Under it: this life's good bullets and what your last shot did
  drawRing() {
    const g = this.game;
    if (g.headless || typeof document === 'undefined') return;
    const menu = document.getElementById('menu')?.classList.contains('hidden') === false;
    const show = this.phase === 'run' && this.step.id === 'B' && this.bLive() && !menu;
    let el = this.ringEl;
    if (!show) { if (el) el.style.display = 'none'; return; }
    if (!el) {
      el = this.ringEl = document.createElement('div');
      el.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:6;border-radius:50%;box-sizing:border-box;font:700 15px system-ui,sans-serif;text-shadow:0 1px 2px #000';
      el.innerHTML = '<div style="position:absolute;left:50%;top:100%;transform:translateX(-50%);margin-top:6px;white-space:nowrap;text-align:center"><div class="lbl"></div><div class="fl"></div></div>';
      document.body.appendChild(el);
    }
    const cam = g.camera, c = this.circle(), v = c.clone().project(cam);
    const cw = g.canvas.clientWidth, ch = g.canvas.clientHeight, rect = g.canvas.getBoundingClientRect();
    const rpx = (CIRCLE_R / Math.max(50, cam.position.distanceTo(c)) / Math.tan(cam.fov * D2R / 2)) * ch / 2;
    const x = rect.left + (v.x + 1) / 2 * cw, y = rect.top + (1 - v.y) / 2 * ch;
    const go = this.onCircle && this.ready, col = go ? '#7dff9a' : this.onCircle ? '#ffd34d' : '#ff6b6b';
    el.style.display = v.z > 1 ? 'none' : ''; // behind you
    el.style.width = el.style.height = `${2 * rpx}px`;
    el.style.transform = `translate(${x - rpx}px, ${y - rpx}px)`;
    el.style.border = `${go ? 4 : 3}px ${this.onCircle ? 'solid' : 'dashed'} ${col}`;
    el.style.boxShadow = go ? '0 0 14px rgba(125,255,154,.5)' : 'none';
    const lbl = el.querySelector('.lbl'), fl = el.querySelector('.fl'), f = this.bFlash, on = f && g.now - f.at < 0.7;
    lbl.textContent = `${this.bPts} bullet${this.bPts === 1 ? '' : 's'}`; lbl.style.color = '#fff';
    fl.textContent = on ? f.text : ''; fl.style.color = f?.ok ? '#7dff9a' : '#ff7070';
  }

  // C, E: a bar under the crosshair that empties as your time to shoot this bot runs out (red in the last second)
  drawTimer(now) {
    if (this.game.headless || typeof document === 'undefined') return;
    const r = this.inner?.rep, show = this.phase === 'run' && (this.step.id === 'C' || this.step.id === 'E') && this.inner?.phase === 'live' && r && !r.hidden && Number.isFinite(r.limit)
      && document.getElementById('menu')?.classList.contains('hidden') !== false;
    if (!show) { if (this.timerEl) this.timerEl.style.display = 'none'; return; }
    let el = this.timerEl;
    if (!el) {
      el = this.timerEl = document.createElement('div');
      el.style.cssText = 'position:fixed;left:50%;top:50%;margin:46px 0 0 -90px;width:180px;pointer-events:none;z-index:6;font:600 12px system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000;text-align:center';
      el.innerHTML = '<div style="height:8px;background:rgba(0,0,0,.55);border-radius:4px;overflow:hidden"><div class="fill" style="height:100%;border-radius:4px"></div></div><div class="txt" style="margin-top:3px"></div>';
      document.body.appendChild(el);
    }
    const left = Math.max(0, r.limit - (now - r.t0)), u = left / r.limit, fill = el.querySelector('.fill');
    el.style.display = '';
    fill.style.width = `${(100 * u).toFixed(1)}%`;
    fill.style.background = left < 1 ? '#ff6b6b' : left < 2 ? '#f0a63a' : '#7dff9a';
    el.querySelector('.txt').textContent = `${left.toFixed(1)} s`;
  }

  hud() {
    const g = this.game, now = g.now, s = this.step;
    const left = this.ladder ? this.ladder.left() : this.phase === 'run' ? Math.max(0, this.dur() - (now - this.t0)) : this.dur();
    let live = '';
    this.score.draw(); this.drawName(); this.drawTimer(now); this.drawRing(); this.ring?.draw(now, this.phase === 'run');
    if (this.phase === 'run') {
      if (this.ladder) { this.ladder.drawSign(); live += `<div>${this.ladder.line()}</div>`; }
      if (this.ring) live += `<div>${this.ring.line()}</div>`;
      if (this.tempo) { live += `<div>${this.tempo.line(now)}</div>`; this.tempo.draw(now); }
      const set = this.inner?.set || [];
      if (s.id === 'B') {
        const d = this.danger || 0;
        live += `<div>Good bullets <b>${this.bPts}</b> · best life ${Math.max(this.bPts, ...this.bLives)} · deaths ${set.length} · health ${Math.max(0, Math.ceil(g.player.health))}</div>
          <div>Danger <span style="display:inline-block;width:120px;height:8px;background:#333;vertical-align:middle"><span style="display:block;height:8px;width:${Math.round(120 * d)}px;background:${d > 0.7 ? '#ff6b6b' : '#f0a63a'}"></span></span></div>`;
      } else if (this.inner) {
        const r = this.inner.rep, ok = set.filter(x => x.ok).length;
        let rep = '';
        if (r && this.inner.phase === 'live') {
          if (r.hidden) rep = 'Hiding…';
          else if (r.missedAt != null) rep = '<span class="no">Out of bullets</span>';
          else { const l = Math.max(0, r.limit - (now - r.t0)), nf = g.player.weapon.nextFire - now; rep = `${Number.isFinite(l) ? `${l.toFixed(1)} s` : ''}${s.id === 'E' && nf > 0 ? ` · next shot in ${nf.toFixed(1)} s` : ''}`; }
        }
        live += `<div>${s.id === 'E' ? 'Won' : 'Kills'} <b>${ok} / ${set.length}</b>${this.inner.levelName ? ` · bot ${this.inner.levelName()}` : ''}${rep ? ` · ${rep}` : ''}</div>`;
        const last = this.inner.recent[0];
        if (last) live += `<div class="${last.ok ? 'ok' : 'no'}">${last.ok ? '✓' : '✗'} ${last.label}</div>`;
      }
    }
    return {
      score: this.phase === 'run' ? mmss(left) : s.name,
      timer: `${this.idx + 1} / ${STEPS.length} · ${s.name}`,
      drill: `<h4>${s.name}</h4><div class="k">${s.goal}</div><div class="live">${live}</div>`,
    };
  }
}

// the number that sums a step up, next to its points
const MAIN = {
  A: [(r) => (r.ring ? r.ring.hits / r.mins : null), (v) => `${v.toFixed(1)} hits a minute`],
  B: [(r) => r.best ?? null, (v) => `${v} bullets in your best life`],
  C: [(r) => (r.reps ? 100 * r.wins / r.reps : null), (v) => `${Math.round(v)}% headshots`],
  D: [(r) => (r.free ? +perMin(r) : null), (v) => `${v.toFixed(1)} kills a minute`],
  E: [(r) => (r.reps ? 100 * r.wins / r.reps : null), (v) => `${Math.round(v)}% of duels won`],
  F: [(r) => r.passed ?? null, (v) => `${v} bursts passed`],
};
const history = () => { try { return JSON.parse(localStorage.getItem('fullHist') || '[]'); } catch { return []; } };
const top = (a) => (a.length ? Math.max(...a) : null);
// your best total over whole runs of this length
function bestTotal(len) { return top(history().filter((x) => x.score != null && !x.partial && x.len === len && STEPS.every((s) => x.results?.[s.id])).map((x) => x.score)); }
// points, compared with your best on this step at the same length
function sumUp(id, r) {
  const [get, say] = MAIN[id], v = get(r), best = top(history().map((x) => x.results?.[id]).filter((x) => x && x !== r && x.score != null && x.mins === r.mins).map((x) => x.score));
  return { value: `${num(r.score)} points${v == null ? '' : ` · ${say(v)}`}`, best: best != null && r.score > best, note: best == null ? '' : r.score > best ? `New best (was ${num(best)})` : `Best: ${num(best)}` };
}

const perMin = (r) => ((r.wins + 0.5 * (r.half || 0)) / r.mins).toFixed(1); // D: kills a minute, a body shot = half

// ---------------------------------------------------------------- results (menu)
export function showFullReport() {
  const el = document.getElementById('full-report');
  if (!el) return;
  let hist = []; try { hist = JSON.parse(localStorage.getItem('fullHist') || '[]'); } catch { /* ignore */ }
  if (!hist.length) { el.innerHTML = '<p class="note">No results yet. Press Play: about 13 minutes (Normal).</p>'; return; }
  const h = hist[0], R = h.results;
  const rows = STEPS.filter(s => R[s.id]).map(s => {
    const r = R[s.id];
    let detail = '';
    if (r.ring) {
      const q = r.ring;
      detail = `<b>${(q.hits / r.mins).toFixed(1)}</b> hits a minute · first try good on ${pct(q.clean, q.hits)} of the gaps · ${q.time != null ? q.time.toFixed(1) : '—'} s per gap · best streak ${q.best}<br>
        <span class="k">bad shots: moving ${q.moving}${q.again != null ? ` · moved again ${q.again} · no real strafe ${q.lazy}` : ''} · blocked by the cylinder ${q.blocked} · missed the sphere ${q.out}</span>`;
    } else if (s.id === 'A' || s.id === 'D') {
      const t = r.tempo;
      detail = `good taps ${t.good} / ${t.clicks} clicks (${pct(t.good, t.clicks)}) · best streak ${t.best} · peak ${t.peakBpm} BPM · timing ±${t.timing != null ? Math.round(t.timing * 1000) : '—'} ms<br>
        <span class="k">wrong: moving ${t.moving} · early ${t.early} · late ${t.late} · off the beat ${t.off} · no strafe ${t.noStrafe} · double ${t.double} · clicks with no shot ${t.missedClicks}</span>`;
      if (s.id === 'D') detail = `headshots ${r.wins} · body shots (½) ${r.half || 0} · <b>${perMin(r)}</b> kills a minute (body = ½)<br>` + detail;
    } else if (s.id === 'F') {
      detail = ladderLine(r);
    } else if (s.id === 'B') {
      detail = r.best != null ? `best life <b>${r.best} good bullets</b> · ${r.points} in all · ${r.deaths} deaths · longest life ${r.longest.toFixed(1)} s · its hit rate ${pct(r.hits, r.shots)}<br><span class="k">your shots: ${r.my.good} good · ${r.my.moving} while moving ${r.my.still ? `· ${r.my.still} without a strafe ` : ''}· ${r.my.out} outside the circle</span>`
        : `longest life <b>${r.longest.toFixed(1)} s</b> · average ${r.avgLife?.toFixed(1) ?? '—'} s · ${r.deaths} deaths · its hit rate ${pct(r.hits, r.shots)}`;
    } else {
      detail = `${s.id === 'E' ? 'won' : 'kills'} <b>${r.wins} / ${r.reps}</b> (${pct(r.wins, r.reps)}) · first half ${r.firstHalf[0]} / ${r.firstHalf[1]}, second half${r.peak != null ? '' : ' (harder)'} ${r.secondHalf[0]} / ${r.secondHalf[1]}${r.peak != null ? ` · bot level reached <b>${duelName(r.peak)} (${Math.round(r.peak * 100)}%)</b>` : ''}${r.time != null ? ` · ${Math.round(r.time * 1000)} ms to the headshot` : ''}${r.mistakes ? ` · shots during its mistakes ${r.caught} / ${r.mistakes}` : ''}${s.id === 'E' ? ` · deaths ${r.deaths}` : ''}`;
    }
    return `<tr><td><b>${s.id}</b> ${s.name}<br><span class="k">${r.mins} min${r.score != null ? ` · <b>${num(r.score)}</b> points` : ''}</span></td><td>${detail}</td></tr>`;
  }).join('');
  const past = hist.slice(0, 6).map(x => `<tr><td>${new Date(x.date).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${x.score != null ? num(x.score) : '—'}</td>${STEPS.map(s => { const r = x.results[s.id]; if (!r) return '<td>—</td>'; return `<td>${s.id === 'A' ? (r.ring ? (r.ring.hits / r.mins).toFixed(1) : '—') : s.id === 'B' ? (r.best != null ? r.best : '—') : s.id === 'D' ? perMin(r) : s.id === 'F' ? r.passed ?? '—' : pct(r.wins + 0.5 * (r.half || 0), r.reps)}</td>`; }).join('')}</tr>`).join('');
  el.innerHTML = `<div class="ac-report"><div class="k">${new Date(h.date).toLocaleString()} · sensitivity ${(+h.sens).toFixed(2)} · ${h.len}${h.score != null ? ` · <b>${num(h.score)} points</b>` : ''}</div>
    <table class="ac-t" style="margin-top:6px">${rows}</table>
    <table class="ac-t" style="margin-top:8px"><tr class="k"><td>Recent</td><td>Score</td><td>A hits / min</td><td>B best life</td><td>C kills</td><td>D kills / min</td><td>E won</td><td>F bursts</td></tr>${past}</table></div>`;
}
