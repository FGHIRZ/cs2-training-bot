// Duel lab: controlled bot-vs-bot experiments for the duel theory (docs/GAME_THEORY.md, research/).
// Runs in the page, headless, on the corridor map: each trial places the movable walls, spawns the two bots exactly as
// the spec says (position, role, path, crosshair offset, skill, weapon, forced behaviour through bot.lab), steps the
// simulation until someone dies or time runs out, and logs who saw, shot and hit first.
//
// From the console (or the browser tools):
//   const { Lab } = await import('/src/lab/duellab.js'); const lab = new Lab(window.game);
//   await lab.run(() => ({ A: {...}, B: {...} }), 200)   // -> win rates and timings
// A side: { pos: [x, z], role: 'hold' | 'peek' | 'clear', path, delay, look: [x, y, z] (crosshair point),
//           off: [yawDeg, pitchDeg] (crosshair offset from it; default: the preset's random pre-aim error),
//           params: {...} (over BOT_PRESETS[preset]), preset: 'hard', weapon: 'rifle' | 'rifle2', lab: {...} (bot.lab:
//           plan, style, fire: { len, pause }, intent, seeAny, deaf), walk: true (shift-walk the path), wide: true (no
//           slowing at the end of the path), crouch: true (holds crouched) }
// walls: { coverA: [x, z], coverB: [x, z], crate1: [x, z], crate2: [x, z] } (others are moved out of the corridor)
import * as THREE from '../three.js';
import { moveBox } from '../maps.js';
import { BOT_PRESETS, WEAPONS, DT } from '../config.js';
import { WeaponState } from '../weapon.js';
import { anglesTo } from '../physics.js';

const OUT = { coverA: [-3000, -600], coverB: [-3000, 600], crate1: [-3000, 0], crate2: [-3000, 200] };

export class Lab {
  constructor(g) {
    this.g = g;
    if (g.mode !== 'spec' || g.mapId !== 'lane') {
      g.settings.specRounds = 'lane';
      g.startMode('spec');
    }
    g.headless = true; g.paused = true;
    this.log = null;
    if (!g._labHooked) { // log shots and hits of the current trial
      g._labHooked = true;
      const fire = g.botFire.bind(g), hit = g.botHitsBot.bind(g);
      g.botFire = (bot, now) => { g._lab?.shots.push({ id: bot.specId, t: now }); return fire(bot, now); };
      g.botHitsBot = (sh, h, now) => { g._lab?.hits.push({ id: sh.specId, t: now, group: h.group }); return hit(sh, h, now); };
    }
  }

  setWalls(walls = {}) {
    for (const tag of Object.keys(OUT)) moveBox(this.g.mapGroup, tag, ...(walls[tag] || OUT[tag]));
  }

  place(bot, s) {
    const g = this.g;
    bot.p = { ...(BOT_PRESETS[s.preset || 'hard']), ...(s.params || {}) };
    const wid = s.weapon || 'rifle';
    if (bot.weapon.def.id !== wid) bot.weapon = new WeaponState(WEAPONS[wid]);
    bot.lab = s.lab || (s.crouch ? {} : null);
    if (s.crouch) bot.lab = { ...bot.lab, crouch: true };
    const look = new THREE.Vector3(...(s.look || [0, 64, 0]));
    bot.spawn(s.pos[0], s.pos[1], s.role || 'hold', { path: s.path || [s.pos], lookAt: look, delay: s.delay ?? 0 });
    bot.cornerDone = true; // no "never hold in the open" relocation: the spec decides where it stands
    bot.peekWalk = !!s.walk; bot.noSlow = !!s.wide;
    bot.stand = !!s.freeze; // never moves (still in fights too)
    if (s.off) bot.preaimOff = { y: s.off[0], p: s.off[1] || 0 };
    const a = anglesTo(bot.eyePos(), look);
    bot.yaw = a.yaw + bot.preaimOff.y; bot.pitch = a.pitch + bot.preaimOff.p;
    bot.aim.reset();
    bot.health = s.hp ?? 100;
  }

