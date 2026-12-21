import { MOVE } from '../config.js';
import { anglesTo } from '../physics.js';
import { DUEL_MAPS } from '../maps.js';
import { RemotePlayer } from './remote.js';
import * as THREE from '../three.js';

// Online play: 2 to 8 friends in a room, everyone against everyone, last one alive wins the round.
// The server (serve.py) only relays messages. Each browser simulates its own player and sends its state 32 times a
// second. Hits are decided on the shooter's screen (what you see is what you hit) and the victim's browser takes the
// damage off: fair on any connection, but it trusts the players, so it's for friends and not cheat-proof.
// Rounds are run by the host: the player who has been in the room the longest. If they leave, the next one takes over
// (everybody keeps the score, so nothing is lost).
const FREEZE = 2, ROUND_MAX = 120, WIN_ROUNDS = 10, SETTLE = 0.4, NEXT = 3;
const COLORS = [0x4f8fe8, 0xd9822b, 0x4fb86a, 0xc95fc0, 0xd8c53f, 0x3fbfc9, 0xd45555, 0x9a7ae0];
const GROUPS = new Set(['head', 'neck', 'chest', 'stomach', 'arm', 'legs']);
const clock = () => performance.now() / 1000;
const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;

export const cleanRoom = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 12);
export const newRoom = () => Array.from({ length: 5 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[Math.floor(Math.random() * 31)]).join('');
const esc = (s) => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

export class Online {
  constructor(game, room, name) {
    this.game = game; this.room = room; this.name = name;
    this.id = 0; this.status = 'Connecting…';
    this.members = new Map(); // id -> { name, remote } (remote is null for ourselves)
    this.score = {};          // id -> rounds won
    this.map = null; this.n = 0; this.phase = 'wait'; this.alive = new Set(); this.life = 0; this.sendTick = 0;
    const url = `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?room=${encodeURIComponent(room)}&name=${encodeURIComponent(name)}`;
    const ws = this.ws = new WebSocket(url);
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } this.receive(m); };
    ws.onclose = () => {
      if (this.closed) return;
      const why = this.full ? `Room ${room} is full (8 players).` : this.id ? 'Connection lost.' : "Couldn't reach the game server.";
      game.netClosed(this, why);
    };
    this.timer = setInterval(() => this.heartbeat(), 100);
  }

  get connected() { return !!this.id && this.ws.readyState === 1; }
  get hostId() { return Math.min(...this.members.keys()); }
  get isHost() { return this.connected && this.hostId === this.id; }
  nameOf(id) { return this.members.get(id)?.name ?? 'Someone'; }
  send(d) { if (this.ws.readyState === 1) this.ws.send(JSON.stringify(d)); }
  close() {
    this.closed = true; clearInterval(this.timer); this.ws.close();
    for (const m of this.members.values()) m.remote?.dispose();
    this.members.clear();
  }

  // ---------------------------------------------------------------- messages
  receive(m) {
    if (m.full) { this.full = true; return; }
    if (m.hello) {
      this.id = m.hello; this.name = m.name;
      for (const [id, name] of m.peers) this.addMember(id, name);
      this.members.set(this.id, { name: this.name, remote: null });
      if (this.isHost) this.map = this.hostMap();
      this.status = '';
      this.changed();
    } else if (m.join) {
      this.addMember(m.join, m.name);
      this.game.killfeed(`${this.nameOf(m.join)} joined`, false);
      if (this.isHost) this.send({ k: 'sync', map: this.map, score: this.score, n: this.n, phase: this.phase, alive: [...this.alive] });
      this.changed();
    } else if (m.leave) {
      const g = this.members.get(m.leave);
      if (!g) return;
      this.game.killfeed(`${g.name} left`, false);
      g.remote?.dispose(); this.members.delete(m.leave); this.alive.delete(m.leave); delete this.score[m.leave];
      this.changed();
    } else if (m.from && this.members.has(m.from) && m.d && typeof m.d === 'object') this.handle(m.from, m.d);
  }

  addMember(id, name) { this.members.set(id, { name, remote: new RemotePlayer(this.game, id, name, COLORS[id % COLORS.length]) }); }
  changed() { this.game.netChanged(); }

  handle(from, d) {
    const g = this.game, who = this.members.get(from);
    const fromHost = from === this.hostId;
    if (d.k === 's') who.remote?.push(d.a);
    else if (d.k === 'shot') this.onShot(who.remote, d);
    else if (d.k === 'hit') {
      // out of date (other round, already dead): ignored
      if (d.to !== this.id || d.n !== this.n || this.phase !== 'live' || !g.player.alive || !GROUPS.has(d.g)) return;
      const dmg = Math.floor(Number(d.dmg));
      if (!(dmg >= 1 && dmg <= 400)) return;
      const ar = Number.isFinite(Number(d.ar)) ? Math.max(0, Math.min(100, Math.floor(Number(d.ar)))) : null;
      const r = who?.remote;
      g.hurtPlayer(dmg, d.g, r?.weapon?.def, r?.body ? r.body.pos.distanceTo(g.player.body.pos) : 0, ar);
      if (!g.player.alive) {
        const msg = { k: 'dead', n: this.n, by: from, hs: d.g === 'head' };
        this.send(msg); this.onDead(this.id, msg);
        g.setCenter(`${this.nameOf(from)} killed you`, `They have ${Math.max(0, Math.ceil(who.remote?.health ?? 0))} HP left`, '#ff8a7a');
      }
    } else if (d.k === 'dead') { if (d.n === this.n) this.onDead(from, d); }
    else if (fromHost && d.k === 'round') this.onRound(d);
    else if (fromHost && d.k === 'end') { if (d.n === this.n) this.onEnd(d); }
    else if (fromHost && d.k === 'wait') this.onWait();
    else if (fromHost && d.k === 'sync') {
      if (DUEL_MAPS.includes(d.map)) this.map = d.map;
      this.score = this.cleanScore(d.score); this.n = Number(d.n) || 0;
      if (this.phase === 'wait' && d.phase === 'live' && Array.isArray(d.alive)) { // joined in the middle of a round: watch it
        this.phase = 'live'; this.startAt = clock(); this.greeted = this.n;
        this.alive = new Set(d.alive.filter(id => this.members.has(id) && id !== this.id));
        for (const id of this.alive) this.members.get(id).remote.setAlive(true);
        g.player.alive = false;
        g.setCenter('', 'You join next round');
      }
      this.changed();
    }
  }
  // host only: tell everyone, ourselves included
  all(d) { this.send(d); this.handle(this.id, d); }
  cleanScore(s) { const o = {}; for (const id of this.members.keys()) o[id] = Math.max(0, Math.floor(Number(s?.[id]) || 0)); return o; }

  onShot(r, d) {
    if (!r || !Array.isArray(d.p) || !d.p.every(Number.isFinite)) return;
    const g = this.game, from = r.eyePos(), to = new THREE.Vector3(...d.p);
    if (d.melee) { // knife swing: hit a player / the wall / missed (no tracer)
      const kind = d.body ? (d.melee === 2 ? 'stab' : 'hit') : d.wall ? 'hitWall' : 'slash';
      g.sound.knife(kind, kind === 'hitWall' ? to : from);
      return;
    }
    const dir = to.clone().sub(from), len = dir.length();
    if (len < 1 || len > 20000) return;
    g.sound.shot(from, r.weapon.def.id);
    if (g.settings.showTracers) { const a = from.clone().addScaledVector(dir.divideScalar(len), 20); a.y -= 8; g.addTracer(a, to); } else dir.divideScalar(len);
    if (d.wall) { const h = g.world.raycast(from, dir, len + 30); if (h && Math.abs(h.t - len) < 30) g.addDecal(from.clone().addScaledVector(dir, h.t), h, -1); }
  }

  onDead(id, d) {
    const g = this.game;
    if (!this.alive.delete(id)) return;
    this.members.get(id)?.remote?.setAlive(false);
    const mine = d.by === this.id;
    if (mine) g.sound.kill();
    g.killfeed(`${mine ? 'You' : this.nameOf(d.by)} ⟶ ${id === this.id ? 'You' : this.nameOf(id)}${d.hs ? ' ⊕' : ''}`, mine);
    this.diedAt = id === this.id ? clock() : this.diedAt;
  }

  onWait() { // alone in the room: run around until someone joins
    this.phase = 'wait'; this.alive.clear();
    for (const r of this.remotes()) r.setAlive(false);
    if (!this.game.player.alive) { this.game.placeAnywhere(); this.life++; }
    this.game.setCenter('', ''); this.changed();
  }

  onRound(d) {
    if (!DUEL_MAPS.includes(d.map) || !d.at || typeof d.at !== 'object') return;
    const g = this.game, p = g.player;
    this.map = d.map; this.n = Number(d.n) || 0; this.phase = 'live'; this.score = this.cleanScore(d.score);
    this.startAt = clock() + FREEZE; this.settle = null; this.alive = new Set();
    g.netMap(); // loads the map if it changed
    g.clearDecals();
    for (const [id, m] of this.members) {
      const at = d.at[id], ok = Array.isArray(at) && at.length === 3 && at.every(Number.isFinite);
      if (ok) this.alive.add(id);
      m.remote?.setAlive(ok);
      if (id === this.id) { if (ok) this.place(...at); else p.alive = false; }
    }
    g.sound.roundStart();
    if (p.alive) g.setCenter(`Round ${this.n}`, this.alive.size === 2 ? `vs ${this.nameOf([...this.alive].find(i => i !== this.id))}` : `${this.alive.size} players, last one alive wins`);
    else g.setCenter('', 'You join next round');
  }

  onEnd(d) {
    const g = this.game, me = d.w === this.id;
    this.phase = 'end'; this.score = this.cleanScore(d.score); this.nextAt = clock() + (d.match ? 6 : NEXT);
    const name = me ? 'You' : this.members.has(d.w) ? this.nameOf(d.w) : null;
    g.setCenter(name ? `${name} win${me ? '' : 's'} the ${d.match ? 'match' : 'round'}` : 'Draw', d.match ? 'New match starting' : '', me ? '#7dff9a' : '#fff');
  }

  place(x, z, yaw) {
    const g = this.game, p = g.player;
    p.primary = p.current = g.settings.weapon; p.lastWeapon = 'pistol';
    p.spawn(x, z, yaw); this.life++;
    g.mouseDown = g.clickQueued = g.mouseRightDown = g.stabQueued = false;
    g.sfx = []; g.wasReloading = false; g.gunClip = null; g.knifeClip = null;
  }

  // ---------------------------------------------------------------- every 100 ms, also while the tab is hidden
  heartbeat() {
    if (!this.connected) return;
    // a hidden or minimised tab stops drawing, and with it the game loop: keep the connection alive
    if (clock() - (this.lastSent || 0) > 1) this.sendState();
    if (!this.isHost) return;
    const t = clock(), n = this.members.size;
    if (n < 2) { if (this.phase !== 'wait') this.onWait(); return; }
    if (this.phase === 'live') {
      if (this.alive.size > 1 && t < this.startAt + ROUND_MAX) { this.settle = null; return; }
      this.settle ??= t + SETTLE; // a moment for bullets still on their way: both can die
      if (t < this.settle) return;
      const w = this.alive.size === 1 ? [...this.alive][0] : null;
      const score = this.cleanScore(this.score);
      if (w) score[w]++;
      this.all({ k: 'end', n: this.n, w, score, match: !!w && score[w] >= WIN_ROUNDS });
    } else if (this.phase === 'wait' || t >= (this.nextAt ?? 0)) this.startRound();
  }

  hostMap() { const m = this.game.settings.onlineMap; return DUEL_MAPS.includes(m) ? m : DUEL_MAPS[0]; }
  startRound() {
    const over = Object.values(this.score).some(v => v >= WIN_ROUNDS);
    this.map = this.hostMap(); this.game.netMap();
    const ids = [...this.members.keys()], at = {};
    this.spawnPoints(ids.length).forEach((p, i) => { at[ids[i]] = p; });
    this.all({ k: 'round', n: over ? 1 : this.n + 1, map: this.map, at, score: over ? {} : this.score });
  }

  // n random places on the walkable ground: out of each other's sight and well apart
  spawnPoints(n) {
    const { nav, world } = this.game, cand = [], out = [];
    for (let i = 0; i < nav.count; i++)
      if (nav.main[i] && !nav.crouchOnly[i] && Math.abs(nav.y[i] - world.groundHeight(nav.x[i], nav.z[i])) < 10) cand.push(nav.pos(i));
    const eye = (p) => new THREE.Vector3(p.x, p.y + MOVE.standEye, p.z);
    while (out.length < n) {
      let best = null, bs = -Infinity;
      for (let k = 0; k < (out.length ? 60 : 1); k++) {
        const c = cand[Math.floor(Math.random() * cand.length)];
        let s = Math.random() * 500;
        if (out.length) s += Math.min(1200, ...out.map(o => Math.hypot(o.x - c.x, o.z - c.z))) - 1500 * out.filter(o => world.los(eye(o), eye(c))).length;
        if (s > bs) { bs = s; best = c; }
      }
      out.push(best);
    }
    // everyone looks toward the middle of the others
    return out.map((p) => {
      const o = out.filter(q => q !== p), mid = new THREE.Vector3(o.reduce((a, q) => a + q.x, 0) / o.length, p.y + 64, o.reduce((a, q) => a + q.z, 0) / o.length);
      return [r1(p.x), r1(p.z), r1(anglesTo(eye(p), mid).yaw)];
    });
  }

  // ---------------------------------------------------------------- game loop hooks
  tick() {
    const g = this.game;
    g.frozen = this.phase === 'live' && clock() < this.startAt;
    if (this.phase === 'live' && !g.frozen && this.greeted !== this.n) { this.greeted = this.n; if (g.player.alive) g.setCenter('', ''); }
    if (++this.sendTick % 2 === 0) this.sendState(); // 32 a second
  }

  sendState() {
    const p = this.game.player, b = p.body, w = p.weapon;
    this.lastSent = clock();
    if (this.members.size < 2) { this.send({ k: 'idle' }); return; }
    this.send({ k: 's', a: [Math.round(clock() * 1e4) / 1e4, this.life, r2(b.pos.x), r2(b.pos.y), r2(b.pos.z), r1(b.vel.x), r1(b.vel.y), r1(b.vel.z),
      r2(p.yaw), r2(p.pitch), r2(b.duck), b.onGround ? 1 : 0, w.def.id, Math.max(0, Math.ceil(p.health)), p.armor, w.reloading ? 1 : 0] });
  }

  // our bullet (or knife attack, melee = 1 slash / 2 stab): shown to the others, and the damage for whoever it hit
  shot(hit, dmg, melee = 0, armorLost = 0) {
    const msg = { k: 'shot', p: [r1(hit.point.x), r1(hit.point.y), r1(hit.point.z)], wall: hit.world ? 1 : 0 };
    if (melee) { msg.melee = melee; msg.body = hit.bot ? 1 : 0; }
    this.send(msg);
    if (hit.bot && this.phase === 'live') this.send({ k: 'hit', to: hit.bot.id, n: this.n, g: hit.group, dmg, ar: armorLost });
  }

  remotes() { return [...this.members.values()].map(m => m.remote).filter(Boolean); }
  // dead with the round still going: watch someone who's alive
  watching() {
    if (this.game.player.alive || this.phase !== 'live' || (this.diedAt && clock() - this.diedAt < 1.5)) return null;
    return this.remotes().find(r => r.alive && r.snaps.length) || null;
  }

  // ---------------------------------------------------------------- texts
  rows() { return [...this.members].map(([id, m]) => ({ id, name: m.name, me: id === this.id, score: this.score[id] || 0, host: id === this.hostId })).sort((a, b) => b.score - a.score); }
  scoreHtml() {
    if (!this.connected) return 'Online';
    const R = this.rows();
    if (R.length === 2) { const me = R.find(r => r.me), o = R.find(r => !r.me); return `<span class="you">${me.score}</span> : <span class="them">${o.score}</span>`; }
    return R.slice(0, 4).map(r => `<span class="${r.me ? 'you' : 'them'}">${r.score}</span>`).join(' · ');
  }
  timerText() {
    if (!this.connected) return this.status;
    if (this.members.size < 2) return `Room ${this.room} · waiting for friends (Esc for the invite link)`;
    return `Room ${this.room} · first to ${WIN_ROUNDS}`;
  }
  tableHtml() {
    return `<div class="stats"><h3>Room ${esc(this.room)} · first to ${WIN_ROUNDS} rounds</h3><table>${this.rows().map(r =>
      `<tr><td>${esc(r.name)}${r.me ? ' (you)' : ''}${r.host ? ' · host' : ''}</td><td>${r.score}</td></tr>`).join('')}</table></div>`;
  }
}
