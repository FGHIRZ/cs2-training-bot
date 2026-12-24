// Sensitivity finder (Exercises): finds the sensitivity at which you track a moving head best. About 6 minutes.
//
// Keep your crosshair on the bot's head, no shooting, movement locked. The bot moves with the real movement physics
// (acceleration, friction, crouch / walk speeds, jumps), up to 25 degrees either side of where you started. Every trial
// secretly uses a different sensitivity: your current one times a multiplier. You aren't told which, so you can't
// favour one.
//   Warm-up  1 trial at your own sensitivity, not scored.
//   Round 1  5 multipliers from 0.6x to 1.6x (log-spaced, 1x included), each tested 3 times in shuffled order. A
//            trial = 2 segments of 4 s with the same sensitivity: walk strafes + run-stop-run, long ADAD + runs
//            across, or crouch spam + jump strafes (each multiplier gets all six movements).
//   Round 2  3 multipliers around the round-1 best, plus your own sensitivity again (so warming up during the test
//            doesn't favour the round-2 ones), 3 trials each.
// A trial starts with 2 s of the bot standing still to get the feel of the new sensitivity (1 s before its second
// segment).
//
// Score of a segment (0-100):
//   on target   share of the time your crosshair is within a head-width of the head
//   smooth      on the steady part of strafes, share of the time your crosshair speed matches the head's (0.6-1.4x):
//               no bursts to catch up, no braking or pulling back
//   score = the average of the two. Also kept: how far you fly past the head when the bot stops.
// Before comparing sensitivities, two things that aren't the sensitivity are taken out of the scores: how hard each
// movement is (crouch spam scores lower than walk strafes whatever the sensitivity) and the drift over the test
// (warming up or tiring), fitted together with the sensitivity effects.
// The scores by multiplier are smoothed into a curve over log sensitivity; its peak is the best. Then a resampling
// check (the segments redrawn at random 400 times, the curve redone each time): a change is only suggested if the
// peak beats your own sensitivity in at least 90% of them and the range where the peak falls doesn't include yours. The report gives the range where the peak falls (the
// middle 80% of the resamples). One "Use it" click applies the suggestion.
import { Bot } from './bot/index.js';
import { BOT_PRESETS } from './config.js';
import { anglesTo, angleDiff, dirFromAngles } from './physics.js';
import { counterStrafe } from './bot/movement.js';
import { BRIEFS } from './brief.js';

const PATTERNS = { run: 'Runs across', adadL: 'Long ADAD', walk: 'Walk strafes', crouch: 'Crouch spam', jump: 'Jump strafes', stopgo: 'Run, stop, run' };
const RANGES = { close: 236, mid: 590 }; // units (6 / 15 m)
const SECS = 4, HEAD = 4.3; // seconds a segment, head radius (units)
const rnd = (a, b) => a + Math.random() * (b - a);
const r2 = (v) => Math.round(v * 100) / 100;

const DT = 1 / 64;
const R1 = [0.6, 0.77, 1, 1.3, 1.6];
const PAIRS = [[{ pat: 'walk', rg: 'mid' }, { pat: 'stopgo', rg: 'close' }], [{ pat: 'adadL', rg: 'mid' }, { pat: 'run', rg: 'close' }],
  [{ pat: 'crouch', rg: 'mid' }, { pat: 'jump', rg: 'mid' }]];
const VERSION = 2, BOOT = 400;
const mean = (a) => a.length ? a.reduce((s, v) => s + v, 0) / a.length : null;
const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
const quant = (a, q) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

function trials(mults) {
  // each multiplier once with each pair, all shuffled
  const t = shuffle(mults.flatMap(m => PAIRS.map((pair, k) => ({ m, k }))));
  return t.flatMap(({ m, k }) => PAIRS[k].map((s, j) => ({ ...s, m, k, first: j === 0 })));
}

