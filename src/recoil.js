// CS2's recoil engine. Each weapon's seed (m_nRecoilSeed) generates a fixed 64-shot table of kicks (direction and
// strength); every shot adds its kick to the aim punch velocity, and the punch moves and decays from there. The spray
// pattern isn't stored anywhere: it comes out of this. Matches the per-bullet offsets measured in pro demos
// (SamGu-NRX/cs2-stats) to about 0.05°: research/recoil_check.mjs.
// Sources: GenerateRecoilTable, KickBack, DecayAimPunchAngle, HybridDecay (CS:GO), CUniformRandomStream (vstdlib).

const PUNCH = {
  decayExp: 8,      // weapon_recoil_decay2_exp (1/s)
  decayLin: 18,     // weapon_recoil_decay2_lin (degrees/s)
  velDecay: 4.5,    // weapon_recoil_vel_decay (1/s)
  scale: 2,         // weapon_recoil_scale: bullets are offset by twice the raw punch
  variance: 0.55,   // weapon_recoil_variance: full-auto kicks move this share of the way to the next random one
  suppressShots: 4, suppressFactor: 0.75, // weapon_recoil_suppression_*: the first full-auto shots kick less
};
const STEP = 1 / 128;  // CS2 integrates the punch at 128 Hz
const REWIND = 0.05;   // s of punch history kept, so a shot handled late still kicks at its exact time
const D2R = Math.PI / 180;

// Valve's CUniformRandomStream (Park-Miller with a 32-entry shuffle table)
const IA = 16807, IM = 2147483647, IQ = 127773, IR = 2836, NTAB = 32, NDIV = 1 + Math.floor((IM - 1) / NTAB);
class UniformRandomStream {
  constructor(seed) {
    this.idum = Math.abs(seed) || 1;
    this.iv = new Array(NTAB);
    for (let j = NTAB + 7; j >= 0; j--) { this.next(); if (j < NTAB) this.iv[j] = this.idum; }
    this.iy = this.iv[0];
  }
  next() {
    const k = Math.floor(this.idum / IQ);
    this.idum = IA * (this.idum - k * IQ) - IR * k;
    if (this.idum < 0) this.idum += IM;
  }
  float(lo, hi) {
    this.next();
    const j = Math.floor(this.iy / NDIV);
    this.iy = this.iv[j];
    this.iv[j] = this.idum;
    return lo + Math.min(this.iy / IM, 1 - 1.2e-7) * (hi - lo);
  }
}

// 64 kicks { p: up, y: right } in degrees/s of raw punch velocity. recoil: { seed, angleVar, magnitude, magnitudeVar }
const tables = new WeakMap();
export function recoilTable(def) {
  let table = tables.get(def);
  if (table) return table;
  const r = def.recoil, rng = new UniformRandomStream(r.seed);
  let angle = 0, mag = 0;
  table = Array.from({ length: 64 }, (_, i) => {
    const a = rng.float(-r.angleVar, r.angleVar), m = r.magnitude + rng.float(-r.magnitudeVar, r.magnitudeVar);
    const k = def.automatic && i > 0 ? PUNCH.variance : 1;
    angle += (a - angle) * k; mag += (m - mag) * k;
    // the reduced strength carries over into the next shot's blend, as in the game
    if (def.automatic && i < PUNCH.suppressShots) mag *= PUNCH.suppressFactor + (1 - PUNCH.suppressFactor) * i / PUNCH.suppressShots;
    return { p: Math.cos(angle * D2R) * mag, y: Math.sin(angle * D2R) * mag };
  });
  tables.set(def, table);
  return table;
}

// Aim punch of one shooter. Times are absolute game time (s).
export class AimPunch {
  constructor() { this.reset(); }
  reset() { this.t = 0; this.s = { p: 0, y: 0, vp: 0, vy: 0 }; }

  // bullet offset from the view angles at time t: { p: up, y: right }, degrees
  at(t) {
    while (t - this.t > REWIND + STEP) {
      const s = this.s;
      if (!s.p && !s.y && !s.vp && !s.vy) { this.t = t; break; }
      step(s, STEP); this.t += STEP;
    }
    const s = this._state(t);
    return { p: s.p * PUNCH.scale, y: s.y * PUNCH.scale };
  }
  kick(t, k) {
    const s = this._state(t);
    s.vp += k.p; s.vy += k.y;
    this.s = s; this.t = t;
  }
  _state(t) {
    const s = { ...this.s };
    for (let left = t - this.t; left > 1e-9; left -= STEP) step(s, Math.min(STEP, left));
    return s;
  }
}

function step(s, dt) {
  // HybridDecay: exponential, then linear
  const e = Math.exp(-PUNCH.decayExp * dt), len = Math.hypot(s.p, s.y) * e, lin = PUNCH.decayLin * dt;
  const k = len > lin ? e * (1 - lin / len) : 0;
  const d = Math.exp(-PUNCH.velDecay * dt), move = dt * (1 + d) / 2;
  s.p = s.p * k + s.vp * move; s.y = s.y * k + s.vy * move;
  s.vp *= d; s.vy *= d;
  if (Math.hypot(s.vp, s.vy) < 0.03125) s.vp = s.vy = 0;
}

// The spray pattern of a full magazine held down: cumulative bullet offsets [up, right] in degrees from bullet 1.
export function sprayPattern(def) {
  const table = recoilTable(def), punch = new AimPunch(), out = [];
  for (let i = 0; i < def.mag; i++) {
    const t = i * def.fireInterval, o = punch.at(t);
    out.push([o.p, o.y]);
    punch.kick(t, table[i % table.length]);
  }
  return out;
}
