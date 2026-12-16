import * as THREE from '../three.js';
import { Body, anglesTo, angleDiff, randn } from '../physics.js';
import { WeaponState } from '../weapon.js';
import { WEAPONS, MOVE, AIM_PUNCH } from '../config.js';
import { HitboxRig } from '../hitboxes.js';
import { Perception } from './perception.js';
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
    this.aimPart = 'chest'; this.intent = 'chest';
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
    this.burstLeft = 0; this.burstPauseUntil = 0;
    this.moveStart = this.game.now + (opts.delay ?? 0);
    this.waitUntil = 0;
    this.strafeDir = Math.random() < 0.5 ? -1 : 1;
    this.nextStrafeSwitch = this.game.now + 0.3 + Math.random() * 0.6;
    this.strafeBounds = opts.strafeBounds;
    this.perception.reset();
    this.aim.reset();
    this.spray.build(this.weapon.def.pattern, this.p);
    this.aimPart = 'chest'; this.intent = 'chest';
    // crosshair placement: keep aiming at where the enemy is expected (a point, so the aim follows it while walking),
    // off by a fixed pre-aim error for the round
    this.preaimPoint = (opts.lookAt || this.foe().eyePos()).clone();
    const e = this.p.preaimErrorDeg ?? 3;
    this.preaimOff = { y: randn() * e, p: randn() * e * 0.4 };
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
    const hostile = !this.passive && this.role !== 'strafe' && tgt.alive && !g.frozen; // passive: aim-test targets
    const sees = hostile && per.canSee(tgt);
    if (hostile) per.record(now, tgt, sees);
    // movement prediction for the overlay (Aim calibration draws it); the aim itself uses it through perceived()
    this.prediction = this.predictOn && hostile ? per.predict(now, P) : null;
    if (sees) {
      if (this.seenAt === null) {
        this.seenAt = now;
        this.reactAt = now + Math.max(80, P.reactionMs + randn() * P.reactionJitterMs) / 1000;
        this.intent = rollIntent(P);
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

    // ---- movement: fights use the fight movement; otherwise the role, or the behaviour on site rounds
    const fighting = this.seenAt !== null && now >= this.reactAt;
    let m;
    if (this.role === 'nav' && this.behavior && !fighting && !g.frozen) {
      const b = this.behavior.tick(this, now, dt);
      m = b.move;
      if (b.aim && !sees) this.preaimPoint.copy(b.aim);
    } else m = moveIntent(this, now, sees);
    if (this.role === 'nav') this.body.duckTick(!!m.crouch, dt);
    // the walk key (linear moving-inaccuracy curve) for every bot, like the player: explicit when the move says so,
    // otherwise any move at or below the CS2 walk speed (0.52 × weapon max speed)
    this.body.walking = m.walk !== undefined ? !!m.walk : (m.speed > 0 && m.speed <= this.weapon.def.maxSpeed * MOVE.walkScale + 0.01);
    this.body.simulate(m.wx, m.wz, m.speed, !!m.jump, dt);
    if (this.body.justLanded) this.weapon.onLand();
    this.rig.anim.step(dt, this.body.vel, this.yaw, this.body.duck, this.body.onGround, this.pitch);

    // ---- aim: spring toward the target (or the pre-aim spot), pulling against recoil as the bot remembers it
    const reacted = sees && now >= this.reactAt;
    this.trigger = false;
    const eye = this.eyePos();
    const recoil = this.spray.estimate(this.weapon.recoilIdx, P, dt);
    let ty, tp, tol = 0;
    let pt = null;
    if (reacted) { this.aimPart = chooseAimPart(this.aimPart, this.intent, per.complexity, P); pt = per.perceived(this.aimPart, now, P); }
    // where the bot WANTS to aim: the enemy's head / chest as it perceives it (delayed), or its pre-aim spot. The motor
    // (aim.js) gets the crosshair there, with its own error; bullet = view + recoil, so it pulls against the recoil
    // it expects (yaw: recoil is "to the right", view yaw grows to the left)
    if (pt) {
      const a = anglesTo(eye, pt);
      ty = a.yaw; tp = a.pitch;
      const dist = pt.distanceTo(eye);
      tol = Math.atan((this.aimPart === 'head' ? 4.3 : 9) * 1.6 / dist) * 180 / Math.PI + 0.25;
    } else {
      const a = anglesTo(eye, this.preaimPoint);
      ty = a.yaw + this.preaimOff.y;
      tp = a.pitch + this.preaimOff.p;
    }
    this.aim.step(this, ty, tp, dt, P, !!pt, recoil.y, -recoil.p);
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
      const steady = !P.counterStrafe || this.weapon.isAccurate(this.body) || this.weapon.recoilIdx > 0.5;
      if ((this.trigger = steady && now >= this.burstPauseUntil) && onTarget && this.weapon.canFire(now)) {
        if (this.burstLeft <= 0) this.burstLeft = P.burstMin + Math.floor(Math.random() * (P.burstMax - P.burstMin + 1));
        if (this.weapon.recoilIdx < 0.5) this.spray.newSpray(P);
        g.botFire(this, now);
        if (--this.burstLeft <= 0) this.burstPauseUntil = now + 0.22 + Math.random() * 0.2;
        if (this.weapon.ammo <= 0) this.weapon.startReload(now);
      }
    }
  }

  // capsules at the current simulation state, for hit tests
  hitRig() { return this.rig.update(this.body.pos, this.yaw); }

  damage(dmg) {
    this.health -= dmg;
    this.lastHurtAt = this.game.now;
    this.armor = Math.max(0, this.armor - Math.floor(dmg * 0.4));
    this.view.flash = 0.12;
    if (this.health <= 0) { this.alive = false; this.mesh.visible = false; }
  }
}
