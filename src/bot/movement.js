import * as THREE from '../three.js';
import { MOVE, FIRE_RANGE, UNITS_PER_M, DT } from '../config.js';
import { anglesTo, angleDiff, randn } from '../physics.js';

// Where the bot wants to go this tick, by role:
//   peek / clear  walk the path (a point [x, z, pause] waits there pause seconds), slowing into the last 40 units
//          (not on a wide peek: bot.noSlow); bot.peekWalk = shift-walk (silent); pause when the enemy
//          was just lost (don't run into a fight you just broke off)
//   jiggle go back and forth between the last two path points
//   hold   stand still (walk back to its spot after a fight or after hiding)
//   strafe (dummy) strafe left/right between bounds with random switches and stops
// Once the bot has reacted to an enemy it switches to fight movement (fightMove below) until it loses track of it.
// Returns { wx, wz, speed }: a unit wish direction and the wish speed for Body.simulate.
export function moveIntent(bot, now, sees) {
  const g = bot.game, b = bot.body, P = bot.p;
  let wx = 0, wz = 0, speed = bot.weapon.def.maxSpeed;
  if (g.frozen) return { wx, wz, speed }; // stand still during freeze time
  if (bot.stand) return { wx, wz, speed }; // aim calibration: the shooter never moves

  if (bot.role !== 'strafe' && bot.seenAt !== null && now >= bot.reactAt) {
    return fightMove(bot, now);
  } else if (bot.role === 'strafe') {
    if (now > bot.nextStrafeSwitch) {
      bot.strafeDir *= -1;
      bot.nextStrafeSwitch = now + 0.25 + Math.random() * 0.7;
      if (Math.random() < 0.25) bot.waitUntil = now + 0.2 + Math.random() * 0.4;
    }
    const [x0, x1] = bot.strafeBounds;
    if (b.pos.x < x0) bot.strafeDir = 1;
    if (b.pos.x > x1) bot.strafeDir = -1;
    if (now > bot.waitUntil) wx = bot.strafeDir;
  } else if (bot.role === 'hold' && bot.path && !(bot.engaged && !sees && now - bot.lastSeen < 1.5)) {
    // its spot in the open (no cover a step away): hold from the nearest corner that still sees its angle instead
    if (!bot.cornerDone) {
      bot.cornerDone = true;
      const o = new THREE.Vector3(bot.path[0][0], b.pos.y, bot.path[0][1]);
      const c = cornerSpot(bot, bot.basePreaim, o);
      if (c && c.distanceTo(o) > 1) { bot.path = [[c.x, c.z]]; bot.cornered = true; }
    }
    // a fight pushed it off its spot (or it hid behind cover): walk back out to hold the angle again
    const [hx, hz] = bot.path[0], dx = hx - b.pos.x, dz = hz - b.pos.z, dist = Math.hypot(dx, dz);
    if (dist > 8) { wx = dx / dist; wz = dz / dist; if (dist < 40) speed *= dist / 40; }
  } else if ((bot.role === 'peek' || bot.role === 'clear' || bot.role === 'jiggle') && now >= bot.moveStart && now >= bot.waitUntil
    && !(bot.engaged && !sees && now - bot.lastSeen < 1.5)) {
    const target = bot.path[bot.pathIdx];
    const dx = target[0] - b.pos.x, dz = target[1] - b.pos.z, dist = Math.hypot(dx, dz);
    if (dist < 10) {
      if (target[2] && bot.pausedAt !== target) { bot.pausedAt = target; bot.waitUntil = now + target[2]; } // a clearing stop
      else if (bot.role === 'jiggle') {
        const last = bot.path.length - 1;
        if (bot.pathIdx === last) { bot.pathDir = -1; bot.waitUntil = now + 0.05 + Math.random() * 0.2; }
        else if (bot.pathIdx === 0) { bot.pathDir = 1; bot.waitUntil = now + 0.4 + Math.random() * 1.2; }
        bot.pathIdx += bot.pathDir;
      } else if (bot.pathIdx < bot.path.length - 1) bot.pathIdx++;
    } else {
      wx = dx / dist; wz = dz / dist;
      if (bot.peekWalk) speed *= MOVE.walkScale; // shift-walk: silent
      if (bot.role !== 'jiggle' && !bot.noSlow && bot.pathIdx === bot.path.length - 1 && dist < 40) speed *= dist / 40;
    }
  }
  return { wx, wz, speed };
}

