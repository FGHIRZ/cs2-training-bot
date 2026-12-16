// Debug tool (console): checks the aim test end to end with a fake "player" that aims exactly like a bot preset.
// It plays the real drills (Aim test mode, real targets and weapon), the test fits a bot to it, and the result is
// compared with the preset it imitated on the aim bench (bot/aimtest.js), which the fit never saw.
//   const t = await import('/src/aimtest/selftest.js'); await t.run(game, 'hard')
// Overwrites your saved profile (the "You" level), so export yours first if you want to keep it.
import { AimSpring } from '../bot/aim.js';
import { SprayModel } from '../bot/spray.js';
import { BOT_PRESETS } from '../config.js';
import { anglesTo, angleDiff, randn } from '../physics.js';
import { flicks, tracking } from '../bot/aimtest.js';
import { wantedAngles } from './fit.js';

export async function run(g, name = 'hard') {
  const P = { ...BOT_PRESETS[name] }, DT = 1 / 64;
  g.settings.mode = 'aimtest'; g.startMode('aimtest');
  const T = g.aimTest, p = g.player, w = p.weapon, aim = new AimSpring(), sm = new SprayModel(32);
  sm.build(w.def.pattern, P);
  let lastCur = null, reactAt = 0, part = 'head', hist = [], sprayN = 0, sprayPause = 0, ticks = 0;
  // where it wants to aim: late by its delay, moved toward its movement prediction (as the bots, fit.js wantedAngles)
  const at = (t) => { const h = hist.filter(q => q.t <= t + 1e-6).pop() || hist[0]; return [h.a.yaw, h.a.pitch]; };
  const perceived = (now) => { const w = wantedAngles(at, now, P); return { yaw: w[0], pitch: w[1] }; };
  while (T.phase !== 'fit' && T.phase !== 'done' && ticks < 64 * 300) {
    g.now += DT; g.tick(); ticks++;
    const now = g.now, eye = p.eyePos(), me = { yaw: p.yaw, pitch: p.pitch };
    let want = { yaw: p.yaw, pitch: p.pitch }, engaged = false, rec = { p: 0, y: 0 }, fire = false;
    if (T.phase === 'flicks' && T.cur) {
      const b = T.cur.bot;
      if (T.cur !== lastCur) { lastCur = T.cur; reactAt = now + Math.max(0.08, (P.reactionMs + randn() * P.reactionJitterMs) / 1000); part = Math.random() < P.headPreference ? 'head' : 'chest'; hist = []; }
      hist.push({ t: now, a: anglesTo(eye, part === 'head' ? b.headPos() : b.chestPos()) });
      if (now >= reactAt) { want = perceived(now); engaged = true; fire = true; }
    } else if (T.phase === 'track') {
      hist.push({ t: now, a: anglesTo(eye, T.mover.headPos()) }); want = perceived(now); engaged = true;
    } else if (T.phase === 'spray' && T.still.alive) {
      want = anglesTo(eye, T.still.chestPos()); engaged = true; rec = sm.estimate(w.recoilIdx, P, DT);
      if (now >= sprayPause && w.canFire(now)) {
        if (w.recoilIdx < 0.5) sm.newSpray(P);
        g.playerShoot(now);
        if (++sprayN >= 25) { sprayN = 0; sprayPause = now + 0.8; }
      }
    } else { lastCur = null; hist = []; }
    aim.step(me, want.yaw, want.pitch, DT, P, engaged, rec.y, -rec.p);
    p.yaw = me.yaw; p.pitch = me.pitch;
    if (fire && T.cur && w.canFire(now)) {
      const tol = Math.atan((part === 'head' ? 4.3 : 9) * 1.6 / T.cur.bot.body.pos.distanceTo(eye)) * 180 / Math.PI + 0.25;
      if (Math.abs(angleDiff(want.yaw + aim.oy, p.yaw)) < tol && Math.abs(want.pitch + aim.op - p.pitch) < tol) g.playerShoot(now);
    }
  }
  while (T.phase === 'fit') await new Promise(r => setTimeout(r, 200));
  const bench = (Q) => {
    const f = flicks(Q, [5, 20, 60], 150), tr = tracking(Q, 20);
    return { settle5: f[5].t1ms, settle20: f[20].t1ms, settle60: f[60].t1ms, err200at20: f[20].err200, over60: f[60].overshoot, track: tr.mean,
      react: Q.reactionMs, delay: Q.trackDelayMs, trust: Q.anticipation, head: Q.headPreference };
  };
  return { preset: name, closest: T.result.base, imitated: bench(P), fitted: bench(BOT_PRESETS.you) };
}