export class SensCal {
  constructor(game) {
    this.game = game;
    const p = game.player;
    p.spawn(0, -1000, 180);
    this.yaw0 = 180; this.pitch0 = 0;
    p.yaw = this.yaw0; p.pitch = this.pitch0;
    game.lockMove = true;
    const b = this.bot = new Bot(game, { ...BOT_PRESETS.easy }, 0xd9822b, 'rifle');
    b.passive = true; b.alive = false; b.mesh.visible = false;
    b.drillMove = (bot, now) => this.move(bot, now);
    game.bots.push(b);
    this.round = 1;
    const wk = Math.floor(Math.random() * PAIRS.length);
    this.plan = PAIRS[wk].map((s, j) => ({ ...s, m: 1, k: wk, first: j === 0, warm: true })).concat(trials(R1));
    this.base = game.settings.sens;
    this.segs = []; this.seg = null;
    this.phase = 'intro'; this.until = game.now + (game.headless ? 3 : 0);
    game.brief(BRIEFS.sens);
  }

  dispose() { this.done = true; this.game.lockMove = false; this.game.sensMul = 1; }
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
    if (now >= s.moveAt + SECS) this.endSeg(now);
  }

  startSeg(now) {
    const g = this.game, p = g.player, b = this.bot, step = this.plan[this.segs.length], { pat, rg } = step;
    g.setCenter('', '');
    g.sensMul = step.m; // the trial's secret sensitivity
    const range = RANGES[rg] * rnd(0.9, 1.1), yawC = this.yaw0 + rnd(-25, 25), d = dirFromAngles(yawC, 0), eye = p.eyePos();
    const x = eye.x + d.x * range, z = eye.z + d.z * range;
    b.spawn(x, z, 'hold', { lookAt: eye }); b.preaimOff = { y: 0, p: 0 };
    const y = yawC * Math.PI / 180;
    this.seg = {
      pat, rg, range: Math.round(range), headR: Math.round(Math.atan(HEAD / range) * 180 / Math.PI * 1000) / 1000, moveAt: now + (step.first ? 2 : 1), s: [],
      // screen-right of the line to the bot (lateral axis) and the bot's sideways range
      c: [x, z], R: [Math.cos(y), -Math.sin(y)], B: Math.max(90, Math.min(260, range * Math.tan(12 * Math.PI / 180))),
      dir: Math.random() < 0.5 ? -1 : 1, until: 0, crouchUntil: 0, crouchAt: 0, nextJump: 0, stopped: false,
    };
    this.phase = 'track';
  }

  // a little longer before the next one when the sensitivity changes
  endSeg(now) {
    const s = this.seg;
    this.segs.push({ pat: s.pat, rg: s.rg, range: s.range, headR: s.headR, s: s.s });
    this.bot.alive = false; this.bot.mesh.visible = false; this.seg = null;
    if (this.segs.length < this.plan.length) { this.phase = 'gap'; this.until = now + (this.plan[this.segs.length].first ? 1.4 : 0.6); }
    else this.finish();
  }

  // the bot's movement for the segment's pattern (Bot.drillMove)
  move(bot, now) {
    const s = this.seg, b = bot.body, max = bot.weapon.def.maxSpeed;
    if (!s || this.phase !== 'track' || now < s.moveAt) return { wx: 0, wz: 0, speed: 0 };
    const lat = (b.pos.x - s.c[0]) * s.R[0] + (b.pos.z - s.c[1]) * s.R[1];
    const legs = { adadL: [0.5, 0.9], walk: [0.6, 1.2], crouch: [0.4, 0.8], jump: [0.5, 0.9] }[s.pat];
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
        s.dir = -s.dir;
        s.until = now + rnd(...legs);
      }
      if (lat > s.B) s.dir = -1; else if (lat < -s.B) s.dir = 1;
      wish = s.dir;
      walk = s.pat === 'walk';
      if (s.pat === 'crouch') { if (now >= s.crouchAt) { s.crouchUntil = now + rnd(0.2, 0.45); s.crouchAt = s.crouchUntil + rnd(0.15, 0.4); } crouch = now < s.crouchUntil; }
      if (s.pat === 'jump' && b.onGround && now >= s.nextJump) { jump = true; s.nextJump = now + rnd(0.55, 0.95); }
    }
    return { wx: wish * s.R[0], wz: wish * s.R[1], speed: walk ? max * 0.52 : max, walk, crouch, jump };
  }

  finish() {
    if (this.round === 1) {
      const best = analyse(this.segs, this.plan, 0).peak;
      const near = [best / 1.13, best, best * 1.13].map(m => Math.round(m * 100) / 100);
      if (!near.some(m => Math.abs(m - 1) < 0.04)) near.push(1); // your own sensitivity again
      this.round = 2;
      this.plan = this.plan.concat(trials(near));
      this.phase = 'gap'; this.until = this.game.now + 3;
      this.game.setCenter('Round 2', 'More trials around the sensitivities that worked best, and yours again.');
      return;
    }
    this.phase = 'done';
    this.game.sensMul = 1;
    const g = this.game, res = analyse(this.segs, this.plan);
    res.base = this.base; res.date = new Date().toISOString(); res.version = VERSION;
    try { localStorage.setItem('sensCal', JSON.stringify(res)); } catch { /* full or private */ }
    if (!g.headless) {
      const n = (+localStorage.getItem('sensCalN') || 0) + 1; localStorage.setItem('sensCalN', n);
      fetch('/demo', { method: 'POST', headers: { 'X-Demo': `senscal/r${String(n).padStart(3, '0')}`, 'Content-Type': 'application/json' }, body: JSON.stringify({ ...res, segs: this.segs.map((s, i) => ({ ...s, m: this.plan[i].m, warm: !!this.plan[i].warm })) }) }).catch(() => {});
    }
    this.result = res;
    showSensReport();
    g.setCenter('Done', res.suggest === 1 ? `Keep your sensitivity (${fmtSens(res.base)}). Details in the menu (Esc).` : `Suggested sensitivity: ${fmtSens(res.base * res.suggest)}. Details in the menu (Esc).`);
    if (!g.headless && document.pointerLockElement) document.exitPointerLock();
  }

  hud() {
    const n = this.segs.length, N = this.plan.length, s = this.seg, step = this.plan[Math.min(n, N - 1)];
    const what = this.phase === 'intro' ? 'Get ready'
      : this.phase === 'done' ? 'Done: press Esc for the result'
        : s ? (this.game.now < s.moveAt ? (step?.first ? `${step.warm ? 'Warm-up' : 'New trial'}: <b>feel the sensitivity</b>, find its head…` : 'Find its head…') : '<b>Stay on the head</b>') : 'Next…';
    return { score: 'Sensitivity finder', timer: `${this.plan[n]?.warm ? 'Warm-up' : `Round ${this.round}`} · ${Math.min(n + 1, N)} / ${N}`, drill: `<h4>Sensitivity finder</h4><div>${what}</div><div class="k" style="margin-top:4px">The sensitivity changes between trials. Track the head; no shooting.</div>` };
  }
}

