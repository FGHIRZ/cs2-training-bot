// Stop at the gap (step A of the Full drill): run around a big ring, stop where the shot is open, fire.
//
// A sphere stands in the middle of the arena inside a cylinder that hides all of it except through one gap. You're on a
// ring around it. Strafe until the gap faces you, stop, and shoot the sphere through it: the bullet must really go
// through the gap, and you must have been stopped (WeaponState.isAccurate: under 34% of your run speed). Then the
// cylinder turns and the gap is somewhere else, left or right: an arrow says which way to strafe. Now and then it moves only a little.
// Each gap is one strafe, one stop, one bullet. A shot while moving, a second move after the stop, a shot without a real strafe or a
// miss: red screen, buzzer, points lost, your row back to 0, and you're put back where that move started. The gap narrows over
// the step, so you have to stop closer to the right place. No beat, no time limit per gap.
import * as THREE from 'three';
import { POINTS } from './score.js';

const D2R = Math.PI / 180;
export const RING = {
  r: 360, band: 40,          // the ring you run on: its radius, and how far in / out of it you can go
  sphere: 40, y: 64,         // the target, at eye height
  cyl: 95, h: 128,           // the cylinder around it: solid from the sphere out to here, so the gap is a channel you have
                             // to line up with (a thin one would show you the sphere's edge from far off to the side)
  gap: [12, 5],              // half-width of the gap (units), first and last. Aiming at the middle works within ±7° of it
                             // (45 u of ring), then ±3° (19 u); slanting your shot, within ±19°, then ±8°
  turn: [28, 60],            // how far the gap moves each time (degrees): 175 to 380 u to strafe
  small: { p: 0.25, turn: [9, 13], gap: 4 }, // from time to time a very small move instead (55 to 80 u), with a gap narrow
                             // enough (±7° slanting) that you can't just hit it from where you stand
  go: 0.45, stop: 0.34,      // shares of your run speed: above go you're strafing, under stop you've stopped (accurate)
  run: 0.65,                 // a big move must reach this: no walking there
  slack: 0.15, over: 0.7,    // just after the stop, holding the opposite key a bit too long isn't a second move
  redo: 0.8,                 // seconds you're held after a fault
  turnTime: 0.35,            // seconds the cylinder takes to turn (your bullets don't count meanwhile)
};
const wrap = (a) => ((a + 180) % 360 + 360) % 360 - 180;
const avg = (a) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : null);

export class StopRing {
  constructor(game, score) {
    this.game = game; this.score = score; this.k = 0;
    this.list = []; this.n = { good: 0, moving: 0, blocked: 0, out: 0, again: 0, lazy: 0 }; this.streak = 0; this.best = 0; this.heldTill = null;
    this.group = new THREE.Group(); game.scene.add(this.group);
    const add = (geo, mat, y) => { const m = new THREE.Mesh(geo, mat); m.position.y = y; this.group.add(m); return m; };
    this.ball = add(new THREE.SphereGeometry(RING.sphere, 48, 32), new THREE.MeshStandardMaterial({ color: 0xff8a2a, emissive: 0xff6a00, emissiveIntensity: 0.55, roughness: 0.5 }), RING.y);
    // the ring on the floor: the track and its two edges
    const flat = (r0, r1, color, opacity, y) => { const m = add(new THREE.RingGeometry(r0, r1, 128), new THREE.MeshBasicMaterial({ color, transparent: true, opacity, side: THREE.DoubleSide, depthWrite: false }), y); m.rotation.x = -Math.PI / 2; };
    const a = RING.r - RING.band - 16, b = RING.r + RING.band + 16;
    flat(a, b, 0x5fa0e8, 0.16, 0.6); flat(a - 4, a, 0xffd23d, 0.9, 0.7); flat(b, b + 4, 0xffd23d, 0.9, 0.7);
    this.shell = new THREE.Group(); this.group.add(this.shell);
    this.dot = add(new THREE.SphereGeometry(2.2, 12, 8), new THREE.MeshBasicMaterial({ color: 0xffffff }), 0); this.dot.visible = false;
    game.player.spawn(0, -RING.r, 180);
    this.from = this.to = 180; this.turnAt = -9; this.half = RING.gap[0]; this.buildShell();
  }

