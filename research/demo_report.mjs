// Summary of duel demos (src/demo.js). Usage:
//   node research/demo_report.mjs                  every session in research/demos
//   node research/demo_report.mjs <session dir>    one session
//   node research/demo_report.mjs <file.json>      a downloaded demo file (array of rounds)
//   add --rounds for one line per round
// Per round: who saw whom first (exposure lead), reaction times, crosshair error when the enemy appeared and at the
// first shot, how you moved and stopped before shooting (counter-strafe), first-bullet hits, time to kill.
import fs from 'node:fs';
import path from 'node:path';

const D2R = Math.PI / 180;
const args = process.argv.slice(2).filter(a => !a.startsWith('--'));
const perRound = process.argv.includes('--rounds');
const root = path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), 'demos');

function load() {
  const src = args[0] || root;
  if (src.endsWith('.json')) return JSON.parse(fs.readFileSync(src, 'utf8'));
  const files = [];
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.json') && files.push(path.join(d, e.name)); };
  walk(src);
  return files.sort().map(f => JSON.parse(fs.readFileSync(f, 'utf8')));
}

const dir = (yaw, pitch) => { const y = yaw * D2R, p = pitch * D2R; return [-Math.sin(y) * Math.cos(p), Math.sin(p), -Math.cos(y) * Math.cos(p)]; };
const angleTo = (from, to, yaw, pitch) => { // degrees between the view and the line from -> to
  const v = [to[0] - from[0], to[1] - from[1], to[2] - from[2]], l = Math.hypot(...v), d = dir(yaw, pitch);
  return Math.acos(Math.max(-1, Math.min(1, (v[0] * d[0] + v[1] * d[1] + v[2] * d[2]) / l))) / D2R;
};
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : NaN;
const med = a => { if (!a.length) return NaN; const s = [...a].sort((x, y) => x - y); return s[s.length >> 1]; };
const ms = v => Number.isFinite(v) ? `${Math.round(v * 1000)} ms` : '—';
const f1 = v => Number.isFinite(v) ? v.toFixed(1) : '—';

function analyse(R) {
  const C = Object.fromEntries(R.columns.map((c, i) => [c, i]));
  const T = R.ticks.filter(t => t[C.t] >= 0);
  const at = (i, k) => T[i][C[k]];
  const first = pred => { const i = T.findIndex(pred); return i < 0 ? null : i; };
  const eyeP = i => [at(i, 'px'), at(i, 'py') + 64 - 18 * at(i, 'pduck'), at(i, 'pz')];
  const out = { round: R.round, level: R.level, role: R.role, setup: R.setup, result: R.result, map: R.map };
  // first sight: any of your hitboxes visible to the bot's eye (expP) / any of the bot's to yours (expB)
  const iExpB = first(t => t[C.expB] > 0), iExpP = first(t => t[C.expP] > 0);
  const iYou = first(t => t[C.youSee]), iBot = first(t => t[C.botSees]), iReact = first(t => t[C.bReact]);
  out.tExpB = iExpB != null ? at(iExpB, 't') : null; // bot first exposed to you
  out.tExpP = iExpP != null ? at(iExpP, 't') : null;
  out.lead = out.tExpB != null && out.tExpP != null ? out.tExpP - out.tExpB : null; // > 0: you could see it first
  out.tBotSees = iBot != null ? at(iBot, 't') : null;
  out.botReact = iBot != null && iReact != null ? at(iReact, 't') - at(iBot, 't') : null;
  const shots = R.events.filter(e => e.type === 'shot');
  const mine = shots.filter(e => e.who === 'you' && e.t >= 0), its = shots.filter(e => e.who === 'bot');
  const s0 = mine[0];
  const i0 = s0 ? T.findIndex(t => t[C.t] >= s0.t - 1e-6) : -1;
  if (iExpB != null) {
    const bh = [at(iExpB, 'bhx'), at(iExpB, 'bhy'), at(iExpB, 'bhz')];
    out.dist = Math.hypot(bh[0] - at(iExpB, 'px'), bh[2] - at(iExpB, 'pz')) / 39.37;
    out.errAppear = angleTo(eyeP(iExpB), bh, at(iExpB, 'pyaw'), at(iExpB, 'ppitch')); // crosshair placement
    out.errAppearH = Math.abs(at(iExpB, 'pyaw') - (Math.atan2(-(bh[0] - at(iExpB, 'px')), -(bh[2] - at(iExpB, 'pz'))) / D2R));
    if (out.errAppearH > 180) out.errAppearH = 360 - out.errAppearH;
    out.playerSpeedAppear = Math.hypot(at(iExpB, 'pvx'), at(iExpB, 'pvz'));
    out.botSpeedAppear = Math.hypot(at(iExpB, 'bvx'), at(iExpB, 'bvz'));
  }
  if (s0) {
    out.react = out.tExpB != null ? s0.t - out.tExpB : null;
    out.reactSeen = iYou != null ? s0.t - at(iYou, 't') : null;
    out.firstHit = s0.hit; out.firstInacc = s0.inacc; out.firstSpeed = s0.speed; out.firstDuck = s0.duck;
    if (i0 >= 0) {
      const bh = [at(i0, 'bhx'), at(i0, 'bhy'), at(i0, 'bhz')];
      out.errShot = angleTo(eyeP(i0), bh, s0.yaw, s0.pitch);
      // movement before the first shot: keys over the last 250 ms, counter-strafe = opposite key tapped as you stopped
      const back = T.slice(Math.max(0, i0 - 16), i0 + 1).map(t => t[C.pkeys]);
      const had = b => back.some(k => k & b);
      out.counterStrafe = (had(2) && had(8)) || (had(1) && had(4));
      out.movedBefore = back.some(k => k & 15);
      out.crouchShot = s0.duck > 0.5;
      // flick: view rotation in the 150 ms before the shot
      const j = Math.max(0, i0 - 10);
      out.flick = Math.abs(at(i0, 'pyaw') - at(j, 'pyaw')) + Math.abs(at(i0, 'ppitch') - at(j, 'ppitch'));
    }
  }
  out.shots = mine.length; out.hits = mine.filter(e => !['world', 'none'].includes(e.hit)).length;
  out.heads = mine.filter(e => e.hit === 'head').length;
  out.botShots = its.length; out.botHits = its.filter(e => !['world', 'none'].includes(e.hit)).length;
  out.botFirstShot = its[0]?.t ?? null;
  out.youShotFirst = s0 && (!its[0] || s0.t < its[0].t);
  out.dmgGiven = R.summary?.dmgGiven; out.dmgTaken = R.summary?.dmgTaken; out.duration = R.summary?.duration;
  out.ttk = R.result === 'win' && out.tExpB != null ? R.summary.duration - out.tExpB : null;
  out.styles = [...new Set(T.map(t => t[C.bStyle]).filter(Boolean))];
  out.plans = [...new Set(T.map(t => t[C.bPlan]).filter(Boolean))];
  return out;
}