// ---------------------------------------------------------------- scoring
export function scoreSeg(seg) {
  const S = seg.s, n = S.length, R = seg.headR;
  if (n < 40) return null;
  const hx = S.map(r => r[0]), hy = S.map(r => r[1]), cx = S.map(r => r[2]), cy = S.map(r => r[3]);
  const on = S.filter((r, i) => Math.hypot(cx[i] - hx[i], cy[i] - hy[i]) <= 2 * R).length / n;
  const vx = hx.map((v, i) => i > 0 && i < n - 1 ? (hx[i + 1] - hx[i - 1]) / (2 * DT) : 0);
  const ux = cx.map((v, i) => i > 0 ? (cx[i] - cx[i - 1]) / DT : 0);
  const us = ux.map((v, i) => (ux[Math.max(0, i - 1)] + v + ux[Math.min(n - 1, i + 1)]) / 3);
  let leg = 0, m = 0, tot = 0;
  for (let i = 2; i < n - 1; i++) {
    if (Math.sign(vx[i]) !== Math.sign(vx[i - 1])) leg = i;
    const v = vx[i];
    if ((i - leg) * DT < 0.3 || Math.abs(v) < Math.max(1.5, R * 4) * 1.5) continue;
    const r = us[i] * Math.sign(v) / Math.abs(v);
    tot++; if (r >= 0.6 && r <= 1.4) m++;
  }
  const smooth = tot >= 20 ? m / tot : null;
  // flying past the head when the bot stops (head-widths)
  const past = [];
  for (let i = 10; i < n; i++) if (S[i][4] < 40 && S[i - 1][4] >= 40 && Math.max(...S.slice(i - 10, i).map(r => r[4])) > 150) {
    const sg = Math.sign(hx[i] - hx[i - 8]) || 1; let o = 0;
    for (let t = i; t < Math.min(n, i + 40); t++) o = Math.max(o, (cx[t] - hx[t]) * sg / (2 * R));
    past.push(o);
  }
  const score = 100 * (smooth == null ? on : (on + smooth) / 2);
  return { on, smooth, past: mean(past), score };
}

