// Aim check (Exercises): finds what makes your aim struggle, on real bot movement. Movement is locked; you only
// aim. About 3 minutes.
//
// 24 segments in random order: 8 kinds of bot movement x 3 ranges (close ~6 m, mid ~15 m, long ~30 m). The bot
// stands still for a moment (find its head), then moves for 5 s: keep your crosshair on its head. No shooting.
// Each segment puts the bot somewhere else (up to 25 degrees either side of where you started), so your hand
// works all over the mousepad.
//   run     full-speed runs across, turning at the ends      adadS   short ADAD (0.18-0.32 s legs)
//   adadL   long ADAD (0.5-0.9 s)                             adadR   unpredictable ADAD with sudden stops
//   walk    shift-walk strafes                                crouch  strafes with crouch spam
//   jump    strafes with jumps                                stopgo  runs, counter-strafes to a stop, runs again
// The bot moves with the real movement physics (acceleration, friction, crouch / walk speeds, jumps).
//
// Measured every tick (64 Hz): the head's and your crosshair's angles. Per segment: time on the head, mean error,
// lag (how far behind you follow). Across all of it:
//   by movement and range   the matrix of time on the head
//   by direction            when the head moves left / right / up / down: how far behind you are, your error, and
//                           stalls (your crosshair stops while the head keeps moving: the wrist blocking)
//   reversals               how far you carry on past the point where it turned, and how long you take to turn back
//   stops                   how long you take to settle on the head once it stops
//   crouch / jump           your height error while its head drops or rises
//   hand position           your error with the crosshair far left / left / centre / right / far right of where you
//                           started (where your hand sits on the pad), relative to your usual error
// Report in the menu, compared with your previous check; the raw recording also goes to research/demos/aimcheck/
// when served by serve.py.
import { Bot } from './bot/index.js';
import { BOT_PRESETS } from './config.js';
import { anglesTo, angleDiff, dirFromAngles } from './physics.js';
import { counterStrafe } from './bot/movement.js';
import { moveBox } from './maps.js';
import { BRIEFS } from './brief.js';

export const PATTERNS = {
  run: 'Runs across', adadS: 'Short ADAD', adadL: 'Long ADAD', adadR: 'Random ADAD + stops',
  walk: 'Walk strafes', crouch: 'Crouch spam', jump: 'Jump strafes', stopgo: 'Run, stop, run',
};
export const RANGES = { close: 236, mid: 590, long: 1180 }; // units (6 / 15 / 30 m)
const RANGE_NAME = { close: 'close (6 m)', mid: 'mid (15 m)', long: 'long (30 m)' };
const LEAD = 1.2, SECS = 5, HEAD = 4.3, DT = 1 / 64, VERSION = 2;
const HAND = [[-Infinity, -15, 'far left'], [-15, -5, 'left'], [-5, 5, 'centre'], [5, 15, 'right'], [15, Infinity, 'far right']];
const rnd = (a, b) => a + Math.random() * (b - a);
const mean = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const r2 = (v) => Math.round(v * 100) / 100;

export class AimCheck {
  constructor(game) {
    this.game = game;
    const p = game.player;
    moveBox(game.mapGroup, 'peekWall', -950, 1250);
    for (const t of ['laneW', 'laneE', 'laneS', 'laneN']) moveBox(game.mapGroup, t, 1200, 1200); // counter-strafe lane walls away
    p.spawn(0, -1000, 180);
    this.yaw0 = 180; this.pitch0 = 0;
    p.yaw = this.yaw0; p.pitch = this.pitch0;
    game.lockMove = true;
    const b = this.bot = new Bot(game, { ...BOT_PRESETS.easy }, 0xd9822b, 'rifle');
    b.passive = true; b.alive = false; b.mesh.visible = false;
    b.drillMove = (bot, now) => this.move(bot, now);
    game.bots.push(b);
    this.plan = [];
    for (const pat of Object.keys(PATTERNS)) for (const rg of Object.keys(RANGES)) this.plan.push({ pat, rg });
    for (let i = this.plan.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [this.plan[i], this.plan[j]] = [this.plan[j], this.plan[i]]; }
    this.segs = []; this.seg = null;
    this.phase = 'intro'; this.until = game.now + (game.headless ? 3 : 0);
    game.brief(BRIEFS[this.briefId]);
  }

