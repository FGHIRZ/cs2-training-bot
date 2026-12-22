// Aim test, part 2: turn a recording of YOUR aim (drills.js) into bot aim settings.
//
// How: the same numbers are measured on you and on a simulated bot that faces the exact same drills (same flick
// sizes and directions, the same strafing target path, the same sprays). The bot's settings are then searched until
// its numbers match yours. So "match" means "behaves like you on these drills", whatever the settings mean inside.
//
//   flicks    (still targets) per flick size: time from starting to move to the first shot, how far off that first
//             shot is, how far past the target the crosshair swings, how far off it still is 100 / 200 / 400 ms
//             in (degrees off); plus reaction time (target appears -> crosshair starts moving)
//   tracking  (a strafing target, ~20 s) mean sideways error, up/down wobble, and how far the crosshair lags behind
//             the target (best match of the two speed curves)
//   spray     (full sprays at a still target) per bullet range: how far off you pull, up/down and sideways, on average
//             and in spread
//   head      share of first shots aimed at the head (still targets), and on moving targets compared with still ones
//
// The simulation uses the bot's own aim motor (bot/aim.js), spray memory (bot/spray.js) and weapon recoil
// (weapon.js), and its delay + anticipation (bot/perception.js), with fixed random seeds so the search is stable.
import { AimSpring, motorLag } from '../bot/aim.js';
import { SprayModel } from '../bot/spray.js';
import { WeaponState } from '../weapon.js';
import { WEAPONS, BOT_PRESETS } from '../config.js';
import { angleDiff } from '../physics.js';

const DT = 1 / 64;
// When did the flick start? Not "the crosshair moved a bit" (a resting hand drifts): find when it is 20% of the way
// to the target, then go back while it was still moving toward it faster than ONSET_SPEED.
const ONSET_SPEED = 20;    // deg/s toward the target
function onsetOf(T, Y, Pt, u, A) {
  const proj = (i) => angleDiff(Y[i], Y[0]) * u[0] + (Pt[i] - Pt[0]) * u[1];
  let i = 1;
  while (i < T.length && proj(i) < 0.2 * A) i++;
  if (i >= T.length) return null;
  while (i > 1 && (proj(i) - proj(i - 1)) / Math.max(1e-4, T[i] - T[i - 1]) > ONSET_SPEED) i--;
  return T[i];
}
const FLICK_MAX = 2;       // s after onset simulated per flick
const BINS = [[0, 12], [12, 35], [35, 999]]; // flick sizes, degrees
const SPRAY_BINS = [[1, 5], [5, 10], [10, 18], [18, 30]]; // bullet index ranges
const TRACK_SKIP = 1.5;    // s ignored at the start of tracking
const SEEDS = 3;

// the settings searched, with their range; log = searched on a log scale
export const FIT_PARAMS = [
  ['aimFreq', 1.5, 14, 'log'], ['aimFreqNear', 1, 12, 'log'], ['aimNearDeg', 1, 10, 'log'], ['aimDamping', 0.3, 1.2],
  ['aimErrorPct', 0.005, 0.3, 'log'], ['errorTau', 0.04, 0.6, 'log'], ['aimNoiseDeg', 0.03, 1.5, 'log'],
  ['trackDelayMs', 30, 350], ['anticipation', 0, 1.2],
  ['sprayShape', 0, 1], ['sprayScaleErr', 0, 0.6], ['sprayNoiseDeg', 0.05, 1.5, 'log'], ['sprayLag', 0, 3],
];
const SPRAY_KEYS = new Set(['sprayShape', 'sprayScaleErr', 'sprayNoiseDeg', 'sprayLag']);

const med = (a) => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
const iqrStd = (a) => { if (a.length < 4) return NaN; const s = [...a].sort((x, y) => x - y); return (s[Math.floor(s.length * 0.75)] - s[Math.floor(s.length * 0.25)]) / 1.35; };

function mulberry(seed) {
  return () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; };
}
// run f with Math.random replaced by a seeded generator (the bot code draws its randomness from Math.random)
function seeded(seed, f) {
  const R = Math.random; Math.random = mulberry(seed);
  try { return f(); } finally { Math.random = R; }
}