// segs[i] was played with plan[i] (m, pat, warm); boot: how many resamples (0 = none, round 1)
export function analyse(segs, plan, boot = BOOT) {
  const rows = [];
  // order: when in the test, on a curve that rises fast then levels off (warming up is quick at first)
  segs.forEach((s, i) => { const p = plan[i]; if (p.warm) return; const sc = scoreSeg(s); if (sc) rows.push({ ...sc, m: p.m, pat: p.pat, order: Math.log(1 + i / 8) }); });
  // take out how hard each movement is and the drift over the test, fitted together with the sensitivity effects
  const ms = [...new Set(rows.map(r => r.m))], pats = [...new Set(rows.map(r => r.pat))];
  const mo = mean(rows.map(r => r.order)), vo = mean(rows.map(r => (r.order - mo) ** 2)) || 1, all = mean(rows.map(r => r.score));
  const pe = Object.fromEntries(pats.map(p => [p, 0])), me = Object.fromEntries(ms.map(m => [m, 0]));
  let b = 0;
  for (let it = 0; it < 8; it++) {
    for (const p of pats) pe[p] = mean(rows.filter(r => r.pat === p).map(r => r.score - all - me[r.m] - b * (r.order - mo)));
    for (const m of ms) me[m] = mean(rows.filter(r => r.m === m).map(r => r.score - all - pe[r.pat] - b * (r.order - mo)));
    b = mean(rows.map(r => (r.score - all - pe[r.pat] - me[r.m]) * (r.order - mo))) / vo;
  }
  for (const r of rows) r.adj = r.score - pe[r.pat] - b * (r.order - mo);
  const drift = b * (Math.max(...rows.map(r => r.order)) - Math.min(...rows.map(r => r.order)));
  const points = (rs) => {
    const by = new Map();
    for (const r of rs) { if (!by.has(r.m)) by.set(r.m, []); by.get(r.m).push(r); }
    return [...by.entries()].map(([m, a]) => {
      const sc = a.map(x => x.adj), mu = mean(sc), sd = Math.sqrt(mean(sc.map(v => (v - mu) ** 2)) || 0);
      return { m, n: a.length, score: mu, se: sd / Math.sqrt(Math.max(1, a.length - 1)), on: mean(a.map(x => x.on)), smooth: mean(a.map(x => x.smooth).filter(v => v != null)), past: mean(a.map(x => x.past).filter(v => v != null)) };
    }).sort((a, c) => a.m - c.m);
  };
  const pts = points(rows);
  // smoothed curve over log(m) (each point weighted by its segments and closeness): follows plateaus and steps,
  // which a single parabola can't. Its highest point is the peak.
  const lo = Math.log(pts[0].m), hi = Math.log(pts[pts.length - 1].m), h = 0.12;
  const curveOf = (P) => {
    const at = (m) => { const x = Math.log(m); let sw = 0, sv = 0; for (const p of P) { const w = p.n * Math.exp(-((x - Math.log(p.m)) ** 2) / (2 * h * h)); sw += w; sv += w * p.score; } return sv / sw; };
    const c = []; for (let k = 0; k <= 60; k++) { const m = Math.exp(lo + (hi - lo) * k / 60); c.push([m, at(m)]); }
    return { at, c, peak: c.reduce((a, d) => d[1] > a[1] ? d : a)[0] };
  };
  const full = curveOf(pts), peak = full.peak, gain = full.at(peak) - full.at(1);
  const res = { pts, curve: full.c, peak, gain, drift, effort: Object.fromEntries(pats.map(p => [p, pe[p]])), suggest: 1 };
  if (!boot) return res;
  // resampling: redraw each sensitivity's segments with replacement, redo the curve
  const byM = new Map(); for (const r of rows) { if (!byM.has(r.m)) byM.set(r.m, []); byM.get(r.m).push(r); }
  const peaks = [], gains = [];
  for (let t = 0; t < boot; t++) {
    const rs = [];
    for (const a of byM.values()) for (let i = 0; i < a.length; i++) rs.push(a[Math.floor(Math.random() * a.length)]);
    const cu = curveOf(points(rs));
    peaks.push(cu.peak); gains.push(cu.at(peak) - cu.at(1));
  }
  res.sure = gains.filter(g => g > 1).length / boot;          // share of resamples where the peak beats yours by 1+ point
  res.range = [quant(peaks, 0.1), quant(peaks, 0.9)];
  res.gainRange = [quant(gains, 0.1), quant(gains, 0.9)];
  // a change only if the peak beats yours in 90% of the resamples and its likely range doesn't include yours
  res.suggest = res.sure >= 0.9 && Math.abs(peak - 1) > 0.04 && (res.range[0] > 1.02 || res.range[1] < 0.98) ? peak : 1;
  res.edge = peak - Math.exp(lo) < 0.02 * peak || Math.exp(hi) - peak < 0.02 * peak;
  return res;
}

