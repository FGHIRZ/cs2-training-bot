import * as THREE from './three.js';
import { Bot } from './bot/index.js';
import { MAPS } from './maps.js';
import { anglesTo, angleDiff, dirFromAngles } from './physics.js';
import { UNITS_PER_M } from './config.js';

const TIMEOUT = 6;    // s on one target before giving up on it (counts as a miss)
const RESPAWN = 0.8;  // s before a killed target stands up again
const LOST = 1;       // s out of sight before it gives up on its target and picks another
const SCAN = 50;      // deg/s it turns to look for targets when none is in view (under 1° a tick: one smooth sweep)
const TRAIL = 40;     // ticks of crosshair trail drawn

// Aim calibration (spectate, "Aim calibration"): one shooter bot on the Aim range map and a row of targets, some
// standing, some strafing. The shooter only goes for targets it can see (on its screen, not behind cover): the one
// closest to its crosshair. With none in view it turns to look for one; it never knows where an unseen target is.
// It doesn't move (so only aim is measured; it never reloads either), notices the target (reaction time), flicks to
// it with the aim motor (bot/aim.js) and shoots until it's dead, or gives up once it has been out of sight for 1 s. Each engagement is logged: reaction, first hit, time to kill, shots, hits, headshots. The stats restart
// whenever the shooter's settings change, so they always describe the current sliders (B opens them).
//
// Overlay, at the distance of the target. M cycles: simple -> detailed -> off.
//   simple    green ring = where the bot WANTS to aim (the target as it perceives it, late by trackDelayMs);
//             white dot + line = the crosshair and its path over the last ~0.6 s
//   detailed  adds a yellow cross = where its hand is heading (wanted point + the movement error it hasn't noticed
//             yet) and a red dot = where the aimed body part really is (the gap to the green ring is the delay)
//   both      cyan ring + line = its movement prediction: where it thinks the target's head is now and will be in
//             0.1 / 0.2 / 0.3 s (bot/perception.js predict; the aim leans on it by its anticipation setting). The
//             readout scores it against where the head really turns out to be.
export class AimCalibration {
  constructor(game) {
    this.game = game;
    const def = MAPS[game.mapId].aim;
    this.def = def;
    const s = new Bot(game, game.specParams('A'), 0x3d7fe0, 'rifle');
    s.team = 'A'; s.specId = 'A'; s.specName = 'Shooter'; s.stand = true;
    s.addSpecOverlays(0x5c9dff);
    s.predictOn = true;
    this.shooter = s;
    this.targets = def.targets.map((t, i) => {
      const b = new Bot(game, game.specParams('B'), 0xd9822b, 'rifle');
      b.team = 'B'; b.specId = i ? 'B' + (i + 1) : 'B'; b.specName = t.name; b.tdef = t;
      b.addSpecOverlays(0xffa040); b.view.noLos = true;
      return b;
    });
    game.bots.push(s, ...this.targets);
    game.round = { type: 'aim', firstShot: {} };
    this.marks = 1; // 0 off, 1 simple, 2 detailed
    this.buildMarks();
    this.start();
  }

  start() {
    const g = this.game, [x, z] = this.def.shooter;
    this.shooter.spawn(x, z, 'hold', { lookAt: new THREE.Vector3(0, 64, 0) });
    const eye = this.shooter.eyePos();
    for (const t of this.targets) this.spawnTarget(t, eye);
    this.respawns = [];
    this.cur = null; this.scanDir = 1;
    this.reset();
    g.frozen = false;
    this.next();
  }

  spawnTarget(t, eye = this.shooter.eyePos()) {
    const d = t.tdef;
    if (d.strafe) {
      const [x0, x1, z] = d.strafe;
      t.spawn(x0 + Math.random() * (x1 - x0), z, 'strafe', { strafeBounds: [x0, x1], lookAt: eye });
    } else t.spawn(d.at[0], d.at[1], 'hold', { lookAt: eye });
  }

  // forget the stats (new settings)
  reset() {
    this.log = [];
    this.pred = []; this.predErr = { now: [], seen: [], ahead: [], still: [] };
    this.pKey = JSON.stringify(this.shooter.p);
    this.since = this.game.now;
  }