// ---------------------------------------------------------------- your numbers
// flick record: { moving, dist (u), samples: [[t, cy, cp, hy, hp, chy, chp], ...] from when the target appeared,
//                 shot: { t, ay, ap } first shot (aim point) or null }
function flickInfo(f) {
  const S = f.samples;
  if (!f.shot || S.length < 4) return null;
  const [t0, sy, sp] = S[0];
  // the part you went for: the nearer of head and chest at the first shot
  const at = S.reduce((b, s) => Math.abs(s[0] - f.shot.t) < Math.abs(b[0] - f.shot.t) ? s : b, S[0]);
  const dH = Math.hypot(angleDiff(f.shot.ay, at[3]), f.shot.ap - at[4]), dC = Math.hypot(angleDiff(f.shot.ay, at[5]), f.shot.ap - at[6]);
  const part = dH <= dC ? 'head' : 'chest';
  const W = part === 'head' ? [at[3], at[4]] : [at[5], at[6]];
  const A = Math.hypot(angleDiff(W[0], sy), W[1] - sp);
  if (A < 3) return { part, skip: true };
  const ux = angleDiff(W[0], sy) / A, uy = (W[1] - sp) / A;
  const onset = onsetOf(S.map(q => q[0]), S.map(q => q[1]), S.map(q => q[2]), [ux, uy], A);
  if (onset === null || onset > f.shot.t) return { part, skip: true };
  const errAt = (dt) => {
    const t = onset + dt; let s = S[S.length - 1];
    for (const q of S) if (q[0] >= t) { s = q; break; }
    return Math.hypot(angleDiff(W[0], s[1]), W[1] - s[2]);
  };
  let over = 0;
  for (const s of S) { if (s[0] > f.shot.t) break; over = Math.max(over, angleDiff(s[1], sy) * ux + (s[2] - sp) * uy - A); }
  return {
    part, A, dir: [ux, uy], dist: f.dist, react: onset - t0,
    tShot: f.shot.t - onset, errShot: dH <= dC ? dH : dC, over: Math.max(0, over),
    e100: errAt(0.1), e200: errAt(0.2), e400: errAt(0.4),
  };
}

function binStats(list) {
  return BINS.map(([lo, hi]) => {
    const b = list.filter(x => x.A >= lo && x.A < hi);
    return b.length < 3 ? null : {
      n: b.length, tShot: med(b.map(x => x.tShot)), errShot: med(b.map(x => x.errShot)), over: med(b.map(x => x.over)),
      e100: med(b.map(x => x.e100)), e200: med(b.map(x => x.e200)), e400: med(b.map(x => x.e400)),
    };
  });
}

// track record: { samples: [[t, cy, cp, hy, hp], ...] }
function trackStats(S) {
  const s = S.filter(q => q[0] - S[0][0] >= TRACK_SKIP);
  if (s.length < 64) return null;
  const ey = s.map(q => angleDiff(q[1], q[3])), ep = s.map(q => q[2] - q[4]);
  const mp = mean(ep);
  const vc = [], vh = [];
  for (let i = 1; i < s.length; i++) { vc.push(angleDiff(s[i][1], s[i - 1][1])); vh.push(angleDiff(s[i][3], s[i - 1][3])); }
  let best = -Infinity, lag = 0;
  for (let L = -6; L <= 30; L++) {
    let c = 0, n = 0;
    for (let i = Math.max(0, L); i < vc.length && i - L < vh.length; i++) { c += vc[i] * vh[i - L]; n++; }
    if (n && c / n > best) { best = c / n; lag = L; }
  }
  return { absY: mean(ey.map(Math.abs)), sdP: Math.sqrt(mean(ep.map(e => (e - mp) ** 2))), lag: lag * DT };
}

// spray record: { shots: [{ ay, ap, ty, tp }, ...] } (aim point = view + recoil, without the random spread)
function sprayResid(sp) {
  const r0 = [angleDiff(sp.shots[0].ay, sp.shots[0].ty), sp.shots[0].ap - sp.shots[0].tp];
  return sp.shots.map(s => [angleDiff(s.ay, s.ty) - r0[0], s.ap - s.tp - r0[1]]);
}
function sprayStats(resids) {
  return SPRAY_BINS.map(([lo, hi]) => {
    const h = [], v = [];
    for (const r of resids) for (let i = lo; i < Math.min(hi, r.length); i++) { h.push(r[i][0]); v.push(r[i][1]); }
    if (h.length < 4) return null;
    return { h: mean(h), v: mean(v), abs: mean(h.map((x, i) => Math.hypot(x, v[i]))) };
  });
}