// Counter-strafe: push against the current velocity until slow enough to be accurate (then let friction finish).
export function counterStrafe(bot) {
  const b = bot.body, sp = b.speed2d, thr = bot.weapon.def.maxSpeed * MOVE.accurateFraction;
  if (sp > thr * 0.6) return { wx: -b.vel.x / sp, wz: -b.vel.z / sp, speed: bot.weapon.def.maxSpeed };
  return { wx: 0, wz: 0, speed: 0 };
}

// random leg length, log-uniform between strafeMinMs and strafeMaxMs: mostly short, now and then a long one
function legTime(P) {
  const a = Math.log(Math.max(20, P.strafeMinMs)), b = Math.log(Math.max(P.strafeMinMs, P.strafeMaxMs) + 1);
  return Math.exp(a + (b - a) * Math.random()) / 1000;
}

// Fight movement. At the start of a fight the bot picks a style for the range it's at (the FIRE_RANGE bands, so
// the movement matches how it shoots: spray close, burst mid, tap long). combatStrafe = chance to pick a moving
// style over the stiller one.
//   close  sweep         run sideways and gun (shoots while running: inaccurate, but it's close)
//          crouchSpray   stop, crouch, empty the magazine
//          crouchCircle  crouch and walk around the enemy while spraying
//   mid    adad          ADAD, a burst at each stop (the moment its speed is near 0)
//          sideCrouch    one step to the side, stop, crouch, burst; enemy still alive: stand up and ADAD back the
//                        other way
//   long   adadSmall     ADAD with short steps, a tap at each stop
//          crouchTap     stay crouched and tap
// Threat (bot.threat, index.js: how close the enemy's crosshair is to me) sets the ADAD rhythm: the more it's aimed
// at, the shorter its steps. When the enemy's aim gets on it while it's stopped to shoot, it dodges, but only once
// it has got at least one bullet off (it always tries to keep its shot): half the time by crouching (and it keeps
// shooting), half by moving off (it drops the rest of the burst).
// Mid-burst a bot with counterStrafe stops so the rest of the burst is accurate; one without keeps moving and shoots
// inaccurately, as weak players do. Steps reverse early before walls, ledges and strafeRange from where the fight
// started (sweeps go twice as far).
const STYLES = {
  close: { moving: ['sweep', 'crouchCircle'], still: ['crouchSpray'] },
  mid: { moving: ['adad', 'sideCrouch'], still: ['sideCrouch'] },
  long: { moving: ['adadSmall'], still: ['crouchTap'] },
};
export const STYLE_NAMES = {
  sweep: 'sweep (run and gun)', crouchSpray: 'crouch and spray', crouchCircle: 'crouch-walk around',
  adad: 'ADAD, burst at each stop', sideCrouch: 'side step, crouch burst', adadSmall: 'small ADAD, taps', crouchTap: 'crouch and tap',
};
const DODGE = 0.6; // threat at which it dodges

export function rangeBand(m) { return m < FIRE_RANGE.spray ? 'close' : m < FIRE_RANGE.tap ? 'mid' : 'long'; }

// The doctrine's fight style (docs/GAME_THEORY.md law 4): the equilibrium of the measured 7×7 payoff matrices.
// From 10 m out: side step, stop, crouch-burst, reverse. Closer: a mix (58% side step, 31% crouch-walk around and
// shoot on the move, 11% crouch on contact). Standing still is never in it.
export function doctrineStyle(m) {
  if (m >= 10) return 'sideCrouch';
  const r = Math.random();
  return r < 0.58 ? 'sideCrouch' : r < 0.89 ? 'crouchCircle' : 'crouchTap';
}