const all = load(), unfinished = all.filter(r => r.result === 'unfinished').length;
const rounds = all.filter(r => r.result !== 'unfinished').map(analyse);
if (unfinished) console.log(`${unfinished} unfinished round(s) (page closed mid-round) left out.`);
if (!rounds.length) { console.log('No demos found.'); process.exit(0); }

if (perRound) {
  console.log('rnd lvl  role   result dist  lead   err@appear react  err@shot 1st-hit  cs  bot-react bot-1st  shots hits hs  setup');
  for (const r of rounds) console.log([
    String(r.round).padStart(3), (r.level || '').padEnd(4), (r.role || '').padEnd(6), (r.result || '').padEnd(6),
    f1(r.dist).padStart(5), ms(r.lead).padStart(7), (f1(r.errAppear) + '°').padStart(7), ms(r.react).padStart(7),
    (f1(r.errShot) + '°').padStart(7), String(r.firstHit ?? '—').padStart(8), r.counterStrafe ? ' y ' : r.movedBefore ? ' n ' : ' - ',
    ms(r.botReact).padStart(8), ms(r.botFirstShot).padStart(8), String(r.shots).padStart(5), String(r.hits).padStart(4), String(r.heads).padStart(3), r.setup,
  ].join(' '));
  console.log('');
}

function block(title, rs) {
  if (!rs.length) return;
  const w = rs.filter(r => r.result === 'win').length, l = rs.filter(r => r.result === 'loss').length;
  const pick = k => rs.map(r => r[k]).filter(Number.isFinite);
  const share = (f, base = rs) => base.length ? `${Math.round(100 * base.filter(f).length / base.length)}%` : '—';
  const shot = rs.filter(r => r.shots);
  console.log(`${title}: ${rs.length} rounds, ${w} W / ${l} L (${Math.round(100 * w / Math.max(1, w + l))}%)`);
  console.log(`  distance ${f1(med(pick('dist')))} m · exposure lead (you see first > 0) median ${ms(med(pick('lead')))}, you saw first ${share(r => r.lead > 0, rs.filter(r => r.lead != null))}`);
  console.log(`  crosshair error when it appeared: median ${f1(med(pick('errAppear')))}° (horizontal ${f1(med(pick('errAppearH')))}°), under 3°: ${share(r => r.errAppear < 3, rs.filter(r => r.errAppear != null))}`);
  console.log(`  your reaction (exposed → 1st shot) median ${ms(med(pick('react')))} · error at 1st shot ${f1(med(pick('errShot')))}° · flick ${f1(med(pick('flick')))}°`);
  console.log(`  1st bullet hit ${share(r => r.firstHit && !['world', 'none'].includes(r.firstHit), shot)} (head ${share(r => r.firstHit === 'head', shot)}) · shot first ${share(r => r.youShotFirst, shot)} · counter-strafed ${share(r => r.counterStrafe, shot.filter(r => r.movedBefore))} of moving starts · crouched ${share(r => r.crouchShot, shot)}`);
  console.log(`  1st-shot speed median ${f1(med(pick('firstSpeed')))} u/s · inaccuracy ${f1(1000 * med(pick('firstInacc')))} mrad · accuracy ${Math.round(100 * rs.reduce((s, r) => s + r.hits, 0) / Math.max(1, rs.reduce((s, r) => s + r.shots, 0)))}% · hs/hits ${Math.round(100 * rs.reduce((s, r) => s + r.heads, 0) / Math.max(1, rs.reduce((s, r) => s + r.hits, 0)))}%`);
  console.log(`  bot: reaction ${ms(med(pick('botReact')))} · 1st shot at ${ms(med(pick('botFirstShot')))} · accuracy ${Math.round(100 * rs.reduce((s, r) => s + r.botHits, 0) / Math.max(1, rs.reduce((s, r) => s + r.botShots, 0)))}% · TTK when you win ${ms(med(pick('ttk')))}`);
}

block('All', rounds);
for (const lvl of [...new Set(rounds.map(r => r.level))]) block(`Bot ${lvl}`, rounds.filter(r => r.level === lvl));
for (const role of [...new Set(rounds.map(r => r.role))]) block(`Bot ${role}s`, rounds.filter(r => r.role === role));
block('Your wins', rounds.filter(r => r.result === 'win'));
block('Your losses', rounds.filter(r => r.result === 'loss'));
