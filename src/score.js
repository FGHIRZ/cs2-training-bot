// The score of a Full drill run, with its combo and everything that celebrates or punishes: points that pop on the
// screen, dings that climb with the combo, coins and flashes for the big ones, the red screen and buzzer for a bad strafe.
//
// Points = base x difficulty x combo. The bases are set so a minute of any step is worth about as much at a normal
// pace (measured on real runs: about 20 clean shots a minute in A, 105 bullets in B, 5 kills in C, 25 taps and 5 kills
// in D, 7 duels in E). Difficulty goes from 1 up as a step gets harder. The combo grows with each success, a miss
// ends it. Headless games count the points without the show.
export const POINTS = {
  A: 70,                                          // a clean stop and shot (x1.5 for a small move)
  B: 30,                                          // a good bullet
  C: 300, Cfast: 150,                             // a headshot, and up to this much more for a quick one
  D: { tap: [20, 35, 50], head: [100, 150, 250], body: 40 }, // by timing: good, great, perfect
  E: 200, Edmg: 30,                               // a duel won, a body hit
  F: 40,                                          // per bullet of a burst you pass
  lose: { A: 100, D: 25 },                        // what a bad strafe costs
};
const STAGES = [0, 3, 6, 10, 15];                 // combo needed for x1, x2, x3, x4, x5
const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24]; // a major pentatonic: any run of notes sounds right
const note = (i, f = 659) => f * 2 ** (SCALE[Math.max(0, Math.min(SCALE.length - 1, i))] / 12);
const $ = (id) => document.getElementById(id);
export const num = (v) => Math.round(v).toLocaleString('en-US').replace(/,/g, ' ');
const calm = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;

// a harsh detuned buzzer
export function buzzer(g) {
  const s = g.sound; if (g.headless || !s.ctx) return;
  s._tone(74, 0.5, 0.6, 'sawtooth', null); s._tone(79, 0.5, 0.6, 'sawtooth', null); s._tone(148, 0.45, 0.35, 'square', null); s._tone(157, 0.45, 0.3, 'square', null);
  s._noise(0.12, 0.5, null, 0, 'lowpass', 900, 0.8, 200);
}
export function shake(g, px = 9, ms = 260) {
  if (g.headless || calm()) return;
  const k = [[0, 0], [-1, .45], [.9, -.55], [-.65, -.35], [.55, .45], [0, 0]];
  (g.canvas || g.renderer?.domElement)?.animate?.(k.map(([x, y]) => ({ transform: `translate(${x * px}px,${y * px}px)` })), { duration: ms });
}

export class Score {
  constructor(game, best) {
    this.game = game; this.best = best; // best: your best total at this length, or null
    this.total = 0; this.step = 0; this.combo = 0; this.top = 0; this.shown = 0;
    this.box = $('scorebox'); this.pops = $('pops');
    if (!game.headless) this.box.innerHTML = '<div class="sb-l"><span>Score</span><span class="sb-b"></span></div><div class="sb-n">0</div><div class="sb-c"><b></b><span class="sb-bar"><i></i></span></div>';
  }
  get stage() { let i = 0; while (i < STAGES.length - 1 && this.combo >= STAGES[i + 1]) i++; return i; }
  get mult() { return this.stage + 1; }
  // a new step starts from zero, with no combo
  begin() { this.step = 0; this.combo = 0; }

  // a success. o: k difficulty, w how much it adds to the combo, at a world position for the points (default: just above
  // the crosshair), word shown over them, level of the show: -1 a tick, 0 a ding ... 4 the jackpot
  good(base, o = {}) {
    const was = this.stage;
    this.combo += o.w ?? 1; this.top = Math.max(this.top, Math.floor(this.combo));
    const pts = Math.max(1, Math.round(base * (o.k ?? 1) * this.mult));
    this.total += pts; this.step += pts;
    const level = o.level ?? 0;
    this.pop(`+${num(pts)}`, o.word, level, o.at);
    this.ding(level);
    if (this.stage > was) this.stageUp();
    return pts;
  }
  // an ordinary miss: the combo ends (or shrinks: keep = the share that stays)
  miss(keep = 0) { this.combo = Math.floor(this.combo * keep); }
  // a badly done strafe: no combo, fewer points, red screen, buzzer, shake
  fail(why, cost = 0) {
    this.miss();
    const lost = Math.min(cost, this.step); this.total -= lost; this.step -= lost;
    const g = this.game; if (g.headless) return;
    buzzer(g); shake(g, 13, 340);
    const el = $('punish'); el.querySelector('b').textContent = why; el.querySelector('span').textContent = lost ? `−${num(lost)}` : '';
    el.getAnimations().forEach((a) => a.cancel());
    el.animate([{ opacity: 1 }, { opacity: 0.85, offset: 0.4 }, { opacity: 0 }], { duration: 750, easing: 'ease-out' });
  }