export function measure(rec) {
  const all = rec.flicks.map(f => ({ f, x: flickInfo(f) })).filter(o => o.x);
  const sAll = all.filter(o => !o.f.moving), mAll = all.filter(o => o.f.moving);
  const motor = sAll.filter(o => !o.x.skip).map(o => o.x);
  const headShare = (l) => l.length ? l.filter(o => o.x.part === 'head').length / l.length : NaN;
  return {
    flicks: motor, bins: binStats(motor),
    react: med(motor.map(x => x.react)), reactSd: iqrStd(motor.map(x => x.react)),
    headStill: headShare(sAll), headMoving: headShare(mAll),
    track: rec.track ? trackStats(rec.track.samples) : null,
    trackPath: rec.track ? rec.track.samples : null,
    spray: rec.sprays?.length ? sprayStats(rec.sprays.map(sprayResid)) : null,
    sprayLens: (rec.sprays || []).map(s => s.shots.length),
    weapon: rec.weapon || 'rifle', n: { flicks: motor.length, sprays: rec.sprays?.length || 0 },
  };
}

// ---------------------------------------------------------------- where the bot wants to aim at a mover
// Angle-space version of bot/perception.js perceived + predict: `at(t)` gives the target's [yaw, pitch] at time t.
// It sees it trackDelayMs late, plays its movement forward (velocity seen + the acceleration seen over the 0.1 s
// before, fading over 0.15 s) to now + the motor's lag, and aims anticipation (0..1) of the way there.
export function wantedAngles(at, now, P) {
  const d = P.trackDelayMs / 1000, ts = now - d, k = Math.min(1, P.anticipation ?? 0), seen = at(ts);
  if (k <= 0) return seen;
  const vel = (t) => { const a = at(t), b = at(t - DT); return [angleDiff(a[0], b[0]) / DT, (a[1] - b[1]) / DT]; };
  const v = vel(ts), v0 = vel(ts - 0.1), acc = [(v[0] - v0[0]) / 0.1, (v[1] - v0[1]) / 0.1];
  const T = d + motorLag(P), tau = 0.15, fade = tau * (1 - Math.exp(-T / tau));
  // closed form of: v += acc·e^(-t/tau) dt, p += v dt over T
  const lead = (i) => v[i] * T + acc[i] * tau * (T - fade);
  return [seen[0] + k * lead(0), seen[1] + k * lead(1)];
}

// ---------------------------------------------------------------- the bot's numbers on the same drills
function simFlick(x, P) {
  const aim = new AimSpring(), bot = { yaw: 0, pitch: 0 };
  for (let i = 0; i < 16; i++) aim.step(bot, 0, 0, DT, P, false);
  bot.yaw = 0; bot.pitch = 0; aim.vy = aim.vp = 0;
  const ty = x.dir[0] * x.A, tp = x.dir[1] * x.A;
  const tol = Math.atan((x.part === 'head' ? 4.3 : 9) * 1.6 / Math.max(100, x.dist)) * 180 / Math.PI + 0.25;
  let over = 0, shot = null; const e = {}, Ts = [0], Ys = [0], Ps = [0], Es = [x.A];
  for (let i = 1; i <= FLICK_MAX * 64; i++) {
    aim.step(bot, ty, tp, DT, P, true);
    const t = i * DT;
    Ts.push(t); Ys.push(bot.yaw); Ps.push(bot.pitch); Es.push(Math.hypot(ty - bot.yaw, tp - bot.pitch));
    over = Math.max(over, bot.yaw * x.dir[0] + bot.pitch * x.dir[1] - x.A);
    // the bot fires once its crosshair sits where it believes the target is (bot/index.js)
    if (!shot && Math.abs(ty + aim.oy - bot.yaw) < tol && Math.abs(tp + aim.op - bot.pitch) < tol)
      shot = { t, err: Es[Es.length - 1] };
    if (shot && t > shot.t + 0.45) break;
  }
  const onset = onsetOf(Ts, Ys, Ps, x.dir, x.A) ?? FLICK_MAX;
  const errAt = (dt) => { const i = Ts.findIndex(t => t >= onset + dt); return Es[i < 0 ? Es.length - 1 : i]; };
  e.e100 = errAt(0.1); e.e200 = errAt(0.2); e.e400 = errAt(0.4);
  if (!shot) shot = { t: FLICK_MAX, err: Math.hypot(ty - bot.yaw, tp - bot.pitch) };
  return { A: x.A, tShot: Math.max(0, shot.t - onset), errShot: shot.err, over: Math.max(0, over), onset,
    e100: e.e100 ?? 0, e200: e.e200 ?? 0, e400: e.e400 ?? 0 };
}