  get briefId() { return 'check'; }
  dispose() { this.done = true; this.game.lockMove = false; }
  onKill() {}
  onBotShot() {}
  onShot() { return true; } // no bullets: only your crosshair is read

  // ---------------------------------------------------------------- per tick
  tick() {
    const g = this.game, now = g.now, p = g.player, b = this.bot;
    if (this.phase === 'intro' || this.phase === 'gap') { if (now >= this.until) this.startSeg(now); return; }
    if (this.phase !== 'track') return;
    b.preaimPoint.copy(p.eyePos()); b.preaimOff = { y: 0, p: 0 };
    const s = this.seg;
    if (now >= s.moveAt) {
      const a = anglesTo(p.eyePos(), b.headPos());
      s.s.push([r2(-angleDiff(a.yaw, this.yaw0)), r2(a.pitch - this.pitch0), r2(-angleDiff(p.yaw, this.yaw0)), r2(p.pitch - this.pitch0),
        Math.round(b.body.speed2d), r2(b.body.duck), b.body.onGround ? 0 : 1]);
    }
    if (now >= s.moveAt + (this.secs ?? SECS)) this.endSeg(now);
  }

  startSeg(now) {
    const g = this.game, p = g.player, b = this.bot, step = this.plan[this.segs.length], { pat, rg } = step;
    g.setCenter('', '');
    this.beforeSeg?.(step); // SensCal: switches the sensitivity
    const range = RANGES[rg] * rnd(0.9, 1.1), yawC = this.yaw0 + rnd(-25, 25), d = dirFromAngles(yawC, 0), eye = p.eyePos();
    const x = eye.x + d.x * range, z = eye.z + d.z * range;
    b.spawn(x, z, 'hold', { lookAt: eye }); b.preaimOff = { y: 0, p: 0 };
    const y = yawC * Math.PI / 180;
    this.seg = {
      pat, rg, range: Math.round(range), headR: Math.round(Math.atan(HEAD / range) * 180 / Math.PI * 1000) / 1000, moveAt: now + (this.lead ?? LEAD), s: [],
      // screen-right of the line to the bot (lateral axis) and the bot's sideways range
      c: [x, z], R: [Math.cos(y), -Math.sin(y)], B: Math.max(90, Math.min(260, range * Math.tan(12 * Math.PI / 180))),
      dir: Math.random() < 0.5 ? -1 : 1, until: 0, stopUntil: 0, crouchUntil: 0, crouchAt: 0, nextJump: 0, stopped: false,
    };
    this.phase = 'track';
  }

  endSeg(now) {
    const s = this.seg;
    this.segs.push({ pat: s.pat, rg: s.rg, range: s.range, headR: s.headR, s: s.s });
    this.bot.alive = false; this.bot.mesh.visible = false; this.seg = null;
    if (this.segs.length < this.plan.length) { this.phase = 'gap'; this.until = now + (this.gapAfter?.() ?? 0.6); }
    else this.finish();
  }