// ---------------------------------------------------------------- result in the menu
const fmtSens = (v) => (Math.round(v * 20) / 20).toFixed(2);

export function showSensReport() {
  const el = document.getElementById('senscal-report');
  if (!el) return;
  let r = null; try { r = JSON.parse(localStorage.getItem('sensCal') || 'null'); } catch { /* ignore */ }
  if (!r || r.version !== VERSION) { el.innerHTML = '<p class="note">No result yet. Press Play: about 6 minutes.</p>'; return; }
  const game = window.game, cur = game?.settings.sens, sug = +fmtSens(r.base * r.suggest), pc = (v) => v == null ? '—' : `${Math.round(v * 100)}%`;
  const range = `${fmtSens(r.base * r.range[0])} to ${fmtSens(r.base * r.range[1])}`, sure = `${Math.round(r.sure * 100)}%`;
  // leaning: the likely range of the best leaves yours out, but it didn't win often enough to be a clear suggestion
  const excl = r.range[0] > 1.02 || r.range[1] < 0.98, lean = r.suggest === 1 && excl && r.sure >= 0.75, trySens = +fmtSens(r.base * (r.peak < 1 ? r.range[1] : r.range[0]));   // the smallest step still in the likely range
  const gainTxt = `${Math.round(r.gainRange[0])} to ${Math.round(r.gainRange[1])} points`;
  const verdict = r.suggest === 1
    ? (Math.abs(r.peak - 1) <= 0.04
      ? `<b>Keep your sensitivity (${fmtSens(r.base)}).</b> It's where you tracked best.`
      : lean
        ? `<b>Leaning ${r.peak < 1 ? 'lower' : 'higher'}: around ${range}.</b> That range leaves out yours (${fmtSens(r.base)}), but the gain is small (${gainTxt}) and it beat yours in ${sure} of the resamples, under the 90% needed for a clear suggestion. Worth a try: ${fmtSens(trySens)} is the smallest step that stays in that range. Play with it for a few days, then run the finder again from it.`
        : `<b>Keep your sensitivity (${fmtSens(r.base)}).</b> The best one found (${fmtSens(r.base * r.peak)}) isn't clearly better: it beat yours in ${sure} of the resamples${excl ? '' : `, and the best could be anywhere from ${range}, which includes yours`}.`)
    : `<b>Suggested: ${fmtSens(sug)}</b> (you had ${fmtSens(r.base)}). About ${Math.round(r.gain)} points better than yours (${Math.round(r.gainRange[0])} to ${Math.round(r.gainRange[1])}), better in ${sure} of the resamples. The best is somewhere from ${range}.${r.edge ? ' It\'s at the edge of the range tested: run the finder again from the new sensitivity to see if it goes further.' : ''}`;
  const effort = Object.entries(r.effort || {}).sort((a, b) => a[1] - b[1]).map(([p, v]) => `${PATTERNS[p] || p} ${v >= 0 ? '+' : '−'}${Math.abs(v).toFixed(0)}`).join(' · ');
  const offer = r.suggest !== 1 ? sug : lean ? trySens : null;
  const btn = offer == null ? '' : Math.abs(cur - offer) > 0.001 ? `<button id="senscal-use" class="secondary">${lean ? 'Try' : 'Use'} ${fmtSens(offer)}</button>` : '<span class="k">In use.</span>';
  el.innerHTML = `<div class="ac-report"><div class="k">${new Date(r.date).toLocaleString()} · from sensitivity ${fmtSens(r.base)}</div>
    <p style="margin:8px 0">${verdict} ${btn}</p>
    ${chart(r)}
    <table class="ac-t"><tr class="k"><td>Sensitivity</td><td>Score</td><td>Within a head-width</td><td>Smooth</td><td>Past the head on stops</td><td>Segments</td></tr>
    ${r.pts.map(p => `<tr><td>${(r.base * p.m).toFixed(2)} <span class="k">×${p.m.toFixed(2)}</span></td><td>${p.score.toFixed(0)} <span class="k">±${p.se.toFixed(0)}</span></td><td>${pc(p.on)}</td><td>${pc(p.smooth)}</td><td>${p.past?.toFixed(1) ?? '—'}</td><td>${p.n}</td></tr>`).join('')}</table>
    <div class="k">Score: the average of "within a head-width" and "smooth" (your crosshair speed matching the head's on steady strafes, no catch-up bursts), with how hard each movement is and your drift over the test taken out (estimated drift from start to end: ${r.drift >= 0 ? '+' : '−'}${Math.abs(r.drift).toFixed(0)} points). By movement: ${effort}. Error bars: ± one standard error. The finder tests every sensitivity cold, which favours the one you're used to: give a new one a few days, then run the finder again from it.</div></div>`;
  el.querySelector('#senscal-use')?.addEventListener('click', () => {
    game.settings.sens = offer; game.saveSettings(); game.applySettings?.();
    const inp = document.getElementById('sens'); if (inp) inp.value = offer;
    showSensReport();
  });
}