  // the next target: among the live ones it can see, the closest to its crosshair; none in view -> keep scanning
  next() {
    const g = this.game, s = this.shooter, eye = s.eyePos();
    let t = null, best = Infinity;
    for (const c of this.targets) {
      if (!c.alive || !s.canSee(c)) continue;
      const a = anglesTo(eye, c.chestPos()), d = Math.hypot(angleDiff(a.yaw, s.yaw), a.pitch - s.pitch);
      if (d < best) { best = d; t = c; }
    }
    if (!t) { this.cur = null; return; }
    // the shooter keeps its crosshair where it is until it notices the new target
    s.setTarget(t);
    s.preaimPoint = eye.clone().addScaledVector(dirFromAngles(s.yaw, s.pitch), 600); s.preaimOff = { y: 0, p: 0 };
    const a = anglesTo(eye, t.headPos());
    this.cur = {
      t, name: t.specName, moving: !!t.tdef.strafe, t0: g.now, dist: t.body.pos.distanceTo(s.body.pos) / UNITS_PER_M,
      flick: Math.hypot(angleDiff(a.yaw, s.yaw), a.pitch - s.pitch),
      seen: null, firstShot: null, firstHit: null, kill: null, shots: 0, hits: 0, heads: 0, hsKill: false,
    };
  }

  finish(result) {
    const e = this.cur;
    e.result = result;
    this.log.push(e);
    if (this.log.length > 400) this.log.shift();
    this.next();
  }

  tick() {
    const g = this.game, now = g.now, s = this.shooter;
    if (JSON.stringify(s.p) !== this.pKey) this.reset();
    s.weapon.ammo = s.weapon.def.mag; s.weapon.reloadEnd = 0; // no reloads: only aim is measured
    for (const r of this.respawns) if (now >= r.at) { this.spawnTarget(r.t); r.done = true; }
    this.respawns = this.respawns.filter(r => !r.done);
    let e = this.cur;
    if (!e) this.next();
    e = this.cur;
    if (!e) { // nothing in view: turn to look (its crosshair sweeps sideways at eye level)
      const eye = s.eyePos(), a = anglesTo(eye, s.preaimPoint);
      s.preaimPoint.copy(eye).addScaledVector(dirFromAngles(a.yaw + this.scanDir * SCAN / 64, 0), 600);
      this.recordTrail();
      return;
    }
    if (e.seen === null && s.seenAt !== null) e.seen = s.seenAt;
    if (s.canSee(e.t)) e.lastInView = now;
    if (now - (e.lastInView ?? e.t0) > LOST) this.finish('lost');
    else if (now - e.t0 > TIMEOUT) this.finish('timeout');
    this.scorePrediction(now);
    this.recordTrail();
  }

  // how good the movement prediction is: each tick it predicts the head now and in 0.3 s; once that time comes,
  // compare with where the head really is. Baselines: the position it last saw (no prediction) and "it stays where
  // it was seen" for the 0.3 s one.
  scorePrediction(now) {
    const s = this.shooter, e = this.cur, pr = s.prediction, P = s.p, E = this.predErr;
    if (e && pr && s.seenAt !== null) {
      const t = e.t, head = t.headPos(), seen = s.perception.sample('head', now - P.trackDelayMs / 1000);
      E.now.push(pr[0].distanceTo(head));
      if (seen) E.seen.push(seen.distanceTo(head));
      this.pred.push({ due: now + 0.3, t, p: pr[3].clone(), still: seen ? seen.clone() : null });
    }
    while (this.pred.length && this.pred[0].due <= now + 1e-6) {
      const q = this.pred.shift();
      if (!q.t.alive) continue;
      const head = q.t.headPos();
      E.ahead.push(q.p.distanceTo(head));
      if (q.still) E.still.push(q.still.distanceTo(head));
    }
    for (const k in E) if (E[k].length > 3000) E[k].splice(0, E[k].length - 3000);
  }

  onFire(bot, now) {
    const e = this.cur;
    if (bot !== this.shooter || !e) return;
    e.shots++;
    if (e.firstShot === null) e.firstShot = now;
  }

  onHit(shooter, v, head, now) {
    if (!v.alive) this.respawns.push({ t: v, at: now + RESPAWN });
    const e = this.cur;
    if (shooter !== this.shooter || !e || v !== e.t) return;
    e.hits++; if (head) e.heads++;
    if (e.firstHit === null) e.firstHit = now;
    if (!v.alive) { e.kill = now; e.hsKill = head; this.finish('kill'); }
  }

