// Burst control (Exercises, and step F of the Full drill): learn the spray, the bullets you use most the most.
//
// In a match each extra bullet of a spray is about half as likely as the one before, so the sprays come in that
// proportion (lengthAt), from 2 bullets (1 isn't a spray): 2 3 2 4 2 3 2 5… Half are 2, a quarter 3; a new longest
// spray comes each time you've done twice as many. The magazine holds exactly that many bullets.
//
// The target (10 m away) moves after each spray you pass, so the first bullet is a real shot. It's a circle made of
// rings; every bullet must land inside the active one (RINGS: the centre for short sprays, further out for longer).
// A failed spray is tried again on the same target, as many times as it takes: it never moves until you pass.
// 2 minutes; your score is the sprays you passed, and the longest of them. Letting go
// early fails. The gun has no random spread here (WeaponState.noSpread), only its recoil: a miss is always your aim.
// What you see: the number of bullets above the target, the active ring lit (the others dim), each bullet green (inside) or red (outside), a magnified view with
// numbered bullets and, with Settings → Spray guide on, the path your crosshair has to follow.
import * as THREE from 'three';
import { WeaponState } from './weapon.js';
import { moveBox } from './maps.js';

const START = [0, -1000], WALL_Z = -600, TARGET_Y = 64, D2R = Math.PI / 180;
export const VIEW_RECOIL = 0.45; // share of the recoil that moves the view (main.js uses it for the camera)
export const LADDER_SECS = 120;

// the target's rings, from the centre out: radius (units) and the longest spray that must fit in it. Small enough that
// from 3 bullets on you can't pass without moving the mouse: 3 AK bullets need 4.5 u if you just aim low (M4 2.6), 4 need
// 10.3 (M4 6). The 2nd bullet only climbs about 1 u, so 2 bullets is mostly precise aim
export const RINGS = [{ r: 2.5, to: 3 }, { r: 4, to: 6 }, { r: 6, to: 10 }];
const MIN = 2, MAX = RINGS.at(-1).to;
// bullets in the i-th spray (from 1): each length half as often as the one before
export function lengthAt(i) { let n = MIN; while (i % 2 === 0 && n < MAX) { i /= 2; n++; } return n; }
export const ringOf = (n) => { const i = RINGS.findIndex(x => n <= x.to); return i < 0 ? RINGS.length - 1 : i; };
const ringLabel = (i) => `${i ? RINGS[i - 1].to + 1 : MIN}–${RINGS[i].to}`;

// recoil of each bullet of a full spray, standing still, trigger held: [{ p: up, y: right }] in degrees
const cache = new Map();
export function sprayOffsets(def) {
  if (!cache.has(def.id)) {
    const w = new WeaponState(def), body = { onGround: true, crouched: false, speed2d: 0, vel: { y: 0 } }, out = [];
    for (let t = 0; out.length < def.mag; t += 1 / 128) { w.update(1 / 128, t, body); if (w.canFire(t)) out.push(w.fire(t, body).punch); }
    cache.set(def.id, out);
  }
  return cache.get(def.id);
}

export function parkSprayWall(g, on = false) { moveBox(g.mapGroup, 'sprayWall', 0, on ? WALL_Z + 16 : -4500); }

export class SprayLadder {
  // opts.inFull: a step of the Full drill (it handles the intro, the results and the end)
  constructor(game, opts = {}) {
    this.game = game; this.opts = opts; this.marks = [];
    parkSprayWall(game, true);
    this.group = new THREE.Group(); game.scene.add(this.group);
    this.target = new THREE.Group(); this.target.position.set(0, TARGET_Y, WALL_Z - 0.5); this.target.rotation.y = Math.PI;
    this.group.add(this.target);
    this.guide = new THREE.Group(); this.group.add(this.guide);
    this.makeNumber();
    this.setRing(0);
    this.start(opts.inFull ? 0.6 : 3.5);
  }

