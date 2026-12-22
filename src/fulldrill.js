// Full drill (Exercises → Full drill): six steps in a row, each a few minutes, each getting harder as it goes.
//
//   A  Counter-strafe tempo. A metronome clicks; on each click stop and tap once (anywhere, there's no target).
//      A tick tells you when you're accurate, a chime that the shot was good, a buzzer that it wasn't: moving, off
//      the beat, or no strafe since your last shot (you must reach strafing speed between shots). The tempo ramps
//      up to a peak and holds it.
//   B  Survive. A bot tracks your head and shoots whenever it's on you; an alarm beeps faster and higher as its
//      crosshair closes on your head. Die and you respawn: stay alive as long as you can.
//   C  Dodge & tap, ramping. One bullet, headshot the dodging bot. It starts slow and clumsy (makes lots of mistakes)
//      and ends sharp.
//   D  Tempo kills. A and C together: keep the metronome (strafe, stop on the click, tap) and headshot an easy
//      dodging bot with those taps.
//   E  Dodge duel, ramping. It peeks from behind a wall, dodges and shoots back; the accurate tick is on. It starts
//      easy and gets harder.
//   F  Spray ladder (sprayladder.js). Short sprays often, long ones rarely; always 2 minutes.
//
// Each step reuses the exercise engine (drills.js Drill, with opts) or the Tempo judge below. At the end: results
// per step in the menu, saved to research/demos/full/rNNN.json.
import { Drill, LEVELS, setWalls } from './drills.js';
import { SprayLadder, LADDER_SECS, ladderLine } from './sprayladder.js';
import { BOT_PRESETS } from './config.js';
import { anglesTo, angleDiff } from './physics.js';

const START = [0, -1000];
const LOOK_R = 60; // B: radius (units) of the circle around the bot your crosshair must stay in for your time to count
const D2R = Math.PI / 180;
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const avg = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const pct = (a, b) => b ? `${Math.round(100 * a / b)}%` : '—';
const mmss = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export const STEPS = [
  { id: 'A', name: 'Counter-strafe tempo', help: 'Strafe A / D until STRAFE lights. The ring closes on your crosshair: stop (ACCURATE lights) and tap once when it meets the green circle. Chime = good tap; buzz and shake = moving, off the ring, or no strafe since your last tap.' },
  { id: 'B', name: 'Survive', help: 'It tracks your head and shoots when it\'s on you. You can\'t shoot. Keep your crosshair inside the circle around it: your time only counts while you do (green ring = counting, red = paused). The alarm speeds up as its crosshair closes on your head.' },
  { id: 'C', name: 'Dodge & tap, ramping', help: 'You can\'t move: only aim. One bullet: headshot the dodging bot. It starts slow and clumsy and gets sharper as you go. Punish its mistakes.' },
  { id: 'D', name: 'Tempo kills', help: 'Keep the ring\'s tempo (strafe, stop as it closes, tap when it meets the green circle). Only taps on tempo and accurate count: headshot = kill (chime), body = half (two notes). Off-tempo hits don\'t count.' },
  { id: 'E', name: 'Dodge duel, ramping', help: 'It peeks from behind a wall, dodges and shoots back. Unlimited bullets, one shot every 0.6 s. The tick says you\'re accurate and ready. It gets harder as you go.' },
  { id: 'F', name: 'Spray ladder', help: 'Fire the number of bullets written above the target: half the time 2, a quarter 3, an eighth 4… as in a match. Every bullet must land inside the lit ring, then the target moves; it stays until you pass. Hold until the last bullet.' },
];
// minutes per step, by Length
const F_MINS = LADDER_SECS / 60;
const LENGTHS = { short: [1, 1, 1, 1, 1, F_MINS], normal: [2, 2, 2.5, 2.5, 3, F_MINS], long: [3, 3, 3, 3, 3, F_MINS] };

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

