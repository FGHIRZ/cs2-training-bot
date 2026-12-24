import * as THREE from '../three.js';
import { Body, anglesTo, angleDiff, randn } from '../physics.js';
import { WeaponState, tapReset, applyDamageToTarget } from '../weapon.js';
import { WEAPONS, MOVE, AIM_PUNCH, FIRE_RANGE, UNITS_PER_M } from '../config.js';
import { HitboxRig } from '../hitboxes.js';
import { Perception, PART_RADIUS } from './perception.js';
import { rollIntent, chooseAimPart } from './targeting.js';
import { AimSpring } from './aim.js';
import { SprayModel } from './spray.js';
import { moveIntent } from './movement.js';
import { BotView } from './view.js';

// A tunable opponent. One tick:
//   perception  can I see the target? remember where its head/chest were, how unpredictable it moves
//   reaction    on first sight, wait reactionMs (± jitter) before doing anything about it
//   movement    walk the path / hold / jiggle, counter-strafe when shooting (movement.js)
//   targeting   head or body, from the target's movement complexity (targeting.js)
//   aim         a spring pulls the crosshair toward the (delayed, noisy) target, minus the bot's own idea of the
//               recoil (aim.js, spray.js)
//   fire        when the crosshair is where the bot *thinks* it should be, and it's slow enough to be accurate
//
// role: 'peek' | 'hold' | 'jiggle' | 'strafe' (dummy) | 'nav' (site rounds: a behaviour from behaviors/ decides
// where to go and where to pre-aim; `know` is the bot's threat map, bot/knowledge.js)
// target: whoever it fights (the player by default, another bot in spectate mode); needs alive, body, eyePos,
// headPos, chestPos.
// Teams (site rounds with several bots a side): `enemies` and `allies` lists. The target is then picked every few
// ticks (pickTarget): the nearest enemy it can see; with none in sight it keeps the last one. Seeing an enemy also
// calls it out to the allies (their threat maps get a blurred contact).
// params: see BOT_PRESETS in config.js.
export class Bot {
  constructor(game, params, color = 0xd9822b, weaponId = 'rifle') {
    this.game = game;
    this.p = params;
    this.target = null;
    this.enemies = null; this.allies = null; this.team = null;
    this.body = new Body(game.world);
    this.weapon = new WeaponState(WEAPONS[weaponId]);
    this.yaw = 0; this.pitch = 0;
    this.aimPunch = 0; // decaying incoming aim punch (degrees, upward) added to bullets / camera, as for the player
    this.alive = true;
    this.health = 100; this.armor = 100; this.helmet = true;
    this.rig = new HitboxRig(); // animated CS2 hitbox capsules, used for hit detection and drawn as the body
    this.color = color;
    this.navPath = null; // [{x,y,z}] waypoints when following the nav grid (drawn by the N overlay)
    this.view = new BotView(game, color);
    this.perception = new Perception(this);
    this.aim = new AimSpring();
    this.spray = new SprayModel();
    this.aimPart = 'chest'; this.intent = 'chest'; this.aimAt = 'chest'; // aimAt: the part it actually aims at (visible)
  }

  // ---- what main.js uses from the view
  get mesh() { return this.view.mesh; }
  render(alpha) { this.view.render(this, alpha); }
  addSpecOverlays(color) { this.view.addSpecOverlays(color); }
  updateSpecOverlays(xray, los) { this.view.updateSpecOverlays(this, xray, los); }
  dispose() {
    this.view.dispose();
    if (this.navLine) { this.game.scene.remove(this.navLine); this.navLine.geometry.dispose(); this.navLine = null; }
  }