  start(delay) {
    const g = this.game;
    this.i = 1; this.n = lengthAt(1); this.best = 0; this.passed = 0; this.tx = 0; this.ty = TARGET_Y; this.tries = []; this.t0 = null; this.msg = null; this.view = null;
    this.placeTarget(); g.lockMove = true; g.player.spawn(...START, 180);
    this.def = g.player.weapons[g.player.primary].def;
    this.gap(delay);
    if (!this.opts.inFull) g.setCenter('Burst control', 'Mostly 2 or 3 bullets, longer bursts less and less often. Every bullet inside the lit ring, then the target moves. 2 minutes.');
  }
  // between two sprays: no shooting (frozen), the marks stay up
  gap(secs) { this.phase = 'gap'; this.until = this.game.now + secs; this.game.frozen = true; }

  placeTarget() { this.target.position.set(this.tx, this.ty, WALL_Z - 0.5); this.number.position.set(this.tx, this.ty + RINGS.at(-1).r + 13, WALL_Z - 0.5); this.drawNumber(); }
  // how many bullets to fire, written on the wall just above the target
  makeNumber() {
    this.numCanvas = document.createElement('canvas'); this.numCanvas.width = 256; this.numCanvas.height = 128;
    this.numTex = new THREE.CanvasTexture(this.numCanvas); this.numTex.colorSpace = THREE.SRGBColorSpace;
    this.number = new THREE.Mesh(new THREE.PlaneGeometry(46, 23), new THREE.MeshBasicMaterial({ map: this.numTex, transparent: true, depthWrite: false }));
    this.number.rotation.y = Math.PI; this.group.add(this.number);
  }
  drawNumber() {
    const c = this.numCanvas.getContext('2d'); c.clearRect(0, 0, 256, 128);
    c.font = '800 124px system-ui, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle'; c.lineJoin = 'round';
    c.lineWidth = 16; c.strokeStyle = '#14181f'; c.strokeText(this.n, 128, 68); c.fillStyle = '#ffd23d'; c.fillText(this.n, 128, 68);
    this.numTex.needsUpdate = true;
  }
  // somewhere else on the wall, at least 45 u (6°) from where it was
  moveTarget() {
    let x, y; do { x = -130 + 260 * Math.random(); y = 45 + 45 * Math.random(); } while (Math.hypot(x - this.tx, y - this.ty) < 45);
    this.tx = x; this.ty = y; this.placeTarget(); this.clearMarks(); this.game.clearDecals();
    for (const o of this.guide.children) { o.geometry.dispose(); o.material.dispose(); }
    this.guide.clear(); this.guideDots = [];
  }

  // a new spray: a rested gun with n bullets in it
  arm() {
    const g = this.game, p = g.player, w = p.weapon;
    if (this.t0 === null) { this.t0 = g.now; g.setCenter('', ''); }
    w.reset(); w.ammo = this.n; w.reserve = 0; w.infinite = false; w.noSpread = true; // exactly n bullets, no reload, no random spread
    this.shots = []; this.lastShot = null;
    this.phase = 'live'; g.frozen = false;
    this.setRing(ringOf(this.n));
    this.drawGuide();
  }

