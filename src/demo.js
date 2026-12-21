// Duel demos: every tick of a duel round (you vs a bot), saved as JSON for later review.
// The local server (serve.py) writes each round to research/demos/<session>/r<NNN>.json (NNN counts every round since the page loaded); elsewhere (GitHub Pages)
// the rounds stay in memory and "Download demos" in the stats saves them as one file.
// Read them with research/demo_report.mjs.
//
// One round = { v, session, round, map, setup, role, level, bot params, weapons, result, ticks: [...], events: [...] }.
// ticks[i] is an array, see COLUMNS. Times are seconds from the round going live (negative during the freeze).
import * as THREE from './three.js';

export const COLUMNS = [
  't',
  // you
  'px', 'py', 'pz', 'pvx', 'pvz', 'pyaw', 'ppitch', 'precoilP', 'precoilY', 'ppunch', 'pduck', 'pkeys', 'php', 'pammo', 'pinacc',
  // the bot
  'bx', 'by', 'bz', 'bvx', 'bvz', 'byaw', 'bpitch', 'bduck', 'bhp', 'bammo',
  // heads (hitbox centre), to measure crosshair errors
  'phx', 'phy', 'phz', 'bhx', 'bhy', 'bhz',
  // who sees whom: hitbox capsules visible (0..19) from the other's eye; you: also in your field of view
  'expP', 'expB', 'youSee', 'botSees',
  // bot state: reacted (aims at you), combat plan / style, fire mode, aim point part, attention
  'bReact', 'bPlan', 'bStyle', 'bFire', 'bPart',
];
// pkeys bits
export const KEY = { W: 1, A: 2, S: 4, D: 8, walk: 16, crouch: 32, fire: 64, jump: 128, scope: 256 };

const r1 = v => Math.round(v * 10) / 10, r2 = v => Math.round(v * 100) / 100, r3 = v => Math.round(v * 1000) / 1000;

export class DemoRecorder {
  constructor(game) {
    this.game = game;
    this.session = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
    this.cur = null;
    this.kept = []; // rounds the server could not take (no local server): downloadable from the stats
    this.saved = 0; this.failed = 0; this.count = 0; // count: file number in this session (a restart resets round numbers)
    this._e = new THREE.Vector3(); this._c = new THREE.Vector3();
    window.addEventListener('pagehide', () => this.flush());
  }

  begin(meta) {
    const g = this.game, bot = g.bots[0], p = g.player;
    this.cur = {
      v: 1, session: this.session, n: ++this.count, startedAt: new Date().toISOString(), ...meta,
      weapons: { you: p.weapon.def.id, bot: bot.weapon.def.id }, columns: COLUMNS, key: KEY,
      ticks: [], events: [], result: null,
    };
    this.liveAt = meta.liveAt;
  }

  // visible hitbox capsules of `target` from `eye` (los to each capsule centre)
  exposure(eye, target) {
    const caps = target.hitRig().caps, w = this.game.world;
    let n = 0;
    for (const c of caps) { this._c.addVectors(c.a, c.b).multiplyScalar(0.5); if (w.los(eye, this._c)) n++; }
    return n;
  }

  tick() {
    const d = this.cur; if (!d) return;
    const g = this.game, p = g.player, b = p.body, bot = g.bots[0], bb = bot.body, k = g.keys, w = p.weapon;
    const keys = (k.has('KeyW') ? 1 : 0) | (k.has('KeyA') ? 2 : 0) | (k.has('KeyS') ? 4 : 0) | (k.has('KeyD') ? 8 : 0)
      | (k.has('ShiftLeft') || k.has('ShiftRight') ? 16 : 0) | (k.has('KeyC') || k.has('ControlLeft') ? 32 : 0)
      | (g.mouseDown ? 64 : 0) | (k.has('Space') ? 128 : 0) | (g.mouseRightDown ? 256 : 0);
    const ph = p.capCentre(0), bh = bot.headPos();
    const pe = p.eyePos(), be = bot.eyePos();
    const both = p.alive && bot.alive;
    const expP = both ? this.exposure(be, p) : 0; // how much of you the bot's eye can see
    const expB = both ? this.exposure(pe, bot) : 0; // how much of the bot you can see
    const c = bot.combat;
    d.ticks.push([
      r3(g.now - this.liveAt),
      r1(b.pos.x), r1(b.pos.y), r1(b.pos.z), r1(b.vel.x), r1(b.vel.z), r2(p.yaw), r2(p.pitch), r2(w.punch.p), r2(w.punch.y), r2(p.aimPunch), r2(b.duck), keys, p.health, w.ammo, r3(w.inaccuracy?.(b) ?? 0),
      r1(bb.pos.x), r1(bb.pos.y), r1(bb.pos.z), r1(bb.vel.x), r1(bb.vel.z), r2(bot.yaw), r2(bot.pitch), r2(bb.duck), bot.health, bot.weapon.ammo,
      r1(ph.x), r1(ph.y), r1(ph.z), r1(bh.x), r1(bh.y), r1(bh.z),
      expP, expB, both && g.playerSees(bot) ? 1 : 0, both && bot.canSee(p) ? 1 : 0,
      g.now >= bot.reactAt ? 1 : 0, c?.plan || '', c?.style || '', bot.fireMode || '', bot.aimAt || bot.aimPart || '',
    ]);
  }

  event(type, data = {}) {
    if (!this.cur) return;
    this.cur.events.push({ t: r3(this.game.now - this.liveAt), type, ...data });
  }

  // a shot: who fired, the bullet's angles, inaccuracy, the shooter's speed, what it hit
  shot(who, shooter, res, hit, dmg) {
    if (!this.cur) return;
    this.event('shot', {
      who, yaw: r2(shooter.yaw - res.dy), pitch: r2(shooter.pitch + (shooter.aimPunch || 0) + res.dp), inacc: r3(res.inacc),
      idx: res.index, speed: r1(shooter.body.speed2d), duck: r2(shooter.body.duck), air: !shooter.body.onGround,
      hit: hit.bot || hit.player ? hit.group : hit.world ? 'world' : 'none', dist: r1(hit.t ?? 0), dmg: dmg || 0,
    });
  }

  end(result, summary) {
    const d = this.cur; if (!d) return;
    this.cur = null;
    d.result = result; d.summary = summary; d.endedAt = new Date().toISOString();
    const name = `r${String(d.n).padStart(3, '0')}`;
    fetch('/demo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Demo': `${d.session}/${name}` }, body: JSON.stringify(d) })
      .then(r => { if (!r.ok) throw new Error(r.status); this.saved++; })
      .catch(() => { this.failed++; this.kept.push(d); if (this.kept.length > 200) this.kept.shift(); });
  }

  // the page is closing (Ctrl+W, reload) mid-round: save what there is, marked unfinished
  flush() {
    const d = this.cur; if (!d || !d.ticks.length) return;
    this.cur = null;
    d.result = 'unfinished'; d.endedAt = new Date().toISOString();
    const name = `${d.session}/r${String(d.n).padStart(3, '0')}`;
    navigator.sendBeacon?.(`/demo?name=${encodeURIComponent(name)}`, new Blob([JSON.stringify(d)], { type: 'application/json' }));
  }

  download() {
    const blob = new Blob([JSON.stringify(this.kept)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob); a.download = `duel-demos-${this.session}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
}