function simTrack(path, P) {
  // the target's head angles over time, as recorded; the bot aims where it wants to (wantedAngles: late by
  // trackDelayMs, moved toward its movement prediction, like bot/perception.js)
  const T = path.map(q => [q[0] - path[0][0], q[3], q[4]]);
  const at = (t) => {
    if (t <= 0) return [T[0][1], T[0][2]];
    const i = Math.min(T.length - 1, Math.floor(t / DT)), j = Math.min(T.length - 1, i + 1), k = Math.min(1, t / DT - i);
    return [T[i][1] + angleDiff(T[j][1], T[i][1]) * k, T[i][2] + (T[j][2] - T[i][2]) * k];
  };
  const bot = { yaw: T[0][1], pitch: T[0][2] }, aim = new AimSpring(), out = [];
  for (let i = 0; i < T.length; i++) {
    const w = wantedAngles(at, i * DT, P);
    aim.step(bot, w[0], w[1], DT, P, true);
    out.push([path[i][0], bot.yaw, bot.pitch, T[i][1], T[i][2]]);
  }
  return trackStats(out);
}

function simSpray(n, P, weaponId) {
  const def = WEAPONS[weaponId] || WEAPONS.rifle, w = new WeaponState(def), sm = new SprayModel(def.pattern.length + 2);
  sm.build(def.pattern, P);
  const body = { onGround: true, crouched: false, speed2d: 0, vel: { x: 0, y: 0, z: 0 } };
  const aim = new AimSpring(), bot = { yaw: 0, pitch: 0 }, shots = [];
  for (let i = 0; i < 8; i++) { aim.step(bot, 0, 0, DT, P, true); }
  bot.yaw = 0; bot.pitch = 0;
  let now = 1;
  for (let tick = 0; tick < 64 * 5 && shots.length < n; tick++) {
    now += DT;
    w.update(DT, now, body);
    const rec = sm.estimate(w.recoilIdx, P, DT);
    aim.step(bot, 0, 0, DT, P, true, rec.y, -rec.p);
    if (w.canFire(now)) {
      if (w.recoilIdx < 0.5) sm.newSpray(P);
      const { punch } = w.fire(now, body); w.ammo = def.mag;
      shots.push({ ay: bot.yaw - punch.y, ap: bot.pitch + punch.p, ty: 0, tp: 0 });
    }
  }
  return shots;
}

export function simulate(m, P, { spray = true } = {}) {
  const fl = [];
  for (let s = 0; s < SEEDS; s++) seeded(1000 + s, () => { for (const x of m.flicks) fl.push(simFlick(x, P)); });
  const track = m.trackPath ? seeded(77, () => simTrack(m.trackPath, P)) : null;
  let sp = null;
  if (spray && m.spray) {
    const res = [];
    for (let s = 0; s < 4; s++) seeded(500 + s, () => { for (const n of m.sprayLens) res.push(sprayResid({ shots: simSpray(n, P, m.weapon) })); });
    sp = sprayStats(res);
  }
  return { bins: binStats(fl), onset: med(fl.map(x => x.onset)), track, spray: sp };
}

