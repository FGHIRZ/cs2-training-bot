import * as THREE from '../three.js';
import { MOVE } from '../config.js';

// Where the bot wants to go this tick, by role:
//   peek   walk the path from a hidden spot to the peek spot, slowing into the last 40 units; pause when the enemy
//          was just lost (don't run into a fight you just broke off)
//   jiggle go back and forth between the last two path points
//   hold   stand still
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
  } else if ((bot.role === 'peek' || bot.role === 'jiggle') && now >= bot.moveStart && now >= bot.waitUntil
    && !(bot.engaged && !sees && now - bot.lastSeen < 1.5)) {
    const target = bot.path[bot.pathIdx];
    const dx = target[0] - b.pos.x, dz = target[1] - b.pos.z, dist = Math.hypot(dx, dz);
    if (dist < 10) {
      if (bot.role === 'jiggle') {
        const last = bot.path.length - 1;
        if (bot.pathIdx === last) { bot.pathDir = -1; bot.waitUntil = now + 0.05 + Math.random() * 0.2; }
        else if (bot.pathIdx === 0) { bot.pathDir = 1; bot.waitUntil = now + 0.4 + Math.random() * 1.2; }
        bot.pathIdx += bot.pathDir;
      } else if (bot.pathIdx < bot.path.length - 1) bot.pathIdx++;
    } else {
      wx = dx / dist; wz = dz / dist;
      if (bot.role === 'peek' && bot.pathIdx === bot.path.length - 1 && dist < 40) speed *= dist / 40;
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

// Fight movement (ADAD). At the start of a fight the bot decides (combatStrafe chance) whether it strafes or stands.
// Strafing: run sideways relative to the enemy, reversing after random leg times. Each reversal passes through a
// moment slow enough to be accurate, which is when the bot gets its shot off (the fire check needs accuracy).
// Mid-burst it stops (counter-strafes) so the rest of the burst is accurate, then resumes. Bots without
// counterStrafe keep moving and shoot inaccurately, as weak players do.
// It reverses early before walls, ledges (drops over a step) and when it gets strafeRange away from where the fight
// started, so it dances around its spot instead of wandering off.
function fightMove(bot, now) {
  const b = bot.body, P = bot.p;
  if (!bot.combat) {
    bot.combat = {
      strafe: Math.random() < P.combatStrafe, anchor: b.pos.clone(),
      dir: Math.random() < 0.5 ? -1 : 1, legEnd: now + legTime(P) * (0.5 + 0.5 * Math.random()),
    };
  }
  const c = bot.combat;
  if (P.adad) return adadMove(bot, now, c);
  const midBurst = bot.burstLeft > 0 && bot.weapon.recoilIdx > 0.5;
  if (!c.strafe) return counterStrafe(bot);                      // stands and fights
  if (midBurst && P.counterStrafe) return counterStrafe(bot);    // stops for the rest of the burst

  // sideways relative to the enemy
  const to = bot.foe().body.pos.clone().sub(b.pos); to.y = 0;
  if (to.lengthSq() < 1) return counterStrafe(bot);
  to.normalize();
  const side = new THREE.Vector3(-to.z, 0, to.x);
  if (now >= c.legEnd) { c.dir *= -1; c.legEnd = now + legTime(P); }
  // stay near the anchor, and don't run into walls or off ledges
  const stuck = (dir) => b.pos.clone().sub(c.anchor).dot(side) * dir > P.strafeRange || blocked(bot, side.clone().multiplyScalar(dir));
  if (stuck(c.dir)) {
    if (stuck(-c.dir)) return counterStrafe(bot); // boxed in both ways: stand rather than twitch
    c.dir *= -1; c.legEnd = now + legTime(P);
  }
  return { wx: side.x * c.dir, wz: side.z * c.dir, speed: bot.weapon.def.maxSpeed };
}

// The simple ADAD pattern (P.adad): strafe one way for adadLegMs, counter-strafe, stand until it has fired one shot
// (or adadWaitMs passed without a shot), then strafe the other way. The first leg is half as long, so it swings
// around where the fight started.
function adadMove(bot, now, c) {
  const b = bot.body, P = bot.p;
  if (!c.phase) { c.phase = 'move'; c.until = now + P.adadLegMs / 2000; }
  if (c.phase === 'move' && now >= c.until) { c.phase = 'stop'; c.stopAt = now; }
  if (c.phase === 'stop') {
    const shot = bot.lastShotAt !== undefined && bot.lastShotAt > c.stopAt;
    if ((shot && bot.burstLeft <= 0) || now - c.stopAt > P.adadWaitMs / 1000) { c.phase = 'move'; c.dir *= -1; c.until = now + P.adadLegMs / 1000; }
    else return counterStrafe(bot);
  }
  const to = bot.foe().body.pos.clone().sub(b.pos); to.y = 0;
  if (to.lengthSq() < 1) return counterStrafe(bot);
  to.normalize();
  return { wx: -to.z * c.dir, wz: to.x * c.dir, speed: bot.weapon.def.maxSpeed };
}

// is there a wall (taller than a step) or a drop (more than a step) just ahead in direction d?
function blocked(bot, d) {
  const b = bot.body, w = bot.game.world, ahead = b.r + 24;
  const x = b.pos.x + d.x * ahead, z = b.pos.z + d.z * ahead;
  if (b.hits(x, b.pos.y + MOVE.stepHeight + 1, z)) return true;
  return w.groundHeight(x, z, b.pos.y + MOVE.stepHeight + 1) < b.pos.y - MOVE.stepHeight;
}
