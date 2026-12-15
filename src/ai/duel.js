import * as THREE from '../three.js';
import { World, dirFromAngles } from '../physics.js';
import { MAPS } from '../maps.js';
import { Bot } from '../bot/index.js';
import { Brain } from './brain.js';
import { AI_AIM, AI_SCRIPTED, DT, UNITS_PER_M } from '../config.js';
import { computeDamage, addFlinch } from '../weapon.js';

export const ROUND_MAX = 8; // s; still both alive after this = draw

// a lane round: 5 to 40 m apart on the centre line (± 1.25 m sideways), A at the south end facing north
export function laneSpawn(rand = Math.random) {
  const d = (5 + 35 * rand()) * UNITS_PER_M;
  return { d, a: [(rand() - 0.5) * 100, -d / 2], b: [(rand() - 0.5) * 100, d / 2] };
}

// puts two bots on the lane facing each other. Each side is a genome (Float32Array: an AI brain), or a scripted
// style name from AI_SCRIPTED ('yard', 'stand', 'strafe'); null = 'yard'. opts.bNoShoot: B can't shoot (survivor).
export function setupLaneRound(A, B, ga, gb, spawn, now, opts = {}) {
  const eye = (p) => new THREE.Vector3(p[0], 64, p[1]);
  for (const [bot, g, me, foe, dir] of [[A, ga, spawn.a, spawn.b, 1], [B, gb, spawn.b, spawn.a, -1]]) {
    const net = g instanceof Float32Array ? g : null;
    bot.p = net ? AI_AIM : AI_SCRIPTED[g || 'yard'];
    if (net) { if (bot.brain) bot.brain.w = net; else bot.brain = new Brain(net); } else bot.brain = null;
    bot.spawn(me[0], me[1], net ? 'ai' : 'hold', { lookAt: eye(foe) });
    bot.laneDir = new THREE.Vector3(0, 0, dir);
    bot.foeSpawn = eye(foe);
    bot.dealt = 0;
    bot.brain?.reset(now);
  }
  A.noShoot = false; B.noShoot = !!opts.bNoShoot;
}

// Headless 1v1 on the Lane map (no rendering, no sound): what the training workers run.
export class DuelSim {
  constructor() {
    const world = new World();
    for (const [x0, y0, z0, x1, y1, z1, kind] of MAPS.lane.boxes) if (kind !== 'mark') world.add([x0, y0, z0], [x1, y1, z1], { kind });
    this.g = {
      world, scene: { add() {}, remove() {} }, now: 0, frozen: false, headless: true, player: { alive: false },
      botFire: (bot, now) => this.fire(bot, now),
    };
    this.A = new Bot(this.g, AI_AIM, 0x3d7fe0, 'rifle');
    this.B = new Bot(this.g, AI_AIM, 0xd9822b, 'rifle');
    this.A.target = this.B; this.B.target = this.A;
  }

  fire(bot, now) {
    const res = bot.weapon.fire(now, bot.body);
    bot.lastShotAt = now;
    const o = bot.eyePos(), dir = dirFromAngles(bot.yaw - res.dy, bot.pitch + bot.aimPunch + res.dp), v = bot.target;
    const wh = this.g.world.raycast(o, dir, 8192);
    const h = v.alive ? v.hitRig().trace(o, dir, wh ? wh.t : 8192) : null;
    if (!h) return;
    const dmg = computeDamage(bot.weapon.def, h.group, h.t, v.armor > 0, v.helmet);
    bot.dealt += Math.min(dmg, Math.max(0, v.health));
    addFlinch(v, bot.weapon.def, h.group, h.t, v.armor > 0, v.helmet); // aim punch
    v.damage(dmg);
    v.body.tag(h.group);
  }

  // one round; genomes (Float32Array) or scripted style names (see setupLaneRound). Returns A's result: score 1 win, 0.5 draw, 0 loss
  play(ga, gb, spawn = laneSpawn(), opts = {}) {
    const g = this.g, A = this.A, B = this.B;
    g.now += 20;
    setupLaneRound(A, B, ga, gb, spawn, g.now, opts);
    const n = ROUND_MAX / DT;
    let i = 0;
    for (; i < n && A.alive && B.alive; i++) {
      g.now += DT;
      // alternate who acts first so neither side gets the edge on simultaneous shots
      if (i & 1) { A.tick(DT, g.now); B.tick(DT, g.now); } else { B.tick(DT, g.now); A.tick(DT, g.now); }
    }
    const score = A.alive && !B.alive ? 1 : !A.alive && B.alive ? 0 : 0.5;
    return { score, killed: !B.alive, dealtA: A.dealt, dealtB: B.dealt, t: i * DT };
  }
}