function chart(r) {
  const W = 420, H = 170, L = 34, B = 26, xs = r.pts.map(p => Math.log(p.m)), x0 = Math.min(...xs) - 0.08, x1 = Math.max(...xs) + 0.08;
  const ys = r.pts.flatMap(p => [p.score - p.se, p.score + p.se]), y0 = Math.max(0, Math.floor(Math.min(...ys) / 10) * 10 - 5), y1 = Math.min(100, Math.ceil(Math.max(...ys) / 10) * 10 + 5);
  const X = (m) => L + (Math.log(m) - x0) / (x1 - x0) * (W - L - 8), Y = (v) => H - B - (v - y0) / (y1 - y0) * (H - B - 8);
  let curve = '';
  if (r.curve) curve = `<polyline points="${r.curve.map(([m, v]) => `${X(m).toFixed(1)},${Y(Math.max(y0, Math.min(y1, v))).toFixed(1)}`).join(' ')}" fill="none" stroke="#7fb2ff" stroke-width="1.5"/>`;
  const dots = r.pts.map(p => `<line x1="${X(p.m)}" x2="${X(p.m)}" y1="${Y(p.score - p.se)}" y2="${Y(p.score + p.se)}" stroke="#f0a63a" stroke-width="1"/><circle cx="${X(p.m)}" cy="${Y(p.score)}" r="3.5" fill="#f0a63a"/>`).join('');
  let lastX = -99;   // skip a label that would overlap the previous one
  const ticks = r.pts.map(p => { const x = X(p.m); if (x - lastX < 24) return ''; lastX = x; return `<text x="${x}" y="${H - 8}" text-anchor="middle">${(r.base * p.m).toFixed(2)}</text>`; }).join('');
  const yt = [y0, (y0 + y1) / 2, y1].map(v => `<text x="${L - 5}" y="${Y(v) + 3}" text-anchor="end">${Math.round(v)}</text><line x1="${L}" x2="${W - 8}" y1="${Y(v)}" y2="${Y(v)}" stroke="#444" stroke-width="0.5"/>`).join('');
  const mark = (m, c, lab) => `<line x1="${X(m)}" x2="${X(m)}" y1="8" y2="${H - B}" stroke="${c}" stroke-dasharray="3 3"/><text x="${X(m) + 3}" y="16" fill="${c}">${lab}</text>`;
  const band = r.range ? `<rect x="${X(r.range[0])}" y="8" width="${Math.max(2, X(r.range[1]) - X(r.range[0]))}" height="${H - B - 8}" fill="rgba(111,207,111,.12)"/>` : '';
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" style="max-width:100%">${band}<g fill="#999" font-size="10">${yt}${ticks}</g>${curve}${dots}
    <g font-size="10">${mark(1, '#888', 'yours')}${mark(r.peak, '#6fcf6f', 'best')}</g></svg>`;
}