  spawn(x, z, role, opts = {}) {
    this.body.place(x, z);
    this.role = role;
    this.path = opts.path || [[x, z]];
    this.pathIdx = 0;
    this.pathDir = 1;
    this.alive = true; this.mesh.visible = true;
    this.health = 100; this.armor = 100; this.aimPunch = 0;
    this.behavior = opts.behavior || null; this.know = opts.know || null;
    this.navPath = null; this.lastHurtAt = -10; this.lastShotAt = undefined; this.nextContact = 0; this.nextCallout = 0;
    this.nextScan = 0; this.plantProg = 0;
    this.weapon.reset();
    this.weapon.infinite = true;
    this.seenAt = null; this.lastSeen = -10; this.reactAt = Infinity;
    this.engaged = false;
    this.combat = null;
    this.burstLeft = 0; this.burstPauseUntil = 0; this.burstCount = 0;
    this.threat = 0; this.stylesUsed = new Set();
    this.moveStart = this.game.now + (opts.delay ?? 0);
    this.waitUntil = 0;
    this.strafeDir = Math.random() < 0.5 ? -1 : 1;
    this.nextStrafeSwitch = this.game.now + 0.3 + Math.random() * 0.6;
    this.strafeBounds = opts.strafeBounds;
    this.perception.reset();
    this.aim.reset();
    this.spray.build(this.weapon.def.pattern, this.p);
    this.aimPart = 'chest'; this.intent = 'chest'; this.aimAt = 'chest'; // aimAt: the part it actually aims at (visible)
    // crosshair placement: keep aiming at where the enemy is expected (a point, so the aim follows it while walking),
    // off by a fixed pre-aim error for the round
    // watch: the spots where an enemy could show up (map knowledge, not where it is): it holds one and now and then
    // sweeps its crosshair to another (attention below)
    this.watch = opts.watch || null;
    this.lane = opts.lane || null; this.peekWalk = false; this.noSlow = false; this.pausedAt = null; this.plans = []; this.cornerDone = false; this.cornered = false; // corridor duel (main.js startLaneRound)
    this.preaimPoint = (opts.lookAt || this.watch?.[0] || this.foe().eyePos()).clone();
    const e = this.p.preaimErrorDeg ?? 3;
    this.preaimOff = { y: randn() * e, p: randn() * e * 0.4 };
    this.basePreaim = this.preaimPoint.clone(); // its angle, to go back to after a noise
    this.alert = null; this.focusUntil = 0; this.nextStepHear = 0; this.attn = 'holds its angle';
    this.nextSweep = this.game.now + (opts.delay ?? 0) + 1.5 + Math.random() * 2;
    const a = anglesTo(this.eyePos(), this.preaimPoint);
    this.yaw = a.yaw + this.preaimOff.y;
    this.pitch = a.pitch + this.preaimOff.p;
  }

  foe() { return this.target || this.game.player; }

  // teams: fight an enemy it can SEE (on its screen, not behind a wall): the one closest to its crosshair, as a
  // player would. Switching target restarts the reaction (a new enemy to react to). With nobody in sight it keeps
  // the last one (or the nearest) only as a memory: it reacts to and shoots only what it sees.
  pickTarget(now) {
    const cur = this.target;
    if (cur?.alive && this.seenAt !== null) return; // in a fight: stay on it
    if (now < this.nextScan && cur?.alive) return;
    this.nextScan = now + 0.05;
    let best = null, bd = Infinity;
    const eye = this.eyePos();
    for (const e of this.enemies) {
      if (!e.alive || !this.perception.canSee(e)) continue;
      const a = anglesTo(eye, e.chestPos()), d = Math.hypot(angleDiff(a.yaw, this.yaw), a.pitch - this.pitch);
      if (d < bd) { bd = d; best = e; }
    }
    if (!best) {
      if (cur?.alive) return;
      for (const e of this.enemies) { if (!e.alive) continue; const d = e.body.pos.distanceToSquared(this.body.pos); if (d < bd) { bd = d; best = e; } }
    }
    if (best && best !== cur) this.setTarget(best);
  }

  // a new enemy to fight: forget the old one's movement and react afresh
  setTarget(t) {
    this.target = t;
    this.perception.reset();
    this.seenAt = null; this.reactAt = Infinity; this.combat = null; this.burstLeft = 0;
  }
  eyePos(out = new THREE.Vector3()) {
    return out.copy(this.body.pos).setY(this.body.pos.y + this.body.eye); // lower when crouched
  }
  // centre of a hitbox capsule (0 = head_0, 5 = spine_2), so bots can aim at each other
  capCentre(i, out = new THREE.Vector3()) { const c = this.hitRig().caps[i]; return out.addVectors(c.a, c.b).multiplyScalar(0.5); }
  headPos(out) { return this.capCentre(0, out); }
  chestPos(out) { return this.capCentre(5, out); }
  canSee(target) { return this.perception.canSee(target); }