  // ---- sounds
  ding(level) {
    const s = this.game.sound; if (this.game.headless || !s.ctx) return;
    const i = Math.min(5, Math.floor(this.combo / 2)), T = (f, d, v, type, at) => s._tone(f, d, v, type, null, at);
    if (level < 0) { T(note(i, 1319), 0.07, 0.16, 'triangle', 0); return; }
    // a bell: the note and its bright overtone; more of them, faster and higher, as the level goes up
    const bell = (f, at, v = 0.3) => { T(f, 0.35, v, 'triangle', at); T(f * 2.76, 0.16, v * 0.35, 'sine', at); };
    const n = [1, 2, 4, 6, 9][level], gap = [0, 0.09, 0.07, 0.06, 0.05][level];
    for (let j = 0; j < n; j++) bell(note(i + (level === 4 ? j % 5 + Math.floor(j / 3) : j)), j * gap, 0.32 - 0.015 * j);
    if (level >= 3) for (let j = 0; j < (level === 4 ? 12 : 5); j++) T(2100 + 1900 * Math.random(), 0.07, 0.1, 'square', 0.12 + j * 0.045); // coins falling
    if (level === 4) { [523, 659, 784, 1047].forEach((f) => T(f, 0.6, 0.13, 'sawtooth', n * gap)); T(65, 0.4, 0.4, 'sine', 0); }
  }
  stageUp() {
    const g = this.game; if (g.headless) return;
    const s = g.sound; if (s.ctx) [0, 4, 7, 12].forEach((k, i) => s._tone(392 * 2 ** ((k + 2 * this.stage) / 12), 0.16, 0.2, 'square', null, i * 0.05));
    this.pop(`COMBO x${this.mult}`, '', 2, null, 'combo');
    this.box.animate([{ transform: 'scale(1.12)' }, { transform: 'scale(1)' }], { duration: 300, easing: 'ease-out' });
  }

  // ---- what flies up
  screen(v) {
    const g = this.game, q = v.clone().project(g.camera), r = g.canvas.getBoundingClientRect();
    return q.z > 1 ? null : [r.left + (q.x + 1) / 2 * r.width, r.top + (1 - q.y) / 2 * r.height];
  }
  pop(text, word, level, at, cls = '') {
    if (this.game.headless) return;
    const p = at ? this.screen(at) : [innerWidth / 2, innerHeight / 2 - (cls ? 150 : 40)]; if (!p) return;
    const x = Math.max(120, Math.min(innerWidth - 120, p[0])), y = Math.max(130, Math.min(innerHeight - 60, p[1]));
    while (this.pops.children.length > 70) this.pops.firstChild.remove();
    const add = (el, frames, ms, easing = 'ease-out') => { this.pops.appendChild(el); el.animate(frames, { duration: ms, easing, fill: 'forwards' }).onfinish = () => el.remove(); };
    const el = document.createElement('div'), L = Math.max(0, level), dx = level < 1 && !cls ? (Math.random() - 0.5) * 50 : 0, still = calm();
    el.className = `pop l${level < 0 ? 'x' : level} ${cls}`; el.style.left = `${x + dx}px`; el.style.top = `${y}px`;
    if (word) { const w = document.createElement('small'); w.textContent = word; el.append(w); }
    el.append(text);
    const T = (dy, s) => `translate(-50%, calc(-100% + ${dy}px)) scale(${still ? 1 : s})`;
    add(el, [{ opacity: 0, transform: T(8, 0.5) }, { opacity: 1, transform: T(-6, 1.25), offset: 0.12 }, { opacity: 1, transform: T(-10, 1), offset: 0.25 }, { opacity: 1, transform: T(-26, 1), offset: 0.7 }, { opacity: 0, transform: T(-60, 0.95) }], 650 + 230 * L);
    if (cls || level < 1 || still) return;
    // sparks, then coins for the big ones, and a golden glow around the screen for the jackpot
    for (let i = 0, n = [0, 6, 10, 16, 30][level]; i < n; i++) {
      const c = document.createElement('i'), a = Math.random() * 6.283, d = (45 + Math.random() * 60) * (0.7 + level * 0.35);
      c.className = level >= 3 && i % 2 ? 'coin' : 'spark'; c.style.left = `${x}px`; c.style.top = `${y - 20}px`;
      const X = Math.cos(a) * d, Y = Math.sin(a) * d - 30, down = c.className === 'coin' ? 170 : 25;
      add(c, [{ transform: 'translate(0,0) scale(1)', opacity: 1 }, { transform: `translate(${X}px,${Y}px) scale(1) rotateY(360deg)`, opacity: 1, offset: 0.4 }, { transform: `translate(${X * 1.4}px,${Y + down}px) scale(.6) rotateY(900deg)`, opacity: 0 }], 550 + 130 * level);
    }
    if (level >= 3) { const f = document.createElement('i'); f.className = 'gold'; add(f, [{ opacity: level === 4 ? 1 : 0.5 }, { opacity: 0 }], 600); }
  }

  // the box on the right
  draw() {
    if (this.game.headless) return;
    const d = this.total - this.shown; this.shown = Math.abs(d) < 1 ? this.total : this.shown + d * 0.18;
    const q = (c) => this.box.querySelector(c), i = this.stage, a = STAGES[i], b = STAGES[i + 1], n = Math.floor(this.combo);
    this.box.className = `on s${i}`;
    q('.sb-n').textContent = num(this.shown);
    q('.sb-b').textContent = this.best == null ? '' : this.total > this.best ? 'new best!' : `best ${num(this.best)}`;
    q('.sb-c b').textContent = n ? `x${this.mult} · combo ${n}` : 'no combo';
    q('.sb-bar i').style.width = `${b ? 100 * (this.combo - a) / (b - a) : 100}%`;
  }
  dispose() { this.box.className = ''; this.box.innerHTML = ''; this.pops.replaceChildren(); if (!this.game.headless) $('punish').getAnimations().forEach((a) => a.cancel()); }
}