  // draws the target with ring i active: filled and thickly outlined; the others are thin dim circles
  setRing(i) {
    if (this.ring === i) return;
    const changed = this.ring !== undefined;
    this.ring = i; this.ringAt = changed ? performance.now() : 0;
    for (const m of [...this.target.children]) { this.target.remove(m); m.geometry.dispose(); m.material.dispose(); }
    const add = (geo, color, z, opacity = 1) => { const m = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity })); m.position.z = z; this.target.add(m); return m; };
    const out = RINGS.at(-1).r, r = RINGS[i].r;
    add(new THREE.CircleGeometry(out + 0.6, 64), 0x14181f, 0);
    add(new THREE.CircleGeometry(r, 64), 0x2f6fb5, 0.05);
    RINGS.forEach((q, k) => { if (k !== i) add(new THREE.RingGeometry(q.r - 0.12, q.r + 0.12, 64), k < i ? 0x86b6e8 : 0x59606c, 0.1); });
    add(new THREE.CircleGeometry(0.4, 20), 0xffffff, 0.12);
    this.edge = add(new THREE.RingGeometry(r, r + 0.6, 64), 0xffd23d, 0.15, 0.999);
  }

  secs() { return LADDER_SECS; }
  left() { return this.t0 === null ? this.secs() : Math.max(0, this.secs() - (this.game.now - this.t0)); }
  get over() { return this.phase === 'done'; }

  tick() {
    const g = this.game, now = g.now, p = g.player;
    if (this.phase === 'done') { if (!this.opts.inFull && now > this.until) this.start(2); return; } // Play again: a new run
    if (p.current !== p.primary) { g.switchWeapon(p.primary); return; }
    const firing = this.phase === 'live' && this.shots.length > 0;
    if (this.t0 !== null && this.left() <= 0 && !firing) return this.end(); // a spray already going may finish
    if (this.phase === 'gap') { if (now >= this.until) this.arm(); return; }
    // let go with bullets left: that's not a spray
    if (firing && !g.mouseDown && now - this.lastShot > this.def.fireInterval * 1.6) this.judge(true);
  }

  onShot(now, hit) {
    if (this.phase !== 'live') return true;
    if (!this.shots.length) { this.clearMarks(); this.game.clearDecals(); } // the last spray stays up until you shoot again
    const im = hit.impacts?.[0], onWall = im && im.world?.box === this.wallBox();
    // where it went, from the target's centre, as you see it: x right, y up
    const x = onWall ? this.tx - im.point.x : null, y = onWall ? im.point.y - this.ty : null;
    const ok = onWall && Math.hypot(x, y) <= RINGS[this.ring].r;
    this.shots.push({ x, y, ok }); this.lastShot = now; this.view = this.shots;
    if (onWall) this.mark(im.point, ok);
    if (ok && !this.game.headless) { this.game.hitmarker(false); this.game.sound.hit(false, true, true); }
    this.lightGuide();
    if (this.shots.length >= this.n) this.judge(false);
    return true;
  }
  onKill() {}
  onBotShot() {}
  wallBox() { return this.game.mapGroup?.userData.movable?.sprayWall?.box; }

  judge(letGo) {
    const g = this.game, s = this.shots, hits = s.filter(x => x.ok).length, n = this.n, clean = hits === s.length;
    const ok = !letGo && clean;
    this.tries.push([+(g.now - this.t0).toFixed(2), n, ok ? 1 : 0, hits, n, letGo && clean ? 1 : 0]);
    g.mouseDown = false; g.clickQueued = false; // press again for the next one
    if (ok) {
      const longest = n > this.best; this.best = Math.max(this.best, n);
      this.msg = { ok, main: `✓ ${n} bullets`, sub: longest && n > MIN ? 'your longest yet' : 'all inside' };
      this.chime(n);
      this.passed++; this.next();
    } else {
      const first = s.findIndex(x => !x.ok) + 1;
      this.msg = clean ? { ok, main: `✗ Let go after ${s.length} of ${n}`, sub: 'hold until the last bullet' }
        : { ok, main: `✗ Bullet ${first} went out`, sub: `${hits} of ${s.length} inside${this.advice()}` };
      this.buzz();
    }
    this.msg.at = g.now;
    this.gap(ok ? 0.4 + 0.03 * n : 0.9 + 0.03 * n);
  }
  // the next spray, on a target somewhere else (straight away: use the pause to get on it)
  next() { this.i++; this.n = lengthAt(this.i); this.setRing(ringOf(this.n)); this.moveTarget(); }
  // which way the misses went, and so what to change
  advice() {
    const m = this.shots.filter(x => !x.ok && x.x !== null); if (!m.length) return '';
    const x = m.reduce((a, q) => a + q.x, 0) / m.length, y = m.reduce((a, q) => a + q.y, 0) / m.length;
    if (Math.hypot(x, y) < 1.5) return '';
    return Math.abs(y) >= Math.abs(x) ? (y > 0 ? ' · misses went high: pull down more' : ' · misses went low: pull down less')
      : (x > 0 ? ' · misses went right: pull more to the left' : ' · misses went left: pull more to the right');
  }

  end() {
    const g = this.game;
    this.phase = 'done'; this.until = g.now + 0.3; g.frozen = true; this.guide.clear();
    if (this.opts.inFull) return;
    const r = this.result(), hist = loadLadder(), before = Math.max(0, ...hist.filter(x => x.weapon === r.weapon && x.passed != null).map(x => x.passed));
    hist.unshift({ date: new Date().toISOString(), sens: g.settings.sens, ...r }); hist.length = Math.min(hist.length, 50);
    try { localStorage.setItem('ladderHist', JSON.stringify(hist)); } catch { /* private mode */ }
    g.setCenter(`${r.passed} bursts passed`, `Longest: ${r.reached} bullets. ${r.passed > before && before ? `New best (was ${before}). ` : ''}Your results are in the menu (Esc). Play to go again.`, '#7dff9a');
    showLadderReport();
    if (!g.headless && document.pointerLockElement) document.exitPointerLock();
  }
  // ev: every spray as [seconds in, bullets, passed 1/0, hits, needed, let go early 1/0]
  result() {
    const T = this.tries, by = {}; // by: per length [passed, tries]
    for (const [, n, ok] of T) { const b = by[n] ||= [0, 0]; b[0] += ok; b[1]++; }
    return { passed: this.passed, reached: this.best, weapon: this.def.id, tries: T.length, fails: T.length - this.passed, by, ev: T };
  }

  dispose() {
    const g = this.game, w = g.player.weapons[g.player.primary];
    g.lockMove = false; g.frozen = false; g.clearDecals(); this.clearMarks(); parkSprayWall(g, false);
    w.reset(); w.infinite = true; w.noSpread = false;
    this.numTex.dispose();
    this.group.traverse(o => { o.geometry?.dispose(); o.material?.dispose(); }); g.scene.remove(this.group);
    this.el?.remove(); this.zoom?.remove(); this.el = null; this.done = true;
  }

  // ---- sounds: a chime that climbs with the bullets, a harsh buzz and a shake for a fail
  beep(...a) { if (!this.game.headless) this.game.sound._beep(...a); }
  chime(n) { const f = 520 * 2 ** (n / 20); this.beep(f, 0.1, 0.35, 'triangle'); setTimeout(() => this.beep(f * 1.5, 0.2, 0.4, 'triangle'), 70); }
  buzz() {
    if (this.game.headless) return;
    this.beep(140, 0.25, 0.4, 'sawtooth'); this.beep(147, 0.25, 0.4, 'sawtooth');
    this.game.canvas.animate?.([{ transform: 'translate(0,0)' }, { transform: 'translate(-6px,3px)' }, { transform: 'translate(5px,-3px)' }, { transform: 'translate(-3px,2px)' }, { transform: 'translate(0,0)' }], 180);
  }

  // ---- what you see
  dot(r, color, x, y, z, opacity = 1) {
    const m = new THREE.Mesh(new THREE.CircleGeometry(r, 20), new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity }));
    m.position.set(x, y, z); m.rotation.y = Math.PI; return m;
  }
  mark(pt, ok) {
    const z = WALL_Z - 1.4 - this.marks.length * 0.01; // the latest on top
    for (const m of [this.dot(0.9, 0x000000, pt.x, pt.y, z), this.dot(0.7, ok ? 0x3dff6e : 0xff4a4a, pt.x, pt.y, z - 0.005)]) { this.group.add(m); this.marks.push(m); }
  }
  clearMarks() { for (const m of this.marks) { this.group.remove(m); m.geometry.dispose(); m.material.dispose(); } this.marks = []; }
  // the crosshair's path for this spray: against the recoil, minus the part the view already shows
  drawGuide() {
    for (const o of this.guide.children) { o.geometry.dispose(); o.material.dispose(); }
    this.guide.clear(); this.guideDots = [];
    if (!this.game.settings.showPattern || this.n < 2) return;
    const eye = this.game.player.eyePos(), dz = WALL_Z - eye.z, k = 1 - VIEW_RECOIL, yaw0 = Math.atan2(this.tx - eye.x, dz), base = Math.atan2(this.ty - eye.y, Math.hypot(this.tx - eye.x, dz));
    const pts = sprayOffsets(this.def).slice(0, this.n).map(o => {
      const yaw = yaw0 + o.y * k * D2R, pitch = base - o.p * k * D2R; // yaw > 0 turns left, which is +x here
      return new THREE.Vector3(eye.x + Math.tan(yaw) * dz, eye.y + (Math.tan(pitch) * dz) / Math.cos(yaw), WALL_Z - 1);
    });
    const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xf0a63a, transparent: true, opacity: 0.55 }));
    this.guide.add(line);
    this.guideDots = pts.map(q => { const d = this.dot(0.5, 0xf0a63a, q.x, q.y, WALL_Z - 1.1); this.guide.add(d); return d; });
    this.lightGuide();
  }
  lightGuide() {
    (this.guideDots || []).forEach((d, i) => { const on = i === this.shots.length; d.scale.setScalar(on ? 2 : 1); d.material.color.setHex(on ? 0xffffff : 0xf0a63a); d.position.z = WALL_Z - (on ? 1.2 : 1.1); });
  }

  // the sign above the target: bullets in this spray, hits so far, the result of the last one, time left
  drawSign() {
    if (this.game.headless || typeof document === 'undefined') return;
    const show = this.t0 !== null && this.phase !== 'done' && document.getElementById('menu')?.classList.contains('hidden') !== false;
    if (!show) { if (this.el) this.el.style.display = this.zoom.style.display = 'none'; return; }
    let el = this.el;
    if (!el) {
      el = this.el = document.createElement('div'); el.id = 'ladder-sign';
      el.innerHTML = '<div class="n"></div><div class="need"></div><div class="bar"><i></i></div><div class="msg"></div>';
      document.body.appendChild(el);
      this.zoom = document.createElement('canvas'); this.zoom.id = 'ladder-zoom'; this.zoom.width = this.zoom.height = 480;
      document.body.appendChild(this.zoom);
    }
    const q = (c) => el.querySelector(c), live = this.phase === 'live', hits = live ? this.shots.filter(x => x.ok).length : 0, left = this.left();
    el.style.display = this.zoom.style.display = '';
    this.drawZoom();
    q('.n').textContent = `${this.n} bullets`;
    const out = live && this.shots.length > hits, grow = (performance.now() - this.ringAt) / 1000;
    q('.need').textContent = out ? 'one went out' : 'all inside the lit ring';
    q('.need').style.color = out ? '#ff8a8a' : '';
    this.edge.material.opacity = grow < 1.5 ? 0.35 + 0.65 * Math.abs(Math.cos(grow * 8)) : 1; // it blinks when the active ring changes
    q('.bar i').style.width = `${100 * left / this.secs()}%`; q('.bar i').style.background = left < 15 ? '#ff6b6b' : '#7fb2ff';
    const m = this.msg, on = m && !(live && this.shots.length); q('.msg').style.visibility = on ? '' : 'hidden';
    if (m) { q('.msg').textContent = `${m.main} · ${m.sub}`; q('.msg').style.color = m.ok ? '#7dff9a' : '#ff8a8a'; }
  }
  // the target magnified, beside it: the lit ring, which spray lengths each ring is for, and every bullet of this spray
  // (or the last one) with its number. Bullets too far off sit on the edge
  drawZoom() {
    const shots = this.view || [], key = `${shots.length}|${this.ring}|${this.tries.length}`; if (key === this.zoomKey) return;
    this.zoomKey = key;
    const c = this.zoom.getContext('2d'), S = this.zoom.width, R = 9, k = S / 2 / R; // 9 u from the centre to the edge
    c.setTransform(1, 0, 0, 1, 0, 0); c.clearRect(0, 0, S, S); c.translate(S / 2, S / 2);
    c.fillStyle = 'rgba(12,16,22,.82)'; c.fillRect(-S / 2, -S / 2, S, S);
    const circle = (r) => { c.beginPath(); c.arc(0, 0, r * k, 0, 7); };
    circle(RINGS[this.ring].r); c.fillStyle = 'rgba(47,111,181,.6)'; c.fill();
    RINGS.forEach((q, i) => { circle(q.r); c.lineWidth = i === this.ring ? 8 : 2; c.strokeStyle = i === this.ring ? '#ffd23d' : i < this.ring ? '#86b6e8' : '#59606c'; c.stroke(); });
    circle(0.3); c.fillStyle = '#fff'; c.fill();
    c.textAlign = 'center'; c.textBaseline = 'middle';
    RINGS.forEach((q, i) => { // the label sits just inside the ring's bottom edge
      const on = i === this.ring, y = (q.r - 0.55) * k; c.font = `${on ? 800 : 600} ${on ? 22 : 17}px system-ui, sans-serif`;
      c.fillStyle = on ? '#ffd23d' : '#9aa3b0'; c.fillText(ringLabel(i), 0, y);
    });
    c.font = '700 20px system-ui, sans-serif';
    shots.forEach((s, i) => {
      const lim = R - 0.6, x = s.x === null ? lim : Math.max(-lim, Math.min(lim, s.x)), y = s.y === null ? lim : Math.max(-lim, Math.min(lim, s.y));
      c.beginPath(); c.arc(x * k, -y * k, 14, 0, 7); c.fillStyle = s.ok ? '#3dff6e' : '#ff5a5a'; c.fill(); c.lineWidth = 2; c.strokeStyle = '#000'; c.stroke();
      c.fillStyle = '#000'; c.fillText(i + 1, x * k, -y * k + 1);
    });
  }
  line() {
    let next = 1; while (next < 4096 && (next < this.i || lengthAt(next) <= this.best)) next *= 2; // the first spray of a new length
    return `Passed <b>${this.passed}</b> · fails ${this.tries.length - this.passed} · longest <b>${this.best}</b>${lengthAt(next) > this.best ? ` · ${lengthAt(next)} bullets ${next === this.i ? 'now' : `in ${next - this.i}`}` : ''}`;
  }
  hud() {
    this.drawSign();
    const l = Math.ceil(this.left());
    return { score: 'Burst control', timer: this.phase === 'done' ? '' : `${Math.floor(l / 60)}:${String(l % 60).padStart(2, '0')} left`, drill: `<h4>Burst control</h4><div>${this.line()}</div><div class="k" style="margin-top:4px">Every bullet inside the lit (yellow) ring: bigger for longer bursts. Hold to the last bullet. Dots: where to move your crosshair (Settings → Spray guide).</div>` };
  }
}