function fightMove(bot, now) {
  const b = bot.body, P = bot.p, foe = bot.foe();
  if (!bot.combat) {
    const m = foe.body.pos.distanceTo(b.pos) / UNITS_PER_M, band = rangeBand(m);
    // plays this fight by the doctrine? (P.doctrine: the chance, per fight; bot.lab.doc forces it in research/)
    const doc = bot.lab?.doc ?? Math.random() < (P.doctrine ?? 0.5);
    // bot.lab (research/ experiments only): force the plan and / or the style
    const S = STYLES[band], d = bot.lab?.plan ? { plan: bot.lab.plan, edge: 0 } : decide(bot, doc);
    // dodging: a moving style whatever its habit
    const list = d.plan === 'dodge' ? S.moving : Math.random() < P.combatStrafe ? S.moving : S.still;
    bot.combat = {
      band, doc, style: bot.lab?.style || (doc ? doctrineStyle(m) : list[Math.floor(Math.random() * list.length)]), anchor: b.pos.clone(), t0: now,
      dir: Math.random() < 0.5 ? -1 : 1, legEnd: now + legTime(P) * (0.5 + 0.5 * Math.random()),
      phase: 'out', crouchUntil: 0, runGun: false, ...d,
    };
    if (d.plan === 'dodge') bot.combat.legEnd = now + 0.12; // change direction right away: throw its aim off
    bot.plans?.push(d.plan);
    if (d.plan !== 'hide') bot.stylesUsed?.add(bot.combat.style);
  }
  const c = bot.combat;
  if (c.plan === 'hide') {
    // run to the cover spot (no shooting: it's lost the duel if it stays); there and still seen: fight it out
    const dx = c.cover.x - b.pos.x, dz = c.cover.z - b.pos.z, dist = Math.hypot(dx, dz);
    if (dist > 12 && now - c.t0 < 1.2) return { wx: dx / dist, wz: dz / dist, speed: bot.weapon.def.maxSpeed };
    c.plan = 'fight'; c.noFire = false; bot.stylesUsed?.add(c.style);
  }
  // sideways relative to the enemy
  const to = foe.body.pos.clone().sub(b.pos); to.y = 0;
  if (to.lengthSq() < 1) return counterStrafe(bot);
  to.normalize();
  const side = new THREE.Vector3(-to.z, 0, to.x);
  const range = P.strafeRange * (c.style === 'sweep' ? 2 : 1);
  const stuck = (dir) => b.pos.clone().sub(c.anchor).dot(side) * dir > range || blocked(bot, side.clone().multiplyScalar(dir));
  const go = (crouch = false) => {
    if (stuck(c.dir)) {
      if (stuck(-c.dir)) return { ...counterStrafe(bot), crouch };
      c.dir *= -1; c.legEnd = now + leg();
    }
    return { wx: side.x * c.dir, wz: side.z * c.dir, speed: bot.weapon.def.maxSpeed, crouch };
  };
  // step length: shorter the more it's aimed at; small steps at long range
  const leg = () => legTime(P) * (c.style === 'adadSmall' ? 0.45 : c.style === 'sweep' ? 2 : 1) * (1.2 - 0.8 * bot.threat);
  const midBurst = bot.burstLeft > 0 && bot.weapon.recoilIdx > 0.5;
  const crouching = now < c.crouchUntil;

  switch (c.style) {
    case 'sweep':
      c.runGun = true;
      if (now >= c.legEnd) { c.dir *= -1; c.legEnd = now + leg(); }
      return go();
    case 'crouchCircle':
      c.runGun = true;
      return go(true);
    case 'crouchSpray':
    case 'crouchTap':
      return { ...counterStrafe(bot), crouch: true };
    case 'sideCrouch':
      if (c.phase === 'out') {
        // already firing when the fight starts (it reacted standing still): finish that burst, then step out
        if (midBurst && P.counterStrafe) { c.legEnd += DT; return counterStrafe(bot); }
        if (now >= c.legEnd) { c.phase = 'stop'; }
        else return go();
      }
      if (c.phase === 'stop') {
        if (bot.weapon.isAccurate(b)) { c.phase = 'crouch'; c.crouchAt = now; c.bursts0 = bot.burstCount; }
        else return counterStrafe(bot);
      }
      if (c.phase === 'crouch') {
        // one burst crouched (or 1.2 s without a shot): still alive -> stand up and ADAD back the other way
        if (bot.burstCount > c.bursts0 || now - c.crouchAt > 1.2) { c.phase = 'adad'; c.dir *= -1; c.legEnd = now + leg(); }
        else return { ...counterStrafe(bot), crouch: true };
      }
      // fall through: ADAD
    case 'adad':
    case 'adadSmall': {
      // stopped to shoot and the enemy's aim is on it: dodge once it has a bullet off
      if (midBurst && bot.threat > DODGE && bot.weapon.recoilIdx >= 1 && !crouching && !c.dodged) {
        c.dodged = true;
        if (Math.random() < 0.5) c.crouchUntil = now + 0.35 + Math.random() * 0.3;
        else { bot.burstLeft = 0; bot.burstPauseUntil = now + 0.15; c.dir *= -1; c.legEnd = now + leg(); return go(); }
      }
      if (!midBurst) c.dodged = false;
      if ((midBurst && P.counterStrafe) || (crouching && midBurst)) return { ...counterStrafe(bot), crouch: crouching };
      if (now >= c.legEnd) { c.dir *= -1; c.legEnd = now + leg(); }
      return go(crouching);
    }
  }
  return counterStrafe(bot);
}