  // the cylinder with its gap at angle 0 (the group is turned to put it where it goes); yellow edges mark the gap
  buildShell() {
    this.clearShell();
    const w = this.half, h = Math.asin(w / RING.cyl), zo = RING.cyl * Math.cos(h), zi = RING.sphere * 0.9, add = (geo, mat) => { const m = new THREE.Mesh(geo, mat); this.shell.add(m); return m; };
    add(new THREE.CylinderGeometry(RING.cyl, RING.cyl, RING.h, 96, 1, true, h, 2 * Math.PI - 2 * h), new THREE.MeshStandardMaterial({ color: 0x8f9ad2, roughness: 0.7, side: THREE.DoubleSide })).position.y = RING.h / 2;
    for (const s of [-1, 1]) add(new THREE.BoxGeometry(1.6, RING.h, 1.6), new THREE.MeshBasicMaterial({ color: 0xffd23d })).position.set(s * (w + 0.8), RING.h / 2, zo);
    for (const s of [-1, 1]) add(new THREE.BoxGeometry(1, RING.h, zo - zi), new THREE.MeshStandardMaterial({ color: 0x4d568c, roughness: 0.8 })).position.set(s * (w + 0.5), RING.h / 2, (zo + zi) / 2);
    const cap = add(new THREE.CylinderGeometry(RING.cyl, RING.cyl, 2, 96), new THREE.MeshStandardMaterial({ color: 0x8f9ad2, roughness: 0.8 })); cap.position.y = RING.h + 1;
  }
  clearShell() { for (const m of [...this.shell.children]) { this.shell.remove(m); m.geometry.dispose(); m.material.dispose(); } }

  begin() { this.t0 = this.game.now; this.next(); }

  // the gap goes somewhere else on the ring, to your left or your right
  next() {
    const g = this.game;
    this.small = this.list.length > 0 && Math.random() < RING.small.p;
    const [lo, hi] = this.small ? RING.small.turn : RING.turn;
    this.half = this.small ? RING.small.gap : RING.gap[0] + (RING.gap[1] - RING.gap[0]) * this.k; this.buildShell();
    this.from = this.gapAt(g.now);
    this.to = this.myAngle() + (Math.random() < 0.5 ? -1 : 1) * (lo + (hi - lo) * Math.random());
    this.turnAt = g.now; this.tries = 0;
    const p = g.player.body.pos; this.start = [p.x, p.z]; this.leg = 'wait'; this.peak = 0; // wait, go, then stop
  }
  turning(now) { return now - this.turnAt < RING.turnTime; }
  gapAt(now) { const u = Math.max(0, Math.min(1, (now - this.turnAt) / RING.turnTime)), e = u * u * (3 - 2 * u); return this.from + wrap(this.to - this.from) * e; }
  myAngle() { const p = this.game.player.body.pos; return Math.atan2(p.x, p.z) / D2R; } // your yaw when you look at the middle
  offset() { return wrap(this.to - this.myAngle()); } // degrees to the gap: > 0 to your right
  // is there a line from you to the sphere through the gap?
  open() {
    const p = this.game.player.body.pos, r = Math.hypot(p.x, p.z), a = Math.abs(this.offset()) * D2R, w = this.half;
    return Math.abs(a) < Math.PI / 2 && (r * Math.sin(a) - w) / (r * Math.cos(a) - RING.cyl) <= 2 * w / (RING.cyl - RING.sphere);
  }

