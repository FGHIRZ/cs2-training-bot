import { UNITS_PER_M } from './config.js';

// Sound kit: CS2 sound samples extracted from the local install by tools/extract_sounds.py (src/assets/sounds/:
// weapon shots + distant variants, hit feedback, concrete footsteps, dry fire, knife swing / hit / wall / deploy),
// played through WebAudio with positional panners. UI tones (hit-kill / round start / hurt) stay tiny synthesized
// beeps; if the samples are missing, shots / hits / steps / knife sounds fall back to synthesized noise.
const BASE = new URL('./assets/sounds/', import.meta.url).href;
let manifestPromise = null;
function loadManifest() {
  if (!manifestPromise) {
    manifestPromise = fetch(BASE + 'index.json')
      .then(r => { if (!r.ok) throw new Error('sounds index: ' + r.status); return r.json(); })
      .catch(e => { console.warn('Sound samples unavailable, using synthesized sounds:', e); return null; });
  }
  return manifestPromise;
}
const WEAPON_KEY = { rifle: 'ak47', rifle2: 'm4a4', pistol: 'pistol' };
const FAR_DISTANCE = 1800; // world units (~45 m): positional shots beyond this use the distant variant

export class Sound {
  constructor() { this.ctx = null; this.volume = 0.5; this.buf = {}; this.manifest = null; this.listenerPos = null; }