  tick(dt, now) {
    if (!this.alive || !this.preaimPoint) return; // not spawned yet (site rounds wait for the map analysis)
    this.aimPunch *= Math.exp(-AIM_PUNCH.decay * dt);
    if (this.aimPunch < 0.001) this.aimPunch = 0;
    if (this.enemies) this.pickTarget(now);
    const g = this.game, tgt = this.foe(), P = this.p, per = this.perception;
    this.weapon.update(dt, now, this.body);

    // ---- perception & reaction
    const hostile = !this.passive && this.role !== 'strafe' && tgt.alive && !g.frozen; // passive: exercise targets
    const sees = hostile && per.canSee(tgt);
    if (hostile) per.record(now, tgt, sees);
    // movement prediction for the overlay (Aim calibration draws it); the aim itself uses it through perceived()
    this.prediction = this.predictOn && hostile ? per.predict(now, P) : null;
    if (sees) {
      if (this.seenAt === null) {
        this.seenAt = now;
        this.reactAt = now + Math.max(80, P.reactionMs + randn() * P.reactionJitterMs) / 1000;
        this.intent = this.lab?.intent || rollIntent(P);
        this.engaged = true;
      }
      this.lastSeen = now;
    } else if (this.seenAt !== null && now - this.lastSeen > 0.35) {
      this.seenAt = null; this.reactAt = Infinity;
      this.combat = null; // fight over: back to the role's movement
      // keep the crosshair where the enemy disappeared
      const last = per.perceived(this.aimPart, now, P);
      if (last) { this.preaimPoint = last; this.preaimOff = { y: 0, p: 0 }; }
    }
    if (hostile) per.updateComplexity(dt, now);
    this.updateThreat(dt, tgt, sees);
    // ---- threat map: what it sees and hears
    if (this.know && hostile) {
      // with several enemies alive, a sighting mustn't wipe out where the others may be
      const others = this.enemies ? this.enemies.filter(e => e.alive && e !== tgt).length : 0;
      if (sees && now >= this.nextContact) { this.know.contact(tgt.body.pos, 32, others ? 0.4 : 0.02); this.nextContact = now + 0.1; }
      if (sees && this.allies && now >= this.nextCallout) {
        this.nextCallout = now + 0.5;
        for (const a of this.allies) if (a !== this && a.alive && a.know && a.seenAt === null) a.know.contact(tgt.body.pos, 96, 0.5);
      }
      this.know.update(this, now);
    }

    if (hostile && !sees) this.attend(now);

    // ---- movement: fights use the fight movement; otherwise the role, or the behaviour on site rounds
    const fighting = this.seenAt !== null && now >= this.reactAt;
    let m;
    if (this.role === 'nav' && this.behavior && !fighting && !g.frozen) {
      const b = this.behavior.tick(this, now, dt);
      m = b.move;
      if (b.aim && !sees && now >= this.focusUntil) this.preaimPoint.copy(b.aim);
    } else m = this.drillMove ? this.drillMove(this, now, sees) : moveIntent(this, now, sees); // drillMove: exercises (drills.js, senscal.js)
    this.body.duckTick(!!m.crouch || !!this.lab?.crouch || !!this.usingBomb, dt); // usingBomb: kneels to plant / defuse (main.js) // lab.crouch: research/ experiments, stays crouched
    // the walk key (linear moving-inaccuracy curve) for every bot, like the player: explicit when the move says so,
    // otherwise any move at or below the CS2 walk speed (0.52 × weapon max speed)
    this.body.walking = m.walk !== undefined ? !!m.walk : (m.speed > 0 && m.speed <= this.weapon.def.maxSpeed * MOVE.walkScale + 0.01);
    // stance speed cap, as for the player (main.js): crouching blends down to MOVE.crouchScale (0.34) of the speed
    // with the duck amount; the walk cap above only applies standing
    let speed = m.speed;
    if (this.body.duck > 0.001 || this.body.duckWant) speed *= 1 + (MOVE.crouchScale - 1) * this.body.duck;
    this.body.simulate(m.wx, m.wz, speed, !!m.jump, dt);
    if (this.body.justLanded) this.weapon.onLand();
    this.rig.anim.step(dt, this.body.vel, this.yaw, this.body.duck, this.body.onGround, this.pitch);

    // ---- aim: spring toward the target (or the pre-aim spot), pulling against recoil as the bot remembers it
    const reacted = sees && now >= this.reactAt;
    this.trigger = false;
    const eye = this.eyePos();
    const recoil = this.spray.estimate(this.weapon.recoilIdx, P, dt);
    let ty, tp, tol = 0, dist = 0;
    let pt = null;
    if (reacted) {
      this.aimPart = this.lab?.forcePart || chooseAimPart(this.aimPart, this.intent, per.complexity, P);
      this.aimAt = this.lab?.anyPart ? this.aimPart : per.visiblePart(this.aimPart, this.aimAt, now, P); // what shows of it
      pt = per.perceived(this.aimAt, now, P);
    }
    // where the bot WANTS to aim: the enemy's head / chest as it perceives it (delayed), or its pre-aim spot. The motor
    // (aim.js) gets the crosshair there, with its own error; bullet = view + recoil, so it pulls against the recoil
    // it expects (yaw: recoil is "to the right", view yaw grows to the left)
    if (pt) {
      const a = anglesTo(eye, pt);
      ty = a.yaw; tp = a.pitch;
      dist = pt.distanceTo(eye);
      tol = Math.atan((PART_RADIUS[this.aimAt] ?? 9) * 1.6 / dist) * 180 / Math.PI + 0.25;
    } else {
      const a = anglesTo(eye, this.preaimPoint);
      ty = a.yaw + this.preaimOff.y;
      tp = a.pitch + this.preaimOff.p;
    }
    this.aim.step(this, ty, tp, dt, P, !!pt, recoil.y, -recoil.p);
    this.weapon.updateTurning({ yaw: this.yaw, pitch: this.pitch });
    // for the aim overlay: where it wants to aim (angles, and the point if it's aiming at an enemy), and where its
    // hand is actually heading (wanted + the motor error it hasn't noticed yet)
    const dbg = this.aimDbg ||= { want: new THREE.Vector3() };
    dbg.wy = ty; dbg.wp = tp; dbg.hy = ty + this.aim.oy; dbg.hp = tp + this.aim.op; dbg.onEnemy = !!pt;
    dbg.want.copy(pt || this.preaimPoint);
    // where it believes the crosshair should be (it doesn't know its motor error)
    ty += this.aim.oy + recoil.y; tp += this.aim.op - recoil.p;

    // ---- fire: when the crosshair sits where the bot believes it should be
    if (pt) {
      // once a burst has started the bot holds the trigger (like a player) unless it's clearly off: wider window
      const spraying = this.burstLeft > 0 && this.weapon.recoilIdx > 0.5;
      const win = spraying ? tol * 3 + 1.5 : tol;
      const onTarget = Math.abs(angleDiff(ty, this.yaw)) < win && Math.abs(tp - this.pitch) < win;
      // run-and-gun styles (fightMove: sweep, crouch-walk around) shoot while moving, inaccurate or not. A burst
      // already under way may finish; a NEW tap or burst waits until it is accurate again (still recovering from the
      // last one's recoil is not a reason to fire on the move)
      const steady = !P.counterStrafe || this.combat?.runGun || this.weapon.isAccurate(this.body) || (this.burstLeft > 0 && this.weapon.recoilIdx > 0.5);
      if ((this.trigger = steady && !this.combat?.noFire && now >= this.burstPauseUntil && now >= (this.holdFireUntil ?? 0)) && onTarget && this.weapon.canFire(now)) {
        // a burst or spray it let go of (off target for a moment) is over: decide again for the range it's at now,
        // so leftover shots from a close-range spray are never fired at a far target
        if (this.burstLeft > 0 && now - this.weapon.lastShot > this.weapon.def.fireInterval * 1.5) this.burstLeft = 0;
        // the target got out to tap range mid-burst: stop the burst, tap instead
        if (!this.lab?.fire && this.burstLeft > 0 && this.fireMode !== 'tap' && dist / UNITS_PER_M >= FIRE_RANGE.tap) { this.burstLeft = 0; this.fireMode = 'tap'; this.burstPauseUntil = now + this.burstPause(); this.trigger = false; return; }
        if (this.burstLeft <= 0) this.startBurst(dist / UNITS_PER_M);
        if (this.weapon.recoilIdx < 0.5) this.spray.newSpray(P);
        g.botFire(this, now);
        if (--this.burstLeft <= 0) this.burstCount++;
        if (this.burstLeft <= 0) this.burstPauseUntil = now + (this.lab?.fire?.pause ?? this.burstPause());
        if (this.weapon.ammo <= 0) this.weapon.startReload(now);
      }
    }
  }