  // ---------------------------------------------------------------- overlay
  buildMarks() {
    const tex = (draw) => {
      const c = document.createElement('canvas'); c.width = c.height = 64;
      const x = c.getContext('2d'); x.lineWidth = 6; draw(x);
      const t = new THREE.CanvasTexture(c); return t;
    };
    const sprite = (t, size) => {
      const m = new THREE.Sprite(new THREE.SpriteMaterial({ map: t, depthTest: false, depthWrite: false, sizeAttenuation: false, fog: false, transparent: true }));
      m.scale.set(size, size, 1); m.renderOrder = 6; m.frustumCulled = false;
      this.game.scene.add(m); return m;
    };
    this.mWant = sprite(tex(x => { x.strokeStyle = '#3dff6e'; x.beginPath(); x.arc(32, 32, 24, 0, 7); x.stroke(); }), 0.05);
    this.mHand = sprite(tex(x => { x.strokeStyle = '#ffd23d'; x.beginPath(); x.moveTo(12, 12); x.lineTo(52, 52); x.moveTo(52, 12); x.lineTo(12, 52); x.stroke(); }), 0.035);
    this.mCross = sprite(tex(x => { x.fillStyle = '#fff'; x.strokeStyle = '#000'; x.lineWidth = 4; x.beginPath(); x.arc(32, 32, 12, 0, 7); x.fill(); x.stroke(); }), 0.018);
    this.mTrue = sprite(tex(x => { x.fillStyle = '#ff3d3d'; x.beginPath(); x.arc(32, 32, 16, 0, 7); x.fill(); }), 0.014);
    this.mTarget = sprite(tex(x => { x.fillStyle = '#ffd23d'; x.beginPath(); x.moveTo(8, 14); x.lineTo(56, 14); x.lineTo(32, 54); x.fill(); }), 0.03);
    const geo = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(TRAIL * 3), 3));
    this.trailLine = new THREE.Line(geo, new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7, depthTest: false, fog: false }));
    this.trailLine.renderOrder = 5; this.trailLine.frustumCulled = false;
    this.game.scene.add(this.trailLine);
    this.mPred = sprite(tex(x => { x.strokeStyle = '#3de0ff'; x.beginPath(); x.arc(32, 32, 22, 0, 7); x.stroke(); }), 0.04);
    const pg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(4 * 3), 3));
    this.predLine = new THREE.Line(pg, new THREE.LineBasicMaterial({ color: 0x3de0ff, depthTest: false, fog: false }));
    this.predLine.renderOrder = 6; this.predLine.frustumCulled = false;
    this.game.scene.add(this.predLine);
    this.trail = [];
  }

  // distance at which the markers are drawn: the target's, else 600 u ahead
  markDist() {
    const s = this.shooter, d = s.aimDbg;
    return d?.onEnemy ? d.want.distanceTo(s.eyePos()) : (this.cur ? this.cur.t.headPos().distanceTo(s.eyePos()) : 600);
  }

  recordTrail() {
    const s = this.shooter, eye = s.eyePos(), D = this.markDist();
    this.trail.push(eye.addScaledVector(dirFromAngles(s.yaw, s.pitch), D));
    if (this.trail.length > TRAIL) this.trail.shift();
  }

  render() {
    const s = this.shooter, d = s.aimDbg, on = this.marks > 0 && !!d;
    for (const m of [this.mWant, this.mHand, this.mCross, this.mTrue, this.mTarget, this.trailLine]) m.visible = on;
    const pr = s.prediction, showPred = this.marks > 0 && !!pr && s.seenAt !== null;
    this.mPred.visible = this.predLine.visible = showPred;
    if (showPred) {
      this.mPred.position.copy(pr[0]);
      const pa = this.predLine.geometry.attributes.position;
      pr.forEach((q, i) => pa.setXYZ(i, q.x, q.y, q.z));
      pa.needsUpdate = true;
    }
    if (!on) return;
    this.mHand.visible = this.marks === 2;
    const eye = s.eyePos(), D = this.markDist();
    const at = (yaw, pitch, out) => out.copy(eye).addScaledVector(dirFromAngles(yaw, pitch), D);
    at(d.wy, d.wp, this.mWant.position);
    at(d.hy, d.hp, this.mHand.position);
    at(s.yaw, s.pitch, this.mCross.position);
    const t = this.cur?.t;
    this.mTrue.visible = this.marks === 2 && !!(t?.alive && d.onEnemy);
    if (this.mTrue.visible) (s.aimPart === 'head' ? t.headPos(this.mTrue.position) : t.chestPos(this.mTrue.position));
    this.mTarget.visible = !!t?.alive;
    if (t?.alive) this.mTarget.position.copy(t.headPos()).setY(t.headPos().y + 22);
    const a = this.trailLine.geometry.attributes.position;
    for (let i = 0; i < TRAIL; i++) { const p = this.trail[Math.min(i, this.trail.length - 1)] || eye; a.setXYZ(i, p.x, p.y, p.z); }
    a.needsUpdate = true;
  }

  dispose() {
    for (const m of [this.mWant, this.mHand, this.mCross, this.mTrue, this.mTarget, this.mPred]) { this.game.scene.remove(m); m.material.map.dispose(); m.material.dispose(); }
    this.game.scene.remove(this.predLine); this.predLine.geometry.dispose(); this.predLine.material.dispose();
    this.game.scene.remove(this.trailLine); this.trailLine.geometry.dispose(); this.trailLine.material.dispose();
  }

  // ---------------------------------------------------------------- readout
  summary(list) {
    const ok = list.filter(e => e.result === 'kill');
    const mean = (a) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;
    const shots = list.reduce((a, e) => a + e.shots, 0), hits = list.reduce((a, e) => a + e.hits, 0);
    return {
      n: list.length, kills: ok.length,
      react: mean(list.filter(e => e.seen !== null && e.firstShot !== null).map(e => e.firstShot - e.seen)),
      firstHit: mean(list.filter(e => e.seen !== null && e.firstHit !== null).map(e => e.firstHit - e.seen)),
      ttk: mean(ok.filter(e => e.seen !== null).map(e => e.kill - e.seen)),
      acc: shots ? hits / shots : NaN, heads: hits ? list.reduce((a, e) => a + e.heads, 0) / hits : NaN,
      hsKills: ok.length ? ok.filter(e => e.hsKill).length / ok.length : NaN,
      shotsPerKill: ok.length ? shots / ok.length : NaN,
    };
  }

  hud() {
    const s = this.shooter, P = this.game.settings;
    const ms = (v) => Number.isFinite(v) ? `${Math.round(v * 1000)} ms` : '—';
    const pc = (v) => Number.isFinite(v) ? `${Math.round(v * 100)}%` : '—';
    const row = (name, r) => `<tr><td>${name}</td><td>${r.n}</td><td>${ms(r.react)}</td><td>${ms(r.firstHit)}</td><td>${ms(r.ttk)}</td><td>${pc(r.acc)}</td><td>${pc(r.hsKills)}</td></tr>`;
    const L = this.log, e = this.cur;
    const E = this.predErr, cm = (a) => a.length ? `${Math.round(a.reduce((x, y) => x + y, 0) / a.length * 2.54)} cm` : '—';
    const state = !e ? 'looking for a target' : e.seen === null ? 'looking for it' : this.game.now < s.reactAt ? 'reacting' : e.firstHit === null ? 'aiming' : 'finishing it';
    const level = P.specA === 'custom' ? 'Custom' : P.specA[0].toUpperCase() + P.specA.slice(1);
    const marks = ['off', 'simple', 'detailed'][this.marks];
    const legend = this.marks === 0 ? '' : `<div class="k" style="margin-top:6px"><span style="color:#3dff6e">○ where it wants to aim</span> · <span style="color:#3de0ff">○— predicted head now → in 0.3 s</span> · ● its crosshair${this.marks === 2 ? ` · <span style="color:#ffd23d">✕ where its hand is going</span> · <span style="color:#ff6b6b">●</span> where the target really is` : ''}</div>`;
    return `<h4>Aim calibration · ${level}</h4>
      <div><span class="k">Now:</span> <b>${e ? e.name : '—'}</b>${e ? ` (${e.moving ? 'moving' : 'still'}, ${e.dist.toFixed(0)} m)` : ''} · ${state}</div>
      <table class="spec" style="margin-top:4px"><tr class="k"><td></td><td>targets</td><td>reaction</td><td>1st hit</td><td>kill</td><td>accuracy</td><td>HS</td></tr>
      ${row('Still', this.summary(L.filter(x => !x.moving)))}${row('Moving', this.summary(L.filter(x => x.moving)))}</table>
      <div class="k">Times from when it sees the target · restart when you change a setting</div>
      <div style="margin-top:4px"><span class="k">Movement prediction (head, average miss):</span> now ${cm(E.now)} <span class="k">(no prediction: ${cm(E.seen)})</span>
        · in 0.3 s ${cm(E.ahead)} <span class="k">(if it stayed: ${cm(E.still)})</span></div>${legend}
      <div class="k" style="margin-top:6px">B settings · M markers (${marks}) · R reset · T slow motion</div>`;
  }
}