  // k: how far into the step (0..1)
  tick(now, k = 0) {
    const g = this.game, b = g.player.body, w = g.player.weapon;
    this.k = k;
    // keep you on the ring: slide along its edges
    const r = Math.hypot(b.pos.x, b.pos.z) || 1, lim = Math.max(RING.r - RING.band, Math.min(RING.r + RING.band, r));
    if (lim !== r) {
      const nx = b.pos.x / r, nz = b.pos.z / r, out = b.vel.x * nx + b.vel.z * nz;
      b.pos.x = nx * lim; b.pos.z = nz * lim;
      if (out * (r - lim) > 0) { b.vel.x -= out * nx; b.vel.z -= out * nz; }
    }
    if (w.ammo < 5 && !w.def.melee) { if (w.reloading) w.reloadEnd = 0; w.ammo = w.def.mag; } // never empty
    this.shell.rotation.y = this.gapAt(now) * D2R;
    if (this.heldTill !== null) { // after a fault: held, then the same move again
      g.mouseDown = g.clickQueued = false;
      if (now >= this.heldTill) { this.heldTill = null; g.frozen = false; }
    } else if (this.start) {
      if (this.turning(now)) g.mouseDown = g.clickQueued = false; // no bullet while it turns
      const v = b.speed2d / w.def.maxSpeed;
      this.peak = Math.max(this.peak, v);
      if (this.leg === 'wait' && v > RING.go) this.leg = 'go';
      else if (this.leg === 'go' && v < RING.stop) { this.leg = 'stop'; this.stopAt = now; }
      else if (this.leg === 'stop' && v > (now - this.stopAt < RING.slack ? RING.over : RING.go)) this.fault('again', 'You moved again: one stop only');
    }
    this.ball.material.emissiveIntensity = 0.55 + 1.2 * Math.max(0, 1 - (now - (this.hitAt ?? -9)) / 0.3);
    if (this.dot.visible && now > this.dotTill) this.dot.visible = false;
  }

  // what a bullet from o along d meets: the shell, or the sphere through the gap
  trace(o, d, now) {
    const a = d.x * d.x + d.z * d.z, b = o.x * d.x + o.z * d.z, q = b * b - a * (o.x * o.x + o.z * o.z - RING.cyl ** 2);
    if (q < 0) return { why: 'out' };
    const at = o.clone().addScaledVector(d, (-b - Math.sqrt(q)) / a);
    if (at.y < 0 || at.y > RING.h) return { why: 'out' };
    // seen from the gap: how far to its side a point is, and whether it's on its side of the cylinder
    const g = this.gapAt(now) * D2R, side = (v) => v.x * Math.cos(g) - v.z * Math.sin(g), front = (v) => v.x * Math.sin(g) + v.z * Math.cos(g);
    if (front(at) < 0 || Math.abs(side(at)) > this.half) return { why: 'blocked', at };
    const c = o.clone(); c.y -= RING.y;
    const m = c.dot(d), s = m * m - (c.lengthSq() - RING.sphere ** 2);
    if (s < 0) return { why: Math.abs(side(o.clone().addScaledVector(d, -m))) > this.half ? 'blocked' : 'out' };
    const end = o.clone().addScaledVector(d, -m - Math.sqrt(s));
    return { why: Math.abs(side(end)) > this.half ? 'blocked' : 'good', at: end }; // blocked: into the channel's wall
  }

  onShot(now, hit, info) {
    const g = this.game;
    g.clearDecals(); // no bullet holes on the far wall behind the cylinder
    g.mouseDown = g.clickQueued = false; // one bullet per click, whatever you hold
    if (this.turning(now) || this.heldTill !== null) return true;
    const o = g.player.eyePos(), d = hit.point.clone().sub(o).normalize(), tr = this.trace(o, d, now);
    const why = !info.accurate ? 'moving' : this.leg === 'wait' || (!this.small && this.peak < RING.run) ? 'lazy' : tr.why, ok = why === 'good', first = this.tries === 0;
    if (tr.at) { this.dot.position.copy(tr.at); this.dot.material.color.setHex(ok ? 0x7dff9a : 0xff5050); this.dot.visible = true; this.dotTill = now + 0.8; }
    if (!ok) {
      this.fault(why, why === 'moving' ? `You shot while moving (${Math.round(info.speed)} u/s)` : why === 'lazy' ? 'No real strafe: run, then stop' : why === 'blocked' ? 'Blocked by the cylinder' : 'You missed the sphere');
      return true;
    }
    const secs = now - this.turnAt;
    this.n.good++; this.tries++;
    this.list.push([+(now - this.t0).toFixed(2), Math.round(secs * 1000), first ? 1 : 0, this.tries, +this.half.toFixed(1), this.small ? 1 : 0]);
    this.streak++; this.best = Math.max(this.best, this.streak); this.hitAt = now;
    this.flash = { text: `${secs.toFixed(1)} s`, ok, at: now };
    this.score?.good(POINTS.A, { k: (1 + this.k) * (this.small ? 1.5 : 1), level: Math.min(3, Math.floor(this.streak / 4)), word: this.streak > 1 ? `${this.streak} in a row` : '' });
    this.next();
    return true;
  }
  // anything but one strafe, one stop, one good bullet: punished, and back to where this move started
  fault(why, text) {
    const g = this.game, p = g.player;
    this.n[why]++; this.tries++; this.streak = 0;
    this.score?.fail(text, POINTS.lose.A);
    p.body.pos.x = this.start[0]; p.body.pos.z = this.start[1]; p.body.vel.set(0, 0, 0);
    p.yaw = this.myAngle(); p.pitch = 0;
    this.leg = 'wait'; this.peak = 0; g.frozen = true; g.mouseDown = g.clickQueued = false; this.heldTill = g.now + RING.redo;
  }

