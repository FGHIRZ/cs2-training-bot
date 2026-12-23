// The small tune under Headshots on the beat (fulldrill.js, step D). Eight notes per beat, locked to the ring's tempo:
// the big hit (kick, clap, chord) is the moment to shoot, and two rising notes lead into it. A good streak adds layers.
const CHORDS = [[110, 220, 261.6, 329.6], [87.3, 174.6, 220, 261.6], [130.8, 261.6, 329.6, 392], [98, 196, 246.9, 293.7]]; // Am F C G
const AHEAD = 0.07; // seconds: notes are handed to the audio clock this early, so frames don't make them wobble

export class Music {
  // bpm(t): the tempo at game time t; first: game time of the first beat
  constructor(game, bpm, first) { this.game = game; this.bpm = bpm; this.beat = first - 60 / bpm(first); this.len = 60 / bpm(first); this.n = -1; this.i = 0; }
  tick(now, streak) {
    for (;;) {
      const t = this.beat + this.i * this.len / 8;
      if (t - now > AHEAD) return;
      if (t - now > -0.04) this.play(this.i, Math.max(0, t - now), streak);
      if (++this.i === 8) { this.i = 0; this.n++; this.beat += this.len; this.len = 60 / this.bpm(this.beat); }
    }
  }
  play(i, at, streak) {
    const s = this.game.sound; if (this.game.headless || !s.ctx) return;
    const T = (f, d, v, type, to) => s._tone(f, d, v, type, null, at, to), hat = (v, d = 0.03) => s._noise(d, v, null, at, 'highpass', 7000, 0.7);
    const c = CHORDS[((Math.floor(this.n / 2) % 4) + 4) % 4];
    if (i === 0) { T(150, 0.22, 0.5, 'sine', 42); s._noise(0.11, 0.3, null, at, 'bandpass', 1700, 0.9); for (const f of c.slice(1)) T(f * 2, 0.3, 0.07, 'triangle'); }
    if (i === 4) T(120, 0.14, 0.2, 'sine', 45);
    if (i % 2 === 0) hat(i === 4 ? 0.08 : 0.05);
    if (i === 0 || i === 3 || i === 5) T(c[0], 0.2, 0.17, 'triangle');
    if (i >= 6) T(c[1] * 2 * (i === 6 ? 1.5 : 2), 0.09, 0.09, 'triangle'); // the pickup: next one is the beat
    if (streak >= 3 && i % 2) T(c[1 + ((i >> 1) + this.n + 8) % 3] * 2, 0.1, 0.045, 'square');
    if (streak >= 6) { hat(0.035, 0.02); if (i === 2 || i === 4) T(c[3] * (i === 2 ? 4 : 3), 0.14, 0.05, 'triangle'); }
  }
}