  init() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    this.ctx = new AC();
    this.master = this.ctx.createGain();
    this.master.gain.value = this.volume;
    this.master.connect(this.ctx.destination);
    const len = this.ctx.sampleRate * 0.5;
    this.noise = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    loadManifest().then(async m => {
      if (!m || !this.ctx) return;
      this.manifest = m;
      const files = new Set();
      const collect = v => { if (Array.isArray(v)) v.forEach(f => files.add(f)); else if (v && typeof v === 'object') Object.values(v).forEach(collect); };
      collect(m);
      await Promise.all([...files].map(async f => {
        try {
          const ab = await (await fetch(BASE + f)).arrayBuffer();
          this.buf[f] = await new Promise((res, rej) => this.ctx.decodeAudioData(ab, res, rej));
        } catch (e) { console.warn('sound load failed:', f, e); }
      }));
    });
  }

  setVolume(v) { this.volume = v; if (this.master) this.master.gain.value = v; }

  setListener(pos, fwd) {
    if (!this.ctx) return;
    this.listenerPos = { x: pos.x, y: pos.y, z: pos.z };
    const L = this.ctx.listener, s = 1 / UNITS_PER_M;
    if (L.positionX) {
      L.positionX.value = pos.x * s; L.positionY.value = pos.y * s; L.positionZ.value = pos.z * s;
      L.forwardX.value = fwd.x; L.forwardY.value = fwd.y; L.forwardZ.value = fwd.z;
      L.upX.value = 0; L.upY.value = 1; L.upZ.value = 0;
    } else {
      L.setPosition(pos.x * s, pos.y * s, pos.z * s);
      L.setOrientation(fwd.x, fwd.y, fwd.z, 0, 1, 0);
    }
  }

  _out(pos) {
    if (!pos) return this.master;
    const p = this.ctx.createPanner();
    p.panningModel = 'HRTF';
    p.distanceModel = 'inverse';
    p.refDistance = 4; p.rolloff = 1; p.rolloffFactor = 1;
    const s = 1 / UNITS_PER_M;
    if (p.positionX) { p.positionX.value = pos.x * s; p.positionY.value = pos.y * s; p.positionZ.value = pos.z * s; }
    else p.setPosition(pos.x * s, pos.y * s, pos.z * s);
    p.connect(this.master);
    return p;
  }

  // pick a random loaded sample for manifest[group][key] (key optional)
  _pick(group, key) {
    const m = this.manifest;
    if (!m) return null;
    const list = (key === undefined ? m[group] : (m[group] && m[group][key])) || [];
    const loaded = list.filter(f => this.buf[f]);
    return loaded.length ? this.buf[loaded[(Math.random() * loaded.length) | 0]] : null;
  }

  _play(buf, pos = null, gain = 1, rate = 1) {
    const c = this.ctx, src = c.createBufferSource();
    src.buffer = buf; src.playbackRate.value = rate;
    const g = c.createGain(); g.gain.value = gain;
    src.connect(g).connect(this._out(pos));
    src.start(c.currentTime);
  }

  // gunshot: weaponId is the weapon slot id from config.js (rifle = AK-47, rifle2 = M4A4, pistol = Desert Eagle);
  // pos = world position for other players' / bots' shots, null for the listener's own gun
  shot(pos, weaponId = 'rifle') {
    if (!this.ctx) return;
    const key = WEAPON_KEY[weaponId] || 'ak47';
    let group = 'shots', gain = pos ? 0.85 : 0.75;
    if (pos && this.listenerPos) {
      const d = Math.hypot(pos.x - this.listenerPos.x, pos.y - this.listenerPos.y, pos.z - this.listenerPos.z);
      if (d > FAR_DISTANCE) { group = 'distant'; gain = 2.2; }
    }
    const buf = this._pick(group, key) || this._pick('shots', key);
    if (buf) { this._play(buf, pos, gain, 0.98 + Math.random() * 0.04); return; }
    this._synthShot(pos, weaponId === 'pistol');
  }

  // hit feedback marker (2D): head / body, with or without armour / helmet
  hit(head, armored = true, helmet = true) {
    if (!this.ctx) return;
    const key = head ? (helmet ? 'headHelmet' : 'head') : (armored ? 'bodyArmor' : 'body');
    const buf = this._pick('hit', key) || this._pick('hit', head ? 'head' : 'body');
    if (buf) {
      const gain = head ? (helmet ? 0.55 : 0.5) : (armored ? 0.65 : 0.6);
      this._play(buf, null, gain, head ? (helmet ? 1.1 : 1.0) : 1.3);
      return;
    }
    head ? (this._beep(2400, 0.12, 0.25, 'triangle'), this._beep(3600, 0.08, 0.12, 'sine')) : this._beep(900, 0.05, 0.12, 'triangle');
  }

  _beep(freq, dur, vol, type = 'square', pos = null) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime;
    const o = c.createOscillator(); o.type = type; o.frequency.value = freq;
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g).connect(this._out(pos)); o.start(t); o.stop(t + dur + 0.02);
  }

  hurt() { this._beep(160, 0.15, 0.4, 'sawtooth'); }
  dry(isPistol = false) {
    if (!this.ctx) return;
    const buf = this._pick('dry', isPistol ? 'pistol' : 'rifle');
    if (buf) { this._play(buf, null, 0.5); return; }
    this._beep(1800, 0.03, 0.1, 'square');
  }
  // knife sounds (Weapon_Knife.Slash / .Stab / .Hit / .HitWall / .Deploy in CS2's game_sounds_weapons):
  // kind = 'slash' (miss swing) | 'stab' (stab hits a player) | 'hit' (slash hits a player) | 'hitWall' | 'deploy'.
  // pos = world position for other players' swings, null for your own.
  knife(kind, pos = null) {
    if (!this.ctx) return;
    const buf = this._pick('knife', kind);
    if (buf) {
      const gain = { slash: 0.55, stab: 0.85, hit: 0.75, hitWall: 0.6, deploy: 0.5 }[kind] ?? 0.6;
      const rate = (kind === 'slash' || kind === 'hit') ? 0.95 + Math.random() * 0.1 : 1;
      this._play(buf, pos, gain, rate);
      return;
    }
    const c = this.ctx, t = c.currentTime, src = c.createBufferSource(); src.buffer = this.noise;
    const f = c.createBiquadFilter();
    const swish = kind === 'slash' || kind === 'deploy';
    f.type = swish ? 'bandpass' : 'lowpass';
    f.frequency.setValueAtTime(swish ? 1800 : 700, t);
    if (swish) f.frequency.exponentialRampToValueAtTime(600, t + 0.12);
    const g = c.createGain(); g.gain.setValueAtTime(0.5, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    src.connect(f).connect(g).connect(this._out(pos)); src.start(t); src.stop(t + 0.16);
  }
  // named weapon SoundEvents from CS2's viewmodel clips (draw / reload): 'Weapon_AK47.Clipout', 'Weapon_M4A1.Clipin',
  // 'Weapon_DEagle.Draw', ... Played at the clip's event times (main.js schedules them).
  event(name, pos = null) {
    if (!this.ctx) return;
    const buf = this._pick('weaponEvents', name);
    if (!buf) return;
    const kind = name.slice(name.lastIndexOf('.') + 1);
    const gain = ({ Clipout: 0.8, Clipin: 0.6, AddAmmo: 0.85, BoltPull: 0.8, BoltPull_Q: 0.65, ClipHit: 0.65,
      Slideback: 0.7, Slideforward: 0.7, Draw: 0.5, BoltForward_Q: 0.6, BoltBack_Q: 0.6, WeaponMove1: 0.4 }[kind]) ?? 0.65;
    this._play(buf, pos, gain, 0.97 + Math.random() * 0.06);
  }
  // ---- the bomb (Bomb site mode). Original synthesized sounds, positional and carrying far (refDistance 12 m):
  // everyone on the small site maps hears them, louder the closer they are.
  _far(pos) {
    const out = this._out(pos);
    if (pos && out.refDistance !== undefined) { out.refDistance = 12; out.rolloffFactor = 0.8; }
    return out;
  }
  _tone(freq, dur, vol, type, pos, at = 0, slideTo = null) {
    const c = this.ctx, t = c.currentTime + at;
    const o = c.createOscillator(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(this._far(pos)); o.start(t); o.stop(t + dur + 0.02);
  }
  _noise(dur, vol, pos, at = 0, type = 'bandpass', freq = 1200, q = 1, freqTo = null) {
    const c = this.ctx, t = c.currentTime + at, src = c.createBufferSource(); src.buffer = this.noise; src.loop = true;
    const f = c.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); f.Q.value = q;
    if (freqTo) f.frequency.exponentialRampToValueAtTime(freqTo, t + dur);
    const g = c.createGain(); g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this._far(pos)); src.start(t); src.stop(t + dur + 0.02);
  }
  // someone starts planting: a bag rustle, then a code typed on the keypad (played once per attempt, so a
  // let-go is a fake)
  plantStart(pos) {
    if (!this.ctx) return;
    this._noise(0.35, 0.5, pos, 0, 'bandpass', 900, 0.8, 400);
    const keys = [1320, 1180, 1480, 1240, 1400, 1100, 1560];
    keys.forEach((k, i) => this._tone(k, 0.07, 0.35, 'square', pos, 0.35 + i * 0.27));
  }
  // planted: an armed chirp (two rising tones and a long one)
  planted(pos) {
    if (!this.ctx) return;
    this._tone(700, 0.12, 0.45, 'square', pos, 0, 1100);
    this._tone(900, 0.12, 0.45, 'square', pos, 0.15, 1500);
    this._tone(1700, 0.5, 0.35, 'sine', pos, 0.32);
  }
  // someone starts defusing: a case snapping open and a tool on the wires
  defuseStart(pos) {
    if (!this.ctx) return;
    this._noise(0.06, 0.8, pos, 0, 'highpass', 2500, 1);
    this._noise(0.05, 0.6, pos, 0.12, 'highpass', 3000, 1);
    this._noise(0.6, 0.25, pos, 0.25, 'bandpass', 4200, 4, 2600);
  }
  defused(pos) {
    if (!this.ctx) return;
    this._tone(1500, 0.18, 0.4, 'square', pos, 0, 600);
    this._tone(500, 0.3, 0.35, 'sine', pos, 0.2);
  }
  // the bomb's timer beep (main.js makes it come faster as the timer runs out)
  bombBeep(pos, urgent = false) {
    if (!this.ctx) return;
    this._tone(urgent ? 2600 : 2200, urgent ? 0.06 : 0.1, 0.5, 'sine', pos);
  }
  explode(pos) {
    if (!this.ctx) return;
    this._noise(2.2, 1.2, pos, 0, 'lowpass', 1800, 0.7, 120);
    this._tone(90, 1.4, 0.9, 'sine', pos, 0, 30);
  }

  kill() { this._beep(660, 0.08, 0.15, 'triangle'); setTimeout(() => this._beep(990, 0.12, 0.15, 'triangle'), 70); }
  roundStart() { this._beep(520, 0.15, 0.12, 'sine'); }

  step(pos) {
    if (!this.ctx) return;
    const buf = this._pick('step');
    if (buf) { this._play(buf, pos, 0.6, 0.95 + Math.random() * 0.1); return; }
    const c = this.ctx, t = c.currentTime;
    const src = c.createBufferSource(); src.buffer = this.noise;
    const f = c.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = 300; f.Q.value = 1.2;
    const g = c.createGain(); g.gain.setValueAtTime(0.9, t); g.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    src.connect(f).connect(g).connect(this._out(pos)); src.start(t); src.stop(t + 0.1);
  }

  // fallback gunshot when the extracted samples are missing
  _synthShot(pos, heavy) {
    const c = this.ctx, t = c.currentTime, out = this._out(pos);
    const src = c.createBufferSource(); src.buffer = this.noise;
    const f = c.createBiquadFilter(); f.type = 'lowpass';
    f.frequency.setValueAtTime(pos ? 2600 : 4200, t);
    f.frequency.exponentialRampToValueAtTime(600, t + 0.18);
    const g = c.createGain();
    g.gain.setValueAtTime(heavy ? 0.9 : 0.7, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + (heavy ? 0.32 : 0.22));
    src.connect(f).connect(g).connect(out);
    src.start(t); src.stop(t + 0.4);
    const o = c.createOscillator(); o.type = 'sine';
    o.frequency.setValueAtTime(140, t); o.frequency.exponentialRampToValueAtTime(45, t + 0.12);
    const og = c.createGain(); og.gain.setValueAtTime(0.8, t); og.gain.exponentialRampToValueAtTime(0.001, t + 0.14);
    o.connect(og).connect(out); o.start(t); o.stop(t + 0.15);
  }
}