// ---------------------------------------------------------------- how far apart (lower = closer)
// tolerance per number: a fixed part + a share of its size (a 0.2° gap matters on a 0.3° error, not on a 10° one)
const SCALE = { tShot: 0.03, errShot: 0.12, over: 0.25, e100: 0.25, e200: 0.12, e400: 0.08, absY: 0.08, sdP: 0.06, lag: 0.02, h: 0.15, v: 0.15, abs: 0.15 };
const REL = { tShot: 0.15, errShot: 0.15, over: 0.2, e100: 0.15, e200: 0.15, e400: 0.15, absY: 0.1, sdP: 0.1, lag: 0.1, h: 0.1, v: 0.1, abs: 0.1 };
const W = { tShot: 2, errShot: 2, over: 0.7, e100: 0.7, e200: 0.7, e400: 0.7, absY: 1.5, sdP: 0.7, lag: 1.5, h: 0.7, v: 1, abs: 1 };
function dist(a, b, keys) {
  let s = 0;
  for (const k of keys) if (Number.isFinite(a?.[k]) && Number.isFinite(b?.[k]))
    s += W[k] * ((a[k] - b[k]) / (SCALE[k] + REL[k] * Math.max(Math.abs(a[k]), Math.abs(b[k])))) ** 2;
  return s;
}
export function loss(m, sim) {
  let L = 0;
  m.bins.forEach((b, i) => { if (b && sim.bins[i]) L += dist(b, sim.bins[i], ['tShot', 'errShot', 'over', 'e100', 'e200', 'e400']) * Math.min(1.5, b.n / 6); });
  if (m.track && sim.track) L += 2 * dist(m.track, sim.track, ['absY', 'sdP', 'lag']);
  if (m.spray && sim.spray) m.spray.forEach((b, i) => { if (b && sim.spray[i]) L += dist(b, sim.spray[i], ['h', 'v', 'abs']); });
  return L;
}

// ---------------------------------------------------------------- search
const toU = (k, v) => { const [, lo, hi, log] = FIT_PARAMS.find(p => p[0] === k); return log ? Math.log(v / lo) / Math.log(hi / lo) : (v - lo) / (hi - lo); };
const fromU = (k, u) => { const [, lo, hi, log] = FIT_PARAMS.find(p => p[0] === k); u = Math.max(0, Math.min(1, u)); return log ? lo * Math.pow(hi / lo, u) : lo + (hi - lo) * u; };

// Finds bot settings that reproduce m. Starts from the closest preset, then moves one setting at a time (coordinate
// search, step halving). Async: yields to the page every few dozen simulations; onProgress(0..1, best loss).
export async function fit(m, onProgress = () => {}) {
  const useSpray = !!m.spray;
  const keys = FIT_PARAMS.map(p => p[0]).filter(k => useSpray || !SPRAY_KEYS.has(k));
  const evalP = (P) => loss(m, simulate(m, P, { spray: useSpray }));
  // closest preset
  let base = 'medium', bestL = Infinity;
  for (const name of ['easy', 'medium', 'hard', 'pro']) {
    const L = evalP(BOT_PRESETS[name]);
    if (L < bestL) { bestL = L; base = name; }
  }
  const P = { ...BOT_PRESETS[base] };
  for (const k of keys) P[k] = fromU(k, toU(k, P[k])); // clamp into the searched range
  bestL = evalP(P);
  let step = 0.2, evals = 0, MAX = 1400;
  const tick = () => new Promise(r => setTimeout(r, 0));
  while (step > 0.012 && evals < MAX) {
    let improved = false;
    for (const k of keys) {
      for (const sgn of [1, -1]) {
        const u = toU(k, P[k]) + sgn * step;
        if (u < -1e-9 || u > 1 + 1e-9) continue;
        const Q = { ...P, [k]: fromU(k, u) };
        const L = evalP(Q); evals++;
        if (L < bestL - 1e-6) { bestL = L; Object.assign(P, Q); improved = true; break; }
      }
      if (evals % 24 === 0) { onProgress(Math.min(0.99, evals / MAX + (0.2 - step) / 0.2 * 0.5), bestL); await tick(); }
    }
    if (!improved) step /= 2;
  }
  onProgress(1, bestL);
  const sim = simulate(m, P, { spray: useSpray });
  const out = {};
  for (const k of keys) out[k] = +P[k].toFixed(k.endsWith('Ms') ? 0 : 3);
  // reaction: target appears -> your crosshair starts moving toward it, the same moment a bot's reaction ends
  if (Number.isFinite(m.react)) out.reactionMs = Math.round(Math.max(90, m.react * 1000));
  if (Number.isFinite(m.reactSd)) out.reactionJitterMs = Math.round(Math.max(10, Math.min(200, m.reactSd * 1000)));
  if (Number.isFinite(m.headStill)) out.headPreference = +m.headStill.toFixed(2);
  if (Number.isFinite(m.headStill) && Number.isFinite(m.headMoving))
    out.complexityTolerance = +Math.max(0.1, Math.min(0.85, 0.2 + 0.5 * m.headMoving / Math.max(0.05, m.headStill))).toFixed(2);
  return { base, params: out, loss: bestL, sim, evals };
}