  // ---- Attention. A bot can't aim at an enemy it doesn't see, so what moves its crosshair before it sees one is:
  //   sweep    it holds one of its watch spots (where an enemy could show up) and now and then sweeps to another
  //   shot at  a bullet hits it or passes close: it turns to where it came from (like the damage indicator)
  //   hearing  a gunshot (up to 3000 u) or running footsteps (up to 1100 u; walking is silent): it turns to the noise
  // (on spawn it holds its angle: the spot its role or setup gives it, never the enemy itself)
  // Each is a guess, off in direction and distance (more for a noise than for a bullet, and more for a weaker bot:
  // scaled by preaimErrorDeg), and it takes the bot a reaction time to turn. After a shot or a noise it keeps its
  // crosshair there for a few seconds (no sweeping, and site-round behaviours don't move it).
  notice(kind, pos, now) {
    if (!this.alive || this.passive || this.seenAt !== null || this.game.frozen) return;
    const pri = { step: 1, gun: 2, bomb: 2, shot: 3 }[kind];
    if (this.alert && !this.alert.done && this.alert.pri >= pri) return; // already turning to something as loud
    if (this.alert && now - this.alert.t < 0.8 && this.alert.pri > pri) return;
    const P = this.p, eye = this.eyePos(), sk = (P.preaimErrorDeg ?? 3) / 3;
    const v = pos.clone().sub(eye), h = Math.hypot(v.x, v.z);
    if (h < 1) return;
    const err = { step: 12, gun: 7, bomb: 6, shot: 4 }[kind] * sk, derr = { step: 0.3, gun: 0.25, bomb: 0.2, shot: 0.15 }[kind];
    const yawErr = randn() * err * Math.PI / 180;
    const k = Math.max(0.4, 1 + randn() * derr * sk);
    const c = Math.cos(yawErr), s = Math.sin(yawErr);
    const point = new THREE.Vector3(eye.x + (v.x * c + v.z * s) * k, pos.y + randn() * 6 * sk, eye.z + (-v.x * s + v.z * c) * k);
    const react = Math.max(0.1, (P.reactionMs * (kind === 'shot' ? 1 : 1.3) + randn() * P.reactionJitterMs) / 1000);
    this.alert = { kind, pri, t: now, at: now + react, point, done: false };
  }
  attend(now) {
    const al = this.alert;
    if (al && !al.done && now >= al.at) {
      al.done = true;
      this.preaimPoint = al.point; this.preaimOff = { y: 0, p: 0 };
      this.focusUntil = now + (al.kind === 'step' ? 2 : 3.5);
      this.attn = { step: 'heard footsteps', gun: 'heard a shot', bomb: 'heard the bomb', shot: 'shot at' }[al.kind];
    }
    // done looking at the noise: back to its angle (bots with watch spots sweep back instead, below)
    if (al?.done && !al.over && now >= this.focusUntil) {
      al.over = true;
      if (!this.watch && now - this.lastSeen > 3) { this.preaimPoint = this.basePreaim.clone(); this.attn = 'holds its angle'; }
    }
    // footsteps of an enemy running (any enemy: it hears what it doesn't see)
    if (now >= this.nextStepHear && !this.lab?.deaf) {
      this.nextStepHear = now + 0.4;
      for (const f of this.enemies || [this.foe()]) {
        if (!f?.alive || !f.body.onGround || f.body.speed2d <= 0.55 * f.weapon.def.maxSpeed) continue;
        if (f.body.pos.distanceTo(this.body.pos) < 1100) { this.notice('step', f.eyePos(), now); break; }
      }
    }
    // natural sweep between the watch spots
    if (this.watch?.length > 1 && now >= this.nextSweep && now >= this.focusUntil && (!al || al.done)) {
      const i = this.watch.indexOf(this.watchCur ?? this.watch[0]);
      let j = Math.floor(Math.random() * (this.watch.length - 1)); if (j >= i) j++;
      this.watchCur = this.watch[j];
      this.preaimPoint = this.watchCur.clone();
      const e = this.p.preaimErrorDeg ?? 3;
      this.preaimOff = { y: randn() * e, p: randn() * e * 0.4 };
      this.nextSweep = now + 1.2 + Math.random() * 2.8;
      this.attn = 'sweeps';
    }
  }