  // the bot's movement for the segment's pattern (Bot.drillMove)
  move(bot, now) {
    const s = this.seg, b = bot.body, max = bot.weapon.def.maxSpeed;
    if (!s || this.phase !== 'track' || now < s.moveAt) return { wx: 0, wz: 0, speed: 0 };
    const lat = (b.pos.x - s.c[0]) * s.R[0] + (b.pos.z - s.c[1]) * s.R[1];
    const legs = { adadS: [0.18, 0.32], adadL: [0.5, 0.9], adadR: [0.15, 0.8], walk: [0.6, 1.2], crouch: [0.4, 0.8], jump: [0.5, 0.9] }[s.pat];
    let wish = s.dir, walk = false, crouch = false, jump = false;
    if (s.pat === 'run') {
      if (lat > s.B) s.dir = -1; else if (lat < -s.B) s.dir = 1;
      wish = s.dir;
    } else if (s.pat === 'stopgo') {
      if (now >= s.until) {
        s.stopped = !s.stopped;
        s.until = now + (s.stopped ? rnd(0.3, 0.6) : rnd(0.35, 0.7));
        if (!s.stopped) s.dir = lat > s.B * 0.4 ? -1 : lat < -s.B * 0.4 ? 1 : (Math.random() < 0.5 ? -1 : 1);
      }
      if (s.stopped) return counterStrafe(bot);
      wish = s.dir;
    } else {
      if (now >= s.until) {
        s.dir = s.pat === 'adadR' && Math.random() < 0.3 ? s.dir : -s.dir;
        s.until = now + rnd(...legs);
        if (s.pat === 'adadR' && Math.random() < 0.25) s.stopUntil = now + rnd(0.1, 0.35);
      }
      if (lat > s.B) s.dir = -1; else if (lat < -s.B) s.dir = 1;
      wish = now < s.stopUntil ? 0 : s.dir;
      walk = s.pat === 'walk';
      if (s.pat === 'crouch') { if (now >= s.crouchAt) { s.crouchUntil = now + rnd(0.2, 0.45); s.crouchAt = s.crouchUntil + rnd(0.15, 0.4); } crouch = now < s.crouchUntil; }
      if (s.pat === 'jump' && b.onGround && now >= s.nextJump) { jump = true; s.nextJump = now + rnd(0.55, 0.95); }
    }
    if (!wish) return { ...counterStrafe(bot), crouch };
    return { wx: wish * s.R[0], wz: wish * s.R[1], speed: walk ? max * 0.52 : max, walk, crouch, jump };
  }