// ---------------------------------------------------------------- the metronome and its judge
const WIN = 0.25;   // a shot counts for a click if it's within ±250 ms of it (generous on purpose)
class Tempo {
  constructor(game, bpmFrom, bpmTo, rampSecs) {
    this.game = game; this.t0 = game.now; this.from = bpmFrom; this.to = bpmTo; this.ramp = rampSecs;
    this.next = game.now + 1.2; this.beats = []; this.shots = [];
    this.strafed = true; this.wasAcc = false; this.cueAt = -9; this.streak = 0; this.best = 0; this.last = '';
  }
  bpm(now) { return this.from + (this.to - this.from) * clamp01((now - this.t0) / this.ramp); }
  beep(...a) { if (!this.game.headless) this.game.sound._beep(...a); }
  // good: a loud bright rising chime
  good() {
    if (this.game.headless) return;
    this.beep(880, 0.12, 0.45, 'triangle');
    setTimeout(() => this.beep(1320, 0.12, 0.45, 'triangle'), 70);
    setTimeout(() => { this.beep(1760, 0.25, 0.5, 'triangle'); this.beep(880, 0.25, 0.25, 'sine'); }, 140);
  }
  // half: a body shot on tempo (step D): two mid notes, no rise
  half() {
    if (this.game.headless) return;
    this.beep(660, 0.12, 0.4, 'triangle');
    setTimeout(() => this.beep(660, 0.18, 0.35, 'triangle'), 110);
  }
  // a tap on tempo that missed the bot (step D): a soft dull knock
  knock() { this.beep(180, 0.08, 0.3, 'sine'); }
  // bad: a harsh detuned buzz and a short screen shake
  bad() {
    if (this.game.headless) return;
    this.beep(82, 0.35, 0.5, 'sawtooth'); this.beep(87, 0.35, 0.5, 'sawtooth'); this.beep(164, 0.3, 0.3, 'square');
    const c = this.game.canvas || this.game.renderer?.domElement;
    c?.animate?.([{ transform: 'translate(0,0)' }, { transform: 'translate(-9px,4px)' }, { transform: 'translate(8px,-5px)' },
      { transform: 'translate(-6px,-3px)' }, { transform: 'translate(5px,4px)' }, { transform: 'translate(0,0)' }], { duration: 260, easing: 'linear' });
    this.el?.animate?.([{ marginLeft: '0px' }, { marginLeft: '-9px' }, { marginLeft: '8px' }, { marginLeft: '-5px' }, { marginLeft: '0px' }], { duration: 260 });
  }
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
      this.next += 60 / this.bpm(now);
    }
    // a click you let pass
    for (const bt of this.beats) if (!bt.judged && now > bt.at + WIN) {
      bt.judged = true;
      if (!bt.shot) { this.streak = 0; this.last = 'missed a click'; this.flash = { text: 'missed the click', ok: false, at: now }; this.bad(); }
    }
    // keep the gun loaded: the tempo needs taps, not reloads
    if (w.ammo < 5 && !w.def.melee) { if (w.reloading) w.reloadEnd = 0; w.ammo = w.def.mag; }
  }
  // a shot of yours: on the click, accurate, and after a strafe?
  onShot(now, info, silent = false) {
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
    if (ok) { this.streak++; this.best = Math.max(this.best, this.streak); this.last = `✓ on the click (${dtMin >= 0 ? '+' : ''}${Math.round(dtMin * 1000)} ms)`; if (!silent) this.good(); }
    else { this.streak = 0; this.last = `✗ ${why}`; this.bad(); }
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
    else fl.textContent = '';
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
    this.intro();
  }

  get step() { return STEPS[this.idx]; }
  dur() { return this.mins[this.idx] * 60; }
  prog() { return clamp01((this.game.now - this.t0) / (this.dur() * 0.9)); } // reaches the top at 90% of the step

  intro() {
    const g = this.game, s = this.step;
    this.phase = 'intro'; this.until = g.now + 5;
    this.ladder?.dispose(); this.ladder = null;
    this.inner?.dispose(); this.inner = null; this.tempo?.dispose(); this.tempo = null; g.lockMove = false;
    setWalls(g, { lane: s.id === 'B' }); // B: a sideways corridor so you can't circle the bot (A, D: free, slow tempos need room)
    g.player.spawn(...START, 180);
    g.setCenter(`Step ${s.id}: ${s.name}`, `${s.help} · ${this.mins[this.idx]} min`);
  }

  begin() {
    const g = this.game, s = this.step, k = () => this.prog();
    this.phase = 'run'; this.t0 = g.now; this.alarmAt = 0;
    g.setCenter('', '');
    const base = { reps: Infinity, quiet: true, startGap: 0.4 };
    if (s.id === 'A') this.tempo = new Tempo(g, 40, 85, this.dur() * 0.75);
    if (s.id === 'B') this.inner = new Drill(g, 'evade', { ...base, lane: true, botAim: 'neck', botFire: { len: [2, 5], pause: 0.35 }, limit: Infinity, params: () => BOT_PRESETS.medium, levelName: () => 'Medium' });
    if (s.id === 'C') { this.inner = new Drill(g, 'dodge', { ...base, limit: 4, level: () => lerpLevel(EASY0, LEVELS.hard, k()), levelName: () => `${Math.round(k() * 100)}%` }); g.lockMove = true; } // C: you can't move, only aim
    if (s.id === 'D') {
      this.tempo = new Tempo(g, 35, 70, this.dur() * 0.75);
      this.inner = new Drill(g, 'dodge', { ...base, limit: 8, multi: true, silent: true, level: () => lerpLevel(EASY0, LEVELS.easy, k()), levelName: () => 'Easy' });
    }
    if (s.id === 'E') this.inner = new Drill(g, 'duel', { ...base, limit: 4, fireGap: () => 0.6, level: () => lerpLevel(LEVELS.easy, LEVELS.hard, k()), params: () => lerpParams(BOT_PRESETS.easy, BOT_PRESETS.hard, k()), levelName: () => `${Math.round(k() * 100)}%` });
    if (s.id === 'F') this.ladder = new SprayLadder(g, { inFull: true });
    // for the feedback page: each bot as [seconds into the step, result (1 kill / 0.5 body on tempo / 0 miss or time up /
    // -1 it killed you), ms to the headshot or null, difficulty 0..1]
    this.events = []; this.bLives = []; this.bRaw = []; this.bCount = 0; this.bLook = 0; this.bTicks = 0; this.looking = false;
    if (this.inner) {
      const fin = this.inner.finish.bind(this.inner);
      this.inner.finish = (ok, label, extra = {}) => {
        this.events.push([+(g.now - this.t0).toFixed(2), extra.half ? 0.5 : ok ? 1 : extra.died ? -1 : 0, ok && extra.t != null ? Math.round(extra.t * 1000) : null, +this.prog().toFixed(2)]);
        if (s.id === 'B') { this.bLives.push(this.bCount); this.bRaw.push(extra.t ?? 0); this.bCount = 0; } // B: a death ends a life
        return fin(ok, label, extra);
      };
    }
  }

  tick() {
    const g = this.game, now = g.now;
    if (this.phase === 'intro') { if (now >= this.until) this.begin(); return; }
    if (this.phase === 'between') { if (now >= this.until) { if (this.idx < STEPS.length - 1) { this.idx++; this.intro(); } else this.finish(); } return; }
    if (this.phase !== 'run') return;
    this.inner?.tick();
    this.tempo?.tick(now);
    if (this.step.id === 'B') { this.alarm(now); this.lookTick(); }
    if (this.ladder) { this.ladder.tick(); if (this.ladder.over) this.endStep(); return; } // its own clock
    if (now - this.t0 >= this.dur()) this.endStep();
  }

  // B: is your crosshair inside the circle around the bot? Your life's time only counts while it is
  lookTick() {
    const g = this.game, p = g.player, b = this.inner?.bots[0];
    this.looking = false;
    if (!b?.alive || !p.alive || this.inner.phase !== 'live') return;
    const c = b.headPos().clone().lerp(b.chestPos(), 0.5), eye = p.eyePos(), a = anglesTo(eye, c), dist = eye.distanceTo(c);
    const err = Math.hypot(angleDiff(a.yaw, p.yaw), a.pitch - p.pitch), lim = Math.atan(LOOK_R / Math.max(50, dist)) / D2R;
    this.looking = err <= lim;
    this.bTicks++;
    if (this.looking) { this.bCount += 1 / 64; this.bLook++; }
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
    if (this.events?.length) r.ev = this.events;
    if (s.id === 'B') {
      // a life's time = the time you spent looking inside the circle (raw = how long you were alive)
      const lives = [...this.bLives], raw = [...this.bRaw];
      if (this.inner.rep && g.player.alive) { lives.push(this.bCount); raw.push(g.now - this.inner.rep.t0); } // the life still going when time ran out
      r.look = this.bTicks ? Math.round(100 * this.bLook / this.bTicks) : null; r.rawLives = raw.map(x => +x.toFixed(2));
      r.deaths = set.length; r.lives = lives.map(x => +x.toFixed(2)); r.longest = Math.max(0, ...lives); r.avgLife = avg(lives);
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
    if (this.ladder) { Object.assign(r, this.ladder.result()); this.ladder.dispose(); this.ladder = null; }
    this.results[s.id] = r;
    this.inner?.dispose(); this.inner = null;
    this.tempo?.dispose(); this.tempo = null; this.danger = 0;
    this.phase = 'between'; this.until = g.now + 5;
    g.setCenter(`Step ${s.id} done`, stepLine(s.id, r), '#7dff9a');
  }

  // a run is kept twice: in this browser (localStorage 'fullHist', the last 100) and on disk
  // (research/demos/full/rNNN.json, every run; the feedback page reads both, so clearing the browser loses nothing)
  save(partial) {
    const g = this.game;
    if (this.saved || !Object.keys(this.results).length) return;
    this.saved = true;
    const rec = { version: 2, date: this.date, sens: g.settings.sens, len: g.settings.fullLen || 'normal', partial: partial || undefined, results: this.results };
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
    if (this.phase !== 'done') this.save(true); // quit midway: keep the steps you finished
    this.ladder?.dispose(); this.ladder = null;
    this.inner?.dispose(); this.inner = null; this.tempo?.dispose(); this.tempo = null; this.timerEl?.remove(); this.timerEl = null; this.ringEl?.remove(); this.ringEl = null; this.offEl?.remove(); this.offEl = null; this.done = true; }

  // events from main.js
  onShot(now, hit, info) {
    if (this.phase !== 'run') return true;
    if (this.ladder) return this.ladder.onShot(now, hit);
    if (this.step.id === 'D') return this.tempoShot(now, hit, info);
    this.tempo?.onShot(now, info);
    return this.inner ? this.inner.onShot(now, hit, info) : true;
  }
  // D: only a tap that's on tempo and accurate can hit. Headshot = kill; body = half a kill (ends the bot too)
  tempoShot(now, hit, info) {
    const T = this.tempo, inner = this.inner, onTempo = T.onShot(now, info, true);
    if (!onTempo) return inner.onShot(now, { ...hit, bot: null, group: null }, info); // doesn't count, whatever it hit (the buzz came from the judge)
    const mine = hit?.bot && inner.bots.includes(hit.bot), part = mine ? hit.group : null;
    const live = inner.phase === 'live' && inner.rep && !inner.rep.hidden;
    if (!live || !part) { T.knock(); return inner.onShot(now, hit, info); }
    if (part === 'head') { T.good(); return inner.onShot(now, hit, info); }
    T.half();
    inner.onShot(now, { ...hit, bot: null, group: null }, info);          // logged as a miss of the head…
    if (inner.phase === 'live') inner.finish(false, `½ body shot on tempo (${part})`, { half: true, prev: inner.rep.prev }); // …and scores half
    return true;
  }
  onKill(bot, head) { this.inner?.onKill(bot, head); }
  onBotShot(bot, hit) { this.inner?.onBotShot(bot, hit); }

  // B: the circle around the bot, green while your crosshair is in it (counting), red outside (paused)
  drawRing() {
    const g = this.game;
    if (g.headless || typeof document === 'undefined') return;
    const b = this.inner?.bots[0], menu = document.getElementById('menu')?.classList.contains('hidden') === false;
    const show = this.phase === 'run' && this.step.id === 'B' && b?.alive && g.player.alive && this.inner.phase === 'live' && !menu;
    let el = this.ringEl;
    if (!show) { if (el) el.style.display = 'none'; return; }
    if (!el) {
      el = this.ringEl = document.createElement('div');
      el.style.cssText = 'position:fixed;left:0;top:0;pointer-events:none;z-index:6;border-radius:50%;box-sizing:border-box;font:700 13px system-ui,sans-serif;text-shadow:0 1px 2px #000';
      el.innerHTML = '<div class="lbl" style="position:absolute;left:50%;top:100%;transform:translateX(-50%);margin-top:6px;white-space:nowrap"></div>';
      document.body.appendChild(el);
      this.offEl = document.createElement('div');
      this.offEl.style.cssText = 'position:fixed;left:50%;top:38%;transform:translateX(-50%);pointer-events:none;z-index:6;font:800 22px system-ui,sans-serif;color:#ff6b6b;text-shadow:0 2px 4px #000';
      document.body.appendChild(this.offEl);
    }
    const cam = g.camera, c = b.headPos().clone().lerp(b.chestPos(), 0.5), v = c.clone().project(cam);
    const cw = g.canvas.clientWidth, ch = g.canvas.clientHeight, rect = g.canvas.getBoundingClientRect();
    const dist = cam.position.distanceTo(c), behind = v.z > 1;
    const rpx = (Math.tan(Math.atan(LOOK_R / Math.max(50, dist))) / Math.tan(cam.fov * D2R / 2)) * ch / 2;
    const x = rect.left + (v.x + 1) / 2 * cw, y = rect.top + (1 - v.y) / 2 * ch;
    const on = this.looking, col = on ? '#7dff9a' : '#ff6b6b';
    el.style.display = behind ? 'none' : '';
    el.style.width = el.style.height = `${2 * rpx}px`;
    el.style.transform = `translate(${x - rpx}px, ${y - rpx}px)`;
    el.style.border = `${on ? 3 : 4}px ${on ? 'solid' : 'dashed'} ${col}`;
    el.style.boxShadow = on ? '0 0 14px rgba(125,255,154,.45), inset 0 0 14px rgba(125,255,154,.25)' : 'none';
    el.style.background = on ? 'rgba(125,255,154,.06)' : 'rgba(255,107,107,.05)';
    const lbl = el.querySelector('.lbl'); lbl.textContent = on ? `${(this.bCount || 0).toFixed(1)} s` : 'PAUSED'; lbl.style.color = col;
    this.offEl.style.display = on ? 'none' : '';
    this.offEl.textContent = behind ? '↺ turn to the bot: time paused' : 'Aim inside the circle: time paused';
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
    this.drawTimer(now); this.drawRing();
    if (this.phase === 'run') {
      if (this.ladder) { this.ladder.drawSign(); live += `<div>${this.ladder.line()}</div>`; }
      if (this.tempo) { live += `<div>${this.tempo.line(now)}</div>`; this.tempo.draw(now); }
      const set = this.inner?.set || [];
      if (s.id === 'B') {
        const alive = this.inner?.rep && g.player.alive ? this.bCount || 0 : 0, longest = Math.max(alive, ...(this.bLives || []));
        const d = this.danger || 0;
        live += `<div>Counted <b>${alive.toFixed(1)} s</b> ${this.looking ? '<span class="ok">● counting</span>' : '<span class="no">● paused: look at the bot</span>'} · longest ${longest.toFixed(1)} s · deaths ${set.length} · health ${Math.max(0, Math.ceil(g.player.health))}</div>
          <div>Danger <span style="display:inline-block;width:120px;height:8px;background:#333;vertical-align:middle"><span style="display:block;height:8px;width:${Math.round(120 * d)}px;background:${d > 0.7 ? '#ff6b6b' : '#f0a63a'}"></span></span></div>`;
      } else if (this.inner) {
        const r = this.inner.rep, ok = set.filter(x => x.ok).length;
        let rep = '';
        if (r && this.inner.phase === 'live') {
          if (r.hidden) rep = 'Behind the wall…';
          else if (r.missedAt != null) rep = '<span class="no">Out of bullets</span>';
          else { const l = Math.max(0, r.limit - (now - r.t0)), nf = g.player.weapon.nextFire - now; rep = `${l.toFixed(1)} s${s.id === 'E' && nf > 0 ? ` · next shot in ${nf.toFixed(1)} s` : ''}`; }
        }
        live += `<div>${s.id === 'E' ? 'Won' : 'Kills'} <b>${ok} / ${set.length}</b>${this.inner.levelName ? ` · bot ${this.inner.levelName()}` : ''}${rep ? ` · ${rep}` : ''}</div>`;
        const last = this.inner.recent[0];
        if (last) live += `<div class="${last.ok ? 'ok' : 'no'}">${last.ok ? '✓' : '✗'} ${last.label}</div>`;
      }
    }
    return {
      score: 'Full drill',
      timer: `Step ${s.id} / F · ${this.phase === 'run' ? mmss(left) + ' left' : this.phase === 'intro' ? 'get ready' : ''}`,
      drill: `<h4>Step ${s.id}: ${s.name}</h4><div class="k">${s.help}</div><div style="margin-top:4px">${live}</div>`,
    };
  }
}