  // Threat: how much the enemy is aiming at me, 0..1. 1 = its crosshair is on my body; 0 = more than about 6 body
  // widths away (or it can't see me). The bot reads it with its own tracking delay (smoothed over trackDelayMs),
  // and fightMove dodges on it (bot/movement.js).
  updateThreat(dt, tgt, sees) {
    let raw = 0;
    if (sees && tgt.alive && tgt.yaw !== undefined) {
      const eye = tgt.eyePos(), me = this.chestPos(), a = anglesTo(eye, me);
      const err = Math.hypot(angleDiff(a.yaw, tgt.yaw), a.pitch - tgt.pitch);
      const size = Math.atan(16 / Math.max(1, eye.distanceTo(me))) * 180 / Math.PI; // half my body width
      raw = Math.max(0, Math.min(1, 1 - (err - size) / (5 * size)));
    }
    const tau = Math.max(0.03, (this.p.trackDelayMs ?? 120) / 1000);
    this.threat += (raw - this.threat) * (1 - Math.exp(-dt / tau));
  }

  // How it fires, picked by range when it starts shooting (config.js FIRE_RANGE): far = one tap, mid = a burst of
  // burstMin..burstMax, close = a spray (holds the trigger until it's clearly off target or the magazine is empty).
  // A fight played by the doctrine (combat.doc, docs/GAME_THEORY.md law 5) never waits for the full accuracy reset:
  // bullets 2-3 keep ~60% / 45% of the first one's chance, so far = single shots ~150 ms apart, mid = bursts of 2-3
  // with ~250 ms between them (research/RESULTS.md §2-3).
  startBurst(m) {
    const P = this.p, f = this.lab?.fire; // research/ experiments: forced { len, pause }
    if (f) { const n = Array.isArray(f.len) ? f.len[0] + Math.floor(Math.random() * (f.len[1] - f.len[0] + 1)) : f.len; this.fireMode = n === 1 ? 'tap' : n >= 30 ? 'spray' : 'burst'; this.burstLeft = n; return; } // len: n or [min, max]
    this.fireMode = m >= FIRE_RANGE.tap ? 'tap' : m >= FIRE_RANGE.spray ? 'burst' : 'spray';
    const doc = this.combat?.doc;
    this.burstLeft = this.fireMode === 'tap' ? 1
      : this.fireMode === 'burst' ? (doc ? 2 + (Math.random() < 0.5 ? 1 : 0) : P.burstMin + Math.floor(Math.random() * (P.burstMax - P.burstMin + 1)))
        : this.weapon.def.mag;
  }
  // pause after a tap or a burst
  burstPause() {
    if (this.combat?.doc) return (this.fireMode === 'tap' ? 0.15 : 0.25) * Math.max(0.7, 1 + randn() * (this.p.tapTimingErr ?? 0.1));
    return this.fireMode === 'tap' ? this.tapWait() : 0.22 + Math.random() * 0.2;
  }
  // wait before the next tap: the weapon's reset time (back to first-shot accuracy, weapon.js tapReset), off by
  // tapTimingErr: a good bot times it well, a bad one is early (inaccurate shot) or late (slow) at random. Never
  // under 60% of the reset (or it would just be a burst) nor over twice it.
  tapWait() {
    const r = tapReset(this.weapon.def), e = this.p.tapTimingErr ?? 0.15;
    return Math.max(this.weapon.def.fireInterval * 2, r * Math.min(2, Math.max(0.6, 1 + randn() * e)));
  }

  // capsules at the current simulation state, for hit tests
  hitRig() { return this.rig.update(this.body.pos, this.yaw); }

  // apply a bullet/knife hit with CS2 hitgroup + armor durability/overflow rules; distanceDamage is the
  // post-falloff, post-penetration weapon damage before hitgroup/armor scaling.
  takeHit(def, group, distanceDamage) {
    const res = applyDamageToTarget(this, def, group, distanceDamage);
    this.lastHurtAt = this.game.now;
    this.view.flash = 0.12;
    if (this.health <= 0) { this.alive = false; this.mesh.visible = false; }
    return res;
  }
}