function loadLadder() { try { return JSON.parse(localStorage.getItem('ladderHist') || '[]'); } catch { return []; } }
const NAMES = { rifle: 'AK-47', rifle2: 'M4A4' };
export function ladderLine(r) {
  if (r.passed == null) return `<b>${r.reached} / ${r.mag}</b> bullets (older version) · ${r.tries} bursts, ${r.fails} failed`;
  const by = Object.entries(r.by).map(([n, [ok, all]]) => `${n}: ${ok}/${all}`).join(' · ');
  return `<b>${r.passed}</b> passed, ${r.fails} failed · longest <b>${r.reached}</b><br><span class="k">by bullets: ${by}</span>`;
}
export function showLadderReport() {
  const el = document.getElementById('ladder-report'); if (!el) return;
  const h = loadLadder().filter(x => x.passed != null); // older runs: another exercise
  if (!h.length) { el.innerHTML = '<p class="note">No results yet. Press Play: 2 minutes.</p>'; return; }
  const best = Object.entries(NAMES).map(([id, name]) => { const q = h.filter(x => x.weapon === id); return q.length ? `${name} <b>${Math.max(...q.map(x => x.passed))}</b>` : ''; }).filter(Boolean).join(' · ');
  el.innerHTML = `<div class="ac-report"><div>Best: ${best} bursts passed</div><table class="ac-t" style="margin-top:6px">${h.slice(0, 8).map(x => `<tr><td>${new Date(x.date).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</td><td>${NAMES[x.weapon] || ''}</td><td>${ladderLine(x)}</td></tr>`).join('')}</table></div>`;
}