  // around the crosshair: the arrow to the side you have to strafe to (gone once you can hit the sphere through the gap);
  // under it, what your last shot did. (Speed and ACCURATE: the game's own bar at the bottom)
  draw(now, live = true) {
    if (this.game.headless || typeof document === 'undefined') return;
    let el = this.el;
    if (!el) {
      el = this.el = document.createElement('div');
      el.id = 'ring-ov';
      el.style.cssText = 'position:fixed;left:50%;top:50%;pointer-events:none;z-index:6;font:600 13px system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000';
      const arrow = (id, x, pts) => `<svg id="${id}" width="64" height="80" style="position:absolute;left:${x}px;top:-40px;overflow:visible"><polygon points="${pts}" fill="#ffd23d" stroke="#14181f" stroke-width="4" stroke-linejoin="round"/></svg>`;
      el.innerHTML = `${arrow('rov-l', -214, '60,4 4,40 60,76')}${arrow('rov-r', 150, '4,4 60,40 4,76')}
        <div style="position:absolute;left:-150px;top:-250px;width:300px;text-align:center"><b id="rov-row" style="display:block;font:700 64px/1 var(--head)"></b><span style="font-size:16px">clean in a row</span> <span id="rov-best" style="font-size:16px"></span></div>
        <div id="rov-flash" style="position:absolute;left:-120px;top:120px;width:240px;text-align:center;font-size:18px"></div>`;
      document.body.appendChild(el);
      this.q = (id) => el.querySelector('#' + id);
    }
    el.style.display = !live || document.getElementById('menu')?.classList.contains('hidden') === false ? 'none' : '';
    const q = this.q, off = this.offset(), far = !this.open();
    q('rov-l').style.display = far && off < 0 ? '' : 'none';
    q('rov-r').style.display = far && off > 0 ? '' : 'none';
    q('rov-row').textContent = this.streak; q('rov-row').style.color = this.streak >= 10 ? '#ffd257' : this.streak >= 4 ? '#7dffb0' : '#fff'; q('rov-best').textContent = this.best ? `(best ${this.best})` : '';
    const f = this.flash, fl = q('rov-flash'), on = f && now - f.at < 0.9;
    fl.textContent = on ? f.text : ''; if (on) { fl.style.color = f.ok ? '#7dff9a' : '#ff7070'; fl.style.opacity = String(1 - (now - f.at) / 0.9); }
  }

  line() {
    const n = this.n, all = Object.values(n).reduce((a, v) => a + v, 0), t = avg(this.list.slice(-10).map((x) => x[1]));
    return `Clean <b>${n.good}</b> / ${all} moves${t ? ` · ${(t / 1000).toFixed(1)} s each` : ''}`;
  }
  // gaps: [seconds into the step, ms it took, 1 if the first try was good, tries it took, half-width of the gap (units), 1 if it was a small move]
  result() {
    const n = this.n, t = avg(this.list.map((x) => x[1]));
    return { ring: { hits: n.good, shots: Object.values(n).reduce((a, v) => a + v, 0), again: n.again, lazy: n.lazy, moving: n.moving, blocked: n.blocked, out: n.out, clean: this.list.filter((x) => x[2]).length, time: t == null ? null : t / 1000, best: this.best }, gaps: this.list };
  }
  dispose() {
    if (this.heldTill !== null) { this.heldTill = null; this.game.frozen = false; }
    this.el?.remove(); this.el = null; this.clearShell(); this.game.scene.remove(this.group);
    for (const m of this.group.children) { m.geometry?.dispose(); m.material?.dispose(); }
  }
}