function stepLine(id, r) {
  if (r.tempo && id === 'A') { const t = r.tempo; return `${t.good} good taps out of ${t.clicks} clicks · best streak ${t.best} · peak ${t.peakBpm} BPM`; }
  if (id === 'F') return `${r.passed} sprays passed, ${r.fails} failed · longest ${r.reached} bullets`;
  if (id === 'B') return `longest life ${r.longest.toFixed(1)} s · average ${r.avgLife?.toFixed(1) ?? '—'} s · ${r.deaths} deaths${r.look != null ? ` · looking at it ${r.look}% of the time` : ''}`;
  const base = `${r.wins} / ${r.reps} ${id === 'E' ? 'won' : 'kills'}${r.half ? ` + ${r.half} half (body)` : ''}`;
  return r.tempo ? `${base} · ${r.tempo.good} good taps out of ${r.tempo.clicks} clicks` : base;
}

// ---------------------------------------------------------------- results (menu)
export function showFullReport() {
  const el = document.getElementById('full-report');
  if (!el) return;
  let hist = []; try { hist = JSON.parse(localStorage.getItem('fullHist') || '[]'); } catch { /* ignore */ }
  if (!hist.length) { el.innerHTML = '<p class="note">No results yet. Press Play: about 14 minutes (Normal).</p>'; return; }
  const h = hist[0], R = h.results;
  const rows = STEPS.filter(s => R[s.id]).map(s => {
    const r = R[s.id];
    let detail = '';
    if (s.id === 'A' || s.id === 'D') {
      const t = r.tempo;
      detail = `good taps ${t.good} / ${t.clicks} clicks (${pct(t.good, t.clicks)}) · best streak ${t.best} · peak ${t.peakBpm} BPM · timing ±${t.timing != null ? Math.round(t.timing * 1000) : '—'} ms<br>
        <span class="k">wrong: moving ${t.moving} · early ${t.early} · late ${t.late} · off the beat ${t.off} · no strafe ${t.noStrafe} · double ${t.double} · clicks with no shot ${t.missedClicks}</span>`;
      if (s.id === 'D') detail = `headshots ${r.wins} · body shots (½) ${r.half || 0} · out of ${r.reps} bots · score ${pct(r.wins + 0.5 * (r.half || 0), r.reps)}<br>` + detail;
    } else if (s.id === 'F') {
      detail = ladderLine(r);
    } else if (s.id === 'B') {
      detail = `longest life <b>${r.longest.toFixed(1)} s</b> · average ${r.avgLife?.toFixed(1) ?? '—'} s · ${r.deaths} deaths · its hit rate ${pct(r.hits, r.shots)}`;
    } else {
      detail = `${s.id === 'E' ? 'won' : 'kills'} <b>${r.wins} / ${r.reps}</b> (${pct(r.wins, r.reps)}) · first half ${r.firstHalf[0]} / ${r.firstHalf[1]}, second half (harder) ${r.secondHalf[0]} / ${r.secondHalf[1]}${r.time != null ? ` · ${Math.round(r.time * 1000)} ms to the headshot` : ''}${r.mistakes ? ` · shots during its mistakes ${r.caught} / ${r.mistakes}` : ''}${s.id === 'E' ? ` · deaths ${r.deaths}` : ''}`;
    }
    return `<tr><td><b>${s.id}</b> ${s.name}<br><span class="k">${r.mins} min</span></td><td>${detail}</td></tr>`;
  }).join('');
  const past = hist.slice(0, 6).map(x => `<tr><td>${new Date(x.date).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td>${STEPS.map(s => { const r = x.results[s.id]; if (!r) return '<td>—</td>'; return `<td>${s.id === 'A' ? pct(r.tempo.good, r.tempo.clicks) : s.id === 'B' ? r.longest.toFixed(1) + ' s' : s.id === 'F' ? r.passed ?? '—' : pct(r.wins + 0.5 * (r.half || 0), r.reps)}</td>`; }).join('')}</tr>`).join('');
  el.innerHTML = `<div class="ac-report"><div class="k">${new Date(h.date).toLocaleString()} · sensitivity ${(+h.sens).toFixed(2)} · ${h.len}</div>
    <table class="ac-t" style="margin-top:6px">${rows}</table>
    <table class="ac-t" style="margin-top:8px"><tr class="k"><td>Recent</td><td>A good taps</td><td>B longest life</td><td>C kills</td><td>D kills</td><td>E won</td><td>F sprays</td></tr>${past}</table></div>`;
}