// ---- Surprised: fight, hide or dodge? Decided once, when it starts a fight (it has just seen the enemy).
// It compares how fast each of them can land a kill:
//   time = flick from where the crosshair is to the target (longer for a bigger angle, faster aim = shorter)
//        + stopping first if it's moving too fast to shoot accurately (run-and-gun doesn't wait)
//        + a few more bullets unless the crosshair is already on the head (one tap)
// Its own: its crosshair to the enemy's head. The enemy's: the enemy's crosshair to my chest, as it reads it from
// its model (it doesn't know the enemy's aim speed, so it assumes its own). A holder that pre-aimed well wins this;
// a bot walking in the open with its crosshair elsewhere doesn't. Its read is off by up to ±60 ms (less for a
// better bot: preaimErrorDeg). Ahead (or within 40 ms): fight. Behind: hide behind the nearest cover it can
// reach in about 0.6 s; none: dodge (a moving style that changes direction at once).
// By the doctrine (doc, law 6: commit or leave before contact) turning away mid-race loses more than fighting: the
// enemy finishes before it gets there, and a hidden bot can't win. Behind, it hides only if cover is ONE step away
// (64 u); otherwise it fights it out. Measured: +18 points over hide / dodge (research/RESULTS.md §9).
export function decide(bot, doc = false) {
  const foe = bot.foe(), P = bot.p, eye = bot.eyePos();
  const a = anglesTo(eye, foe.headPos()), myErr = Math.hypot(angleDiff(a.yaw, bot.yaw), a.pitch - bot.pitch);
  if (foe.yaw === undefined) return { plan: 'fight', edge: 0 };
  const fe = foe.eyePos(), e = anglesTo(fe, bot.chestPos());
  const theirErr = Math.hypot(angleDiff(e.yaw, foe.yaw), e.pitch - foe.pitch);
  const flick = (err) => 0.06 + 0.045 * Math.log2(1 + err) * 5 / (P.aimFreq ?? 5);
  const slow = (body, w) => body.speed2d > w.def.maxSpeed * MOVE.accurateFraction ? 0.12 : 0;
  const mine = flick(myErr) + (P.counterStrafe ? slow(bot.body, bot.weapon) : 0) + (myErr < 1.5 ? 0 : 0.1);
  const theirs = flick(theirErr) + (foe.weapon ? slow(foe.body, foe.weapon) : 0) + (theirErr < 2.5 ? 0 : 0.1);
  const edge = theirs - mine + randn() * 0.06 * (P.preaimErrorDeg ?? 3) / 3;
  if (edge > -0.04) return { plan: 'fight', edge };
  if (doc) { const c = findCover(bot, fe, 64); return c ? { plan: 'hide', cover: c, edge, noFire: true } : { plan: 'fight', edge }; }
  const cover = findCover(bot, fe, bot.weapon.def.maxSpeed * 0.6);
  return cover ? { plan: 'hide', cover, edge, noFire: true } : { plan: 'dodge', edge };
}