  // ---------------------------------------------------------------- the end
  finish() {
    const g = this.game;
    this.phase = 'done';
    const raw = { version: VERSION, date: new Date().toISOString(), sens: g.settings.sens, segs: this.segs };
    const rep = analyse(raw);
    const hist = loadHistory();
    hist.unshift({ version: VERSION, date: raw.date, report: rep });
    hist.length = Math.min(hist.length, 10);
    saveHistory(hist);
    if (!g.headless) {
      const n = (+localStorage.getItem('aimCheckN') || 0) + 1; localStorage.setItem('aimCheckN', n);
      fetch('/demo', { method: 'POST', headers: { 'X-Demo': `aimcheck/r${String(n).padStart(3, '0')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...raw, report: rep }) }).catch(() => {});
    }
    this.report = rep;
    showReport();
    g.setCenter('Aim check done', 'Your report is in the menu (Esc).');
    if (!g.headless && document.pointerLockElement) document.exitPointerLock();
  }

  hud() {
    const n = this.segs.length, N = this.plan.length, s = this.seg;
    const what = this.phase === 'intro' ? 'Get ready'
      : this.phase === 'done' ? 'Done: press Esc for your report'
        : s ? `<b>${PATTERNS[s.pat]}</b>, ${RANGE_NAME[s.rg]}. ${this.game.now < s.moveAt ? 'Find its head…' : '<b>Stay on the head</b>'}` : 'Next…';
    return { score: 'Aim check', timer: `${Math.min(n + 1, N)} / ${N}`, drill: `<h4>Aim check</h4><div>${what}</div><div class="k" style="margin-top:4px">Track the head. No shooting, movement is locked.</div>` };
  }
}

// ---------------------------------------------------------------- analysis
// one segment: per tick [head x, head y, crosshair x, crosshair y] (screen degrees, x right / y up), bot speed,
// duck, airborne
function analyseSeg(seg) {
  const S = seg.s, n = S.length, R = seg.headR;
  if (n < 40) return null;
  const hx = S.map(r => r[0]), hy = S.map(r => r[1]), cx = S.map(r => r[2]), cy = S.map(r => r[3]);
  const err = S.map((r, i) => Math.hypot(cx[i] - hx[i], cy[i] - hy[i]));
  // lag: the delay that lines your crosshair up best with the head's path
  let k = 0, kE = Infinity;
  for (let t = 0; t <= 25; t++) { let e = 0; for (let i = t; i < n; i++) e += Math.hypot(cx[i] - hx[i - t], cy[i] - hy[i - t]); e /= n - t; if (e < kE) { kE = e; k = t; } }
  const lf = err.map((e, i) => i >= k ? Math.hypot(cx[i] - hx[i - k], cy[i] - hy[i - k]) : e); // error with the lag taken out
  const vx = hx.map((v, i) => i > 0 && i < n - 1 ? (hx[i + 1] - hx[i - 1]) / (2 * DT) : 0), vy = hy.map((v, i) => i > 0 && i < n - 1 ? (hy[i + 1] - hy[i - 1]) / (2 * DT) : 0);
  const ux = cx.map((v, i) => i > 0 ? (cx[i] - cx[i - 1]) / DT : 0), uy = cy.map((v, i) => i > 0 ? (cy[i] - cy[i - 1]) / DT : 0);
  // reversals of the head's sideways motion (it was really moving before)
  const turns = [];
  for (let i = 4; i < n - 1; i++) if (Math.sign(vx[i]) !== Math.sign(vx[i - 1]) && Math.abs(vx[i - 4]) > 3 * R / 0.3) turns.push(i);
  const nearTurn = new Uint8Array(n); for (const j of turns) for (let t = Math.max(0, j - 8); t < Math.min(n, j + 8); t++) nearTurn[t] = 1;
  const mk = () => ({ lag: [], err: [], stalls: 0, ticks: 0 });
  const dirs = { left: mk(), right: mk(), up: mk(), down: mk() }, run = { left: 0, right: 0, up: 0, down: 0 };
  const minV = Math.max(1.5, R * 4); // the head is really moving (deg/s): ~1 head-width every 1/4 s
  for (let i = 1; i < n - 1; i++) {
    const sp = Math.hypot(vx[i], vy[i]);
    if (sp < minV) { for (const d in run) run[d] = 0; continue; }
    const d = Math.abs(vx[i]) >= Math.abs(vy[i]) ? (vx[i] > 0 ? 'right' : 'left') : (vy[i] > 0 ? 'up' : 'down'), D = dirs[d];
    D.ticks++; D.err.push(lf[i]);
    const along = ((cx[i] - hx[i]) * vx[i] + (cy[i] - hy[i]) * vy[i]) / sp; // < 0: behind
    if (!nearTurn[i]) D.lag.push(Math.max(-0.1, Math.min(0.5, -along / sp)));
    // stall: the head moves but your crosshair (lag-shifted) moves less than a quarter of that, 3+ ticks
    const j = i - k;
    if (j > 0 && !nearTurn[j] && (d === 'left' || d === 'right')) {
      const vs = Math.hypot(vx[j], vy[j]), mv = vs > 0 ? (ux[i] * vx[j] + uy[i] * vy[j]) / vs : 0;
      if (vs > minV * 1.5 && mv < 0.25 * vs) { run[d]++; if (run[d] === 3) D.stalls++; } else run[d] = 0;
    }
  }
  // reversals: how far past the turning point you carry on, and when your crosshair turns back
  const revOver = [], revTurn = [];
  for (const j of turns) {
    const sg = Math.sign(vx[j - 3]); let o = 0, turned = null;
    for (let t = j; t < Math.min(n, j + 25); t++) { o = Math.max(o, (cx[t] - hx[j]) * sg); if (turned === null && ux[t] * sg < 0) turned = (t - j) * DT; }
    revOver.push(o / (2 * R)); if (turned !== null) revTurn.push(turned);
  }
  // stops: the bot was running and stops; time until your crosshair settles on the head (3 ticks within 1.5 heads)
  const settle = [];
  for (let i = 10; i < n; i++) if (S[i][4] < 40 && S[i - 1][4] >= 40 && Math.max(...S.slice(i - 10, i).map(r => r[4])) > 150) {
    let t = i, ok = 0;
    for (; t < Math.min(n, i + 40); t++) { if (err[t] < R * 1.5) { if (++ok >= 3) break; } else ok = 0; }
    settle.push(ok >= 3 ? (t - 2 - i) * DT : 0.65);
  }
  // height: with the head lowered (crouching) or in the air vs standing on the ground, lag taken out
  const vChange = [], vSteady = [];
  for (let i = 0; i < n; i++) { const j = i - Math.min(i, k), ch = S[j][5] > 0.3 || S[j][6]; (ch ? vChange : vSteady).push(Math.abs(cy[i] - hy[j]) / R); }
  // hand position, by where your crosshair is: error (lag taken out) relative to this segment's median, and shake
  // (how far your crosshair wobbles around its own smoothed path, minus the head's own wobble), in head-widths
  const med = median(lf) || 1e-3, hand = HAND.map(() => []), shake = HAND.map(() => []);
  for (let i = 0; i < n; i++) {
    const b = HAND.findIndex(([a, z]) => cx[i] >= a && cx[i] < z);
    hand[b].push(lf[i] / med);
    if (i >= 3 && i < n - 3) {
      const sm = (a) => (a[i - 3] + a[i - 2] + a[i - 1] + a[i] + a[i + 1] + a[i + 2] + a[i + 3]) / 7;
      const w = Math.hypot(cx[i] - sm(cx), cy[i] - sm(cy)) - Math.hypot(hx[i] - sm(hx), hy[i] - sm(hy));
      shake[b].push(Math.max(0, w) / (2 * R));
    }
  }
  return {
    pat: seg.pat, rg: seg.rg, headR: R, on: err.filter(e => e <= R).length / n, near: err.filter(e => e <= R * 3).length / n,
    err: mean(err) / R, lag: k * DT, dirs, revOver, revTurn, settle, vChange: mean(vChange), vSteady: mean(vSteady), hand, shake,
  };
}

export function analyse(raw) {
  const A = raw.segs.map(analyseSeg).filter(Boolean);
  const pick = (f) => A.filter(f);
  const matrix = {};
  for (const p of Object.keys(PATTERNS)) { matrix[p] = {}; for (const r of Object.keys(RANGES)) { const a = pick(x => x.pat === p && x.rg === r); matrix[p][r] = a.length ? { on: mean(a.map(x => x.on)), near: mean(a.map(x => x.near)), lag: mean(a.map(x => x.lag)) } : null; } }
  const byPat = Object.keys(PATTERNS).map(p => { const a = pick(x => x.pat === p); return { id: p, name: PATTERNS[p], on: mean(a.map(x => x.on)), near: mean(a.map(x => x.near)), lag: mean(a.map(x => x.lag)) }; });
  const byRange = Object.keys(RANGES).map(r => { const a = pick(x => x.rg === r); return { id: r, name: RANGE_NAME[r], on: mean(a.map(x => x.on)), near: mean(a.map(x => x.near)), lag: mean(a.map(x => x.lag)) }; });
  const dirs = {};
  for (const d of ['left', 'right', 'up', 'down']) {
    const all = A.map(x => x.dirs[d]), ticks = all.reduce((s, v) => s + v.ticks, 0);
    dirs[d] = { lag: median(all.flatMap(v => v.lag)), err: mean(all.flatMap(v => v.err)), stalls: ticks && (d === 'left' || d === 'right') ? all.reduce((s, v) => s + v.stalls, 0) / (ticks * DT) * 60 : null, secs: ticks * DT };
  }
  const rev = Object.keys(RANGES).map(r => { const a = pick(x => x.rg === r); return { id: r, over: mean(a.flatMap(x => x.revOver)), turn: median(a.flatMap(x => x.revTurn)), n: a.reduce((s, x) => s + x.revOver.length, 0) }; });
  const settles = A.flatMap(x => x.settle);
  const stops = { settle: median(settles), slow: settles.length ? settles.filter(t => t > 0.35).length / settles.length : null, n: settles.length };
  const vert = {};
  for (const p of ['crouch', 'jump']) { const a = pick(x => x.pat === p); vert[p] = { change: mean(a.map(x => x.vChange).filter(v => v != null)), steady: mean(a.map(x => x.vSteady).filter(v => v != null)) }; }
  const hand = HAND.map(([, , name], i) => { const v = A.flatMap(x => x.hand[i]); return { name, ratio: median(v), shake: mean(A.flatMap(x => x.shake[i])), secs: v.length * DT }; });
  const side = [dirs.left, dirs.right], dsecs = side.reduce((s, d) => s + d.secs, 0);
  const sum = { on: mean(A.map(x => x.on)), near: mean(A.map(x => x.near)), lag: mean(A.map(x => x.lag)), settle: stops.settle,
    stalls: dsecs ? side.reduce((s, d) => s + (d.stalls || 0) * d.secs, 0) / dsecs : null };
  const rep = { version: VERSION, sum, matrix, byPat, byRange, dirs, rev, stops, vert, hand };
  rep.findings = findings(rep);
  return rep;
}

// plain-word findings, the strongest first, one line per kind of problem
function findings(r) {
  const out = [], add = (kind, score, text, label) => out.push({ kind, score, text, label });
  const pc = (v) => `${Math.round(v * 100)}%`, ms = (t) => `${Math.round(t * 1000)} ms`;
  // movements and ranges
  const pats = r.byPat.filter(p => p.on != null), medOn = median(pats.map(p => p.on));
  for (const p of pats) if (medOn > 0 && p.on < medOn * 0.7 && medOn - p.on > 0.06) add('pat', (medOn - p.on) * 6, `<b>${p.name}</b> is your hardest movement: ${pc(p.on)} on the head vs ${pc(medOn)} for a typical one.`, p.name);
  const rgOn = Object.fromEntries(r.byRange.map(x => [x.id, x.on]));
  for (const p of Object.keys(r.matrix)) for (const g of Object.keys(r.matrix[p])) {
    const c = r.matrix[p][g];
    if (c && rgOn[g] > 0 && c.on < rgOn[g] * 0.5 && rgOn[g] - c.on > 0.08) add('cell', (rgOn[g] - c.on) * 5, `<b>${PATTERNS[p]} at ${RANGE_NAME[g]}</b> breaks your tracking: ${pc(c.on)} on the head vs ${pc(rgOn[g])} for that range.`, `${PATTERNS[p]} ${g}`);
  }
  const close = r.byRange.find(x => x.id === 'close'), mid = r.byRange.find(x => x.id === 'mid');
  if (close?.lag != null && mid?.lag != null && close.lag > mid.lag + 0.04) add('close', (close.lag - mid.lag) * 15, `<b>Close range</b> is where you fall behind: ${ms(close.lag)} late at 6 m vs ${ms(mid.lag)} at 15 m (the head crosses your screen much faster).`);
  // directions
  const L = r.dirs.left, Rt = r.dirs.right;
  if (L.lag != null && Rt.lag != null && Math.abs(L.lag - Rt.lag) > 0.03) {
    const [w, b, wn] = L.lag > Rt.lag ? [L, Rt, 'left'] : [Rt, L, 'right'];
    add('side', Math.abs(L.lag - Rt.lag) * 20, `When the head moves to the <b>${wn}</b> you follow ${ms(w.lag)} behind, vs ${ms(b.lag)} when it goes ${wn === 'left' ? 'right' : 'left'}: moving your hand ${wn} is slower.`);
  }
  for (const [d, D] of Object.entries(r.dirs)) if (D.stalls != null && D.secs > 3 && D.stalls > 8) add('stall', D.stalls / 8, `Your crosshair <b>stalls</b> ${D.stalls.toFixed(0)} times a minute while the head moves <b>${d}</b>: the hand stops or pulls back for a moment, then bursts to catch up (tracking in bursts instead of matching its speed: the \"wrist block\" feeling).`, d);
  // reversals
  for (const v of r.rev) if (v.over != null && v.n >= 4 && v.over > 1.2) add('rev', v.over, `At <b>${RANGE_NAME[v.id]}</b>, when it changes direction you carry on <b>${v.over.toFixed(1)} head-widths</b> past it${v.turn != null ? ` and take ${ms(v.turn)} to turn back` : ''}: you follow the movement instead of reading the turn.`, v.id);
  // stops
  if (r.stops.settle != null && r.stops.n >= 3 && r.stops.settle > 0.22) add('stop', r.stops.settle * 8, `When it <b>stops</b>, you need ${ms(r.stops.settle)} to settle on its head${r.stops.slow ? ` (over 350 ms ${pc(r.stops.slow)} of the time)` : ''}. That's exactly when a player shoots you.`);
  // crouch / jump
  for (const [p, v] of Object.entries(r.vert)) if (v.change != null && v.steady != null && v.change > v.steady * 1.7 && v.change - v.steady > 0.5) add('vert' + p, v.change / v.steady, `When it <b>${p === 'crouch' ? 'crouches' : 'jumps'}</b>, your height is off by ${v.change.toFixed(1)} head-widths vs ${v.steady.toFixed(1)} when it stands: you don't follow the head ${p === 'crouch' ? 'down' : 'up and down'}.`);
  // hand position
  const centre = r.hand[2]?.ratio, cShake = r.hand[2]?.shake;
  for (const h of r.hand) {
    if (h.secs < 4) continue;
    const er = centre && h.ratio != null ? h.ratio / centre : 1, sh = cShake && h.shake != null ? (h.shake + 0.02) / (cShake + 0.02) : 1;
    if (er > 1.3 || sh > 1.6) add('hand', Math.max(er, sh / 1.3), `With your crosshair <b>${h.name}</b> of where you started, ${sh > 1.6 ? `your aim <b>shakes</b> ${sh.toFixed(1)}× more than in the centre` : ''}${sh > 1.6 && er > 1.3 ? ' and ' : ''}${er > 1.3 ? `your error is ${Math.round((er - 1) * 100)}% bigger than in the centre` : ''}: a <b>cranky angle</b>, your hand sits awkwardly on the pad there.`, h.name);
  }
  if (r.sum.lag != null && r.sum.lag > 0.13) add('lag', r.sum.lag * 8, `Overall you track ${ms(r.sum.lag)} behind the head: you react to where it was instead of following where it goes.`);
  out.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const f of out) {
    if (kept.some(k => k.kind === f.kind)) continue;
    const others = out.filter(o => o.kind === f.kind && o !== f && o.label).map(o => o.label);
    kept.push({ kind: f.kind, text: f.text + (others.length ? ` <span class="k">(also ${others.join(', ')})</span>` : '') });
  }
  const res = kept.slice(0, 8).map(k => k.text);
  if (!res.length) res.push('No clear weak spot: your tracking is even across movements, ranges and directions.');
  return res;
}

// ---------------------------------------------------------------- history + report
export function loadHistory() { try { return JSON.parse(localStorage.getItem('aimCheck') || '[]').filter(h => h.version === VERSION); } catch { return []; } }
function saveHistory(h) { try { localStorage.setItem('aimCheck', JSON.stringify(h)); } catch { /* full or private */ } }

export function showReport() {
  const el = document.getElementById('aimcheck-report');
  if (!el) return;
  const h = loadHistory();
  el.innerHTML = h.length ? reportHtml(h[0].report, h[1]?.report, h[0].date) : '<p class="note">No aim check yet. Press Play: about 3 minutes.</p>';
}

function reportHtml(r, prev, date) {
  const pc = (v) => v == null ? '—' : `${Math.round(v * 100)}%`, ms = (t) => t == null ? '—' : `${Math.round(t * 1000)} ms`;
  const delta = (a, b, fmt, better = 1) => (a == null || b == null || Math.abs(a - b) < 1e-9) ? '' : ` <small style="color:${(a - b) * better > 0 ? 'var(--good)' : 'var(--bad)'}">${a > b ? '+' : '−'}${fmt(Math.abs(a - b))}</small>`;
  const S = r.sum, P = prev?.sum;
  const head = `<div class="ac-sum">
    <div><span class="k">On the head</span><b>${pc(S.on)}</b>${delta(S.on, P?.on, pc)}</div>
    <div><span class="k">Within 3 head-widths</span><b>${pc(S.near)}</b>${delta(S.near, P?.near, pc)}</div>
    <div><span class="k">Behind by</span><b>${ms(S.lag)}</b>${delta(S.lag, P?.lag, ms, -1)}</div>
    <div><span class="k">Settle after a stop</span><b>${ms(S.settle)}</b>${delta(S.settle, P?.settle, ms, -1)}</div>
    <div><span class="k">Stalls a minute</span><b>${S.stalls?.toFixed(0) ?? '—'}</b>${delta(S.stalls, P?.stalls, v => v.toFixed(0), -1)}</div>
  </div>`;
  const find = `<h3>What stands out</h3><ol class="ac-find">${r.findings.map(f => `<li>${f}</li>`).join('')}</ol>`;
  const col = (v) => v == null ? 'transparent' : `hsla(${Math.round(Math.min(1, v / 0.6) * 120)}, 65%, 40%, .55)`;
  const rg = Object.keys(RANGES);
  const matrix = `<h3>Time on the head, by movement and range</h3><table class="ac-t"><tr class="k"><td></td>${rg.map(g => `<td>${RANGE_NAME[g]}</td>`).join('')}<td>behind by</td></tr>
    ${Object.keys(PATTERNS).map(p => `<tr><td>${PATTERNS[p]}</td>${rg.map(g => { const c = r.matrix[p][g]; return `<td style="background:${col(c?.on)}">${pc(c?.on)}</td>`; }).join('')}<td class="k">${ms(r.byPat.find(x => x.id === p)?.lag)}</td></tr>`).join('')}
    <tr class="k"><td>all</td>${r.byRange.map(x => `<td>${pc(x.on)} · ${ms(x.lag)}</td>`).join('')}<td></td></tr></table>`;
  const dirs = `<h3>By the direction the head moves</h3><table class="ac-t"><tr class="k"><td></td><td>Behind by</td><td>Error</td><td>Stalls / min</td></tr>
    ${Object.entries(r.dirs).map(([d, D]) => `<tr><td>${{ left: '← left', right: '→ right', up: '↑ up', down: '↓ down' }[d]}</td><td>${ms(D.lag)}</td><td>${D.err?.toFixed(2) ?? '—'}°</td><td>${D.stalls?.toFixed(0) ?? '—'}</td></tr>`).join('')}</table>`;
  const ev = `<h3>Turns, stops, crouch and jump</h3><table class="ac-t">
    ${r.rev.map(v => `<tr><td>Direction change, ${RANGE_NAME[v.id]}</td><td>${v.over?.toFixed(1) ?? '—'} head-widths past it · turn back in ${ms(v.turn)}</td></tr>`).join('')}
    <tr><td>Bot stops</td><td>settle on the head in ${ms(r.stops.settle)}${r.stops.slow != null ? ` · over 350 ms: ${pc(r.stops.slow)}` : ''}</td></tr>
    ${Object.entries(r.vert).map(([p, v]) => `<tr><td>${p === 'crouch' ? 'Crouching' : 'In the air'}</td><td>height off by ${v.change?.toFixed(1) ?? '—'} head-widths (vs ${v.steady?.toFixed(1) ?? '—'} standing)</td></tr>`).join('')}</table>`;
  const cen = r.hand[2] || {}, score = (h) => h.secs < 1 ? null : Math.max(cen.ratio && h.ratio != null ? h.ratio / cen.ratio : 1, cen.shake != null && h.shake != null ? (h.shake + 0.02) / (cen.shake + 0.02) / 1.3 : 1);
  const cmax = Math.max(1.3, ...r.hand.map(h => score(h) || 0));
  const hand = `<h3>Where your crosshair is (your hand on the pad)</h3><div class="ac-hand">${r.hand.map(h => { const v = score(h); return `<div><div class="ac-bar"><span style="height:${v ? Math.round(60 * v / cmax) : 0}px;background:${v > 1.3 ? 'var(--bad)' : '#7fb2ff'}"></span></div><div class="k">${h.name}</div><div>${v ? v.toFixed(2) + '×' : '—'}</div><div class="k">shake ${h.shake?.toFixed(2) ?? '—'}</div></div>`; }).join('')}</div>
    <div class="k">How much worse you aim there than with the crosshair in the centre (1× = the same; error or shake, whichever is worse). Far left / far right: more than 15° from where you started.</div>`;
  return `<div class="ac-report"><div class="k">Last check: ${new Date(date).toLocaleString()}${prev ? ' · small numbers: change since the one before' : ''}</div>${head}${find}${matrix}${dirs}${ev}${hand}</div>`;
}