  // one trial; returns what happened (times from the start)
  trial(spec) {
    const g = this.g, [A, B] = g.bots;
    this.setWalls(spec.walls);
    this.place(A, spec.A); this.place(B, spec.B);
    const t0 = g.now;
    const log = g._lab = { shots: [], hits: [] };
    g.round = { type: 'lab', liveAt: t0, firstShot: {}, setup: { name: 'lab' } };
    g.spec.phase = 'live'; g.frozen = false;
    const seen = { A: null, B: null }, vis = { A: null, B: null };
    const maxT = spec.maxT ?? 10;
    while (g.now - t0 < maxT) {
      g.now += DT; g.tick();
      for (const [b, id] of [[A, 'A'], [B, 'B']]) if (seen[id] === null && b.seenAt !== null) seen[id] = b.seenAt - t0;
      if (spec.trackVis) for (const [b, o, id] of [[A, B, 'A'], [B, A, 'B']]) if (vis[id] === null && b.alive && o.alive && g.world.los(b.eyePos(), o.headPos())) vis[id] = g.now - t0;
      if (g.spec.phase === 'end' || !A.alive || !B.alive) break;
    }
    const w = A.alive && !B.alive ? 'A' : B.alive && !A.alive ? 'B' : null;
    const first = (arr, id) => arr.find(x => x.id === id);
    const res = {
      w, t: g.now - t0, seenA: seen.A, seenB: seen.B, visA: vis.A, visB: vis.B,
      shotA: first(log.shots, 'A')?.t - t0, shotB: first(log.shots, 'B')?.t - t0,
      hitA: first(log.hits, 'A')?.t - t0, hitB: first(log.hits, 'B')?.t - t0,
      nShotsA: log.shots.filter(x => x.id === 'A').length, nShotsB: log.shots.filter(x => x.id === 'B').length,
      headKill: (() => { const h = log.hits.filter(x => x.id === w); return h.length ? h[h.length - 1].group === 'head' : false; })(),
      hpW: w ? (w === 'A' ? A : B).health : 0,
    };
    g.spec.phase = 'idle'; g.frozen = true; g._lab = null;
    return res;
  }

  // n trials of specFn(i) (a spec, or a function returning one), in slices so the page stays responsive
  async run(specFn, n = 100, sliceMs = 200) {
    const out = [];
    const fn = typeof specFn === 'function' ? specFn : () => specFn;
    while (out.length < n) {
      const t = performance.now();
      while (out.length < n && performance.now() - t < sliceMs) out.push(this.trial(fn(out.length)));
      await new Promise(r => setTimeout(r, 0));
    }
    return Lab.summary(out);
  }

  static summary(rs) {
    const n = rs.length, c = (f) => rs.filter(f).length;
    const mean = (f) => { const v = rs.map(f).filter(x => Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
    const pct = (x) => Math.round(1000 * x / n) / 10;
    const ms = (x) => Number.isFinite(x) ? Math.round(1000 * x) : null;
    return {
      n, A: pct(c(r => r.w === 'A')), B: pct(c(r => r.w === 'B')), draw: pct(c(r => !r.w)),
      // A's win rate among decided rounds, with a 95% margin
      Adec: (() => { const d = c(r => r.w), a = c(r => r.w === 'A'); return d ? `${(100 * a / d).toFixed(1)} ± ${(196 * Math.sqrt((a / d) * (1 - a / d) / d)).toFixed(1)}` : '-'; })(),
      seenFirstA: pct(c(r => r.seenA !== null && (r.seenB === null || r.seenA < r.seenB))),
      seenFirstB: pct(c(r => r.seenB !== null && (r.seenA === null || r.seenB < r.seenA))),
      shotFirstA: pct(c(r => Number.isFinite(r.shotA) && !(r.shotB <= r.shotA))),
      hitFirstA: pct(c(r => Number.isFinite(r.hitA) && !(r.hitB <= r.hitA))),
      headKills: pct(c(r => r.headKill)),
      ttk: ms(mean(r => r.w ? r.t - Math.min(r.seenA ?? Infinity, r.seenB ?? Infinity) : NaN)),
      seenGapMs: ms(mean(r => (r.seenA !== null && r.seenB !== null) ? r.seenB - r.seenA : NaN)), // >0: A saw first
      shotsA: Math.round(10 * mean(r => r.nShotsA)) / 10, shotsB: Math.round(10 * mean(r => r.nShotsB)) / 10,
      hpWinner: Math.round(mean(r => r.w ? r.hpW : NaN)),
    };
  }
}