// Nearest spot within reach of `o` (default: where the bot stands; straight line, nothing in the way) where `from`
// (an enemy's eye) can't see its head or chest: rings of 16 directions, 32 u apart. null if none.
export function findCover(bot, from, reach = 160, o = bot.body.pos, dirs = 16) {
  const w = bot.game.world, y = o.y;
  const p = new THREE.Vector3(), knee = new THREE.Vector3(o.x, y + 30, o.z);
  for (let r = 32; r <= reach; r += 32) {
    for (let i = 0; i < dirs; i++) {
      const t = (i / dirs) * Math.PI * 2, x = o.x + Math.cos(t) * r, z = o.z + Math.sin(t) * r;
      if (w.overlaps(x - 17, y + 2, z - 17, x + 17, y + 72, z + 17)) continue;
      if (Math.abs(w.groundHeight(x, z, y + 40) - y) > MOVE.stepHeight) continue;
      if (!w.los(knee, p.set(x, y + 30, z))) continue;
      if (w.los(from, p.set(x, y + 64, z)) || w.los(from, p.set(x, y + 45, z))) continue;
      return new THREE.Vector3(x, y, z);
    }
  }
  return null;
}

// Never hold in the open. Where to hold an angle from, near `o`: the nearest spot (within reach, straight line)
// that still sees `look` (the point it watches, at head height) and has cover a step away (a spot within 64 u that
// `look` can't see), so a missed shot isn't a death sentence. `o` itself if it already qualifies; null if nothing
// does (then it stays).
export function cornerSpot(bot, look, o, reach = 320) {
  const g = bot.game, key = `${g.mapId}:${[o.x, o.y, o.z, look.x, look.y, look.z].map(v => Math.round(v / 8)).join(',')}`;
  const cache = g.cornerCache ||= new Map();
  if (cache.has(key)) return cache.get(key)?.clone() ?? null;
  const w = g.world, y = o.y, p = new THREE.Vector3(), knee = new THREE.Vector3(o.x, y + 30, o.z);
  const ok = (x, z) => w.los(p.set(x, y + 64, z), look) && findCover(bot, look, 64, new THREE.Vector3(x, y, z), 12);
  let res = null;
  if (ok(o.x, o.z)) res = o.clone();
  else {
    search: for (let r = 24; r <= reach; r += 24) {
      for (let i = 0; i < 16; i++) {
        const t = (i / 16) * Math.PI * 2, x = o.x + Math.cos(t) * r, z = o.z + Math.sin(t) * r;
        if (w.overlaps(x - 17, y + 2, z - 17, x + 17, y + 72, z + 17)) continue;
        if (Math.abs(w.groundHeight(x, z, y + 40) - y) > MOVE.stepHeight) continue;
        if (!w.los(knee, p.set(x, y + 30, z))) continue;
        if (ok(x, z)) { res = new THREE.Vector3(x, y, z); break search; }
      }
    }
  }
  if (cache.size > 2000) cache.clear();
  cache.set(key, res);
  return res?.clone() ?? null;
}

// is there a wall (taller than a step) or a drop (more than a step) just ahead in direction d?
function blocked(bot, d) {
  const b = bot.body, w = bot.game.world, ahead = b.r + 24;
  const x = b.pos.x + d.x * ahead, z = b.pos.z + d.z * ahead;
  if (b.hits(x, b.pos.y + MOVE.stepHeight + 1, z)) return true;
  return w.groundHeight(x, z, b.pos.y + MOVE.stepHeight + 1) < b.pos.y - MOVE.stepHeight;
}
