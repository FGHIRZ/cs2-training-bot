// Take a site: methodical clear, or rush.
//
// Clear
//   route   spawn -> chosen entry -> plant spot. A* with a danger cost: walking through spots that a lot of believed
//           threat can see costs more, so it prefers covered approaches.
//   slicing every 0.2 s it looks LOOK units ahead on its path: if stepping there would reveal a lot of the threat it
//           believes in (spots seen from there but not from here), it's at a corner. It stops for a moment the first
//           time, pre-aims the spot the threat would appear at (seen from the look-ahead point), then edges forward
//           at walking pace. With chance peekStyle it swings wide instead (runs through at full speed).
//   pace    between corners it moves at a speed between the CS2 walk speed (0.52 × max) and a run (clearPace).
//   sweep  when it steps into a big new area (a chokepoint of the site analysis, or the end of a corner that revealed
//           a lot of threat), it slows to a shift-walk and sweeps: the crosshair goes to the strongest peek point
//           (the visible spot that hidden threat would come out of), sits there sweepDwell seconds, marks it checked
//           and moves to the next one (bot/knowledge.js checks). It ends when the angles left are weak compared with
//           the first one, or after about sweepTime seconds. Then it re-plans its route with what it now knows.
//   open angles  checked angles count again after a few seconds, and cleared ground behind it refills with threat
//           from places it hasn't seen, so while it walks it keeps glancing back at angles it has left open.
// Rush
//   shortest route through the chosen entry at full speed, no stops; crosshair on the most likely threat on the way.
// Both: on arrival, stand on the plant spot and watch the best angle (the round logic counts the plant).
import * as THREE from '../../three.js';
import { NavFollower } from '../../nav/follow.js';
import { anglesTo, angleDiff } from '../../physics.js';
import { MOVE } from '../../config.js';

const LOOK = 128, SLICE_AT = 0.06, SWEEP_AT = 0.18, ON_ANGLE = 6;
const _eye = new THREE.Vector3();

export class ClearBehavior {
  constructor(bot, ctx, opts = {}) {
    this.rush = !!opts.rush; this.name = this.rush ? 'rush' : 'clear';
    this.startAt = opts.startAt ?? 0; // held in spawn until then (map balance: CTs get a head start)
    this.ctx = ctx; this.bot = bot;
    this.follow = new NavFollower(ctx.nav);
    this.aim = new THREE.Vector3(); this.aimK = -1;
    this.state = 'move'; this.nextCheck = 0; this.stopUntil = 0; this.wide = false; this.sliced = 0;
    this.sweeps = 0; this.checked = 0; this.onSince = -1; this.sweepCool = 0; this.sliceRev = 0; this.passed = false;
    const site = ctx.site;
    this.entry = opts.entry ?? pickEntry(site, bot.know, this.rush);
    const e = site.atkEntries.find(x => x.index === this.entry);
    this.choke = e ? ctx.nav.pos(e.centre) : null;
    this.goal = opts.goal ?? site.goal;
    this.plan(bot);
  }

  plan(bot) {
    const nav = this.ctx.nav, site = this.ctx.site, start = nav.nearest(bot.body.pos);
    let extra = null;
    if (!this.rush) {
      const dm = bot.know.dangerMap(), vis = this.ctx.vis;
      extra = (n) => { const c = vis.coarseOf(n); return c >= 0 ? 900 * dm[c] : 0; };
    }
    // a safer route, but not a detour: if avoiding danger makes it more than 1.5x longer, take the short one
    const find = (a, b) => {
      const safe = nav.findPath(a, b, extra);
      if (!extra || !safe) return safe;
      const short = nav.findPath(a, b);
      return short && pathLen(nav, safe) > 1.5 * pathLen(nav, short) + 200 ? short : safe;
    };
    const e = this.passed ? null : site.atkEntries.find(x => x.index === this.entry);
    let raw = null;
    if (e) {
      const a = find(start, e.centre), b = find(e.centre, this.goal);
      if (a && b) raw = a.concat(b.slice(1));
    }
    raw ||= find(start, this.goal);
    this.follow.planNodes(bot.body, raw);
    bot.navPath = this.follow.points;
  }

  // switch target mid-round (retake: go back onto the site)
  retarget(bot, goal) { this.goal = goal; this.entry = -1; this.choke = null; this.passed = true; this.state = 'move'; this.plan(bot); }

  // another angle (at least 12° away) worth at least half the current one
  rival(know) {
    const cur = know.score[this.aimK] || 0, k0 = know.k0;
    if (k0 === undefined || k0 < 0) return false;
    const peaks = know.peekPoints(k0, 3);
    return peaks.some(p => p.k !== this.aimK && p.score >= cur * 0.5 && know.checkFactor(k0, p.k, this.bot.game.now) > 0.9);
  }

  tick(bot, now) {
    const P = bot.p, know = bot.know, max = bot.weapon.def.maxSpeed;
    if (now < this.startAt) return this.watch(bot, now, know);
    if (this.state === 'onsite') return this.watch(bot, now, know);
    if (!this.rush && this.state !== 'slice') this.dwell(bot, now, know, P); // a corner being sliced stays aimed
    if (now >= this.nextCheck) {
      this.nextCheck = now + 0.2;
      const k0 = know.k0 ?? know.spotOf(bot.body.pos);
      const ahead = this.follow.lookAhead(bot.body, LOOK);
      const kL = ahead ? know.nearestSpot(ahead) : -1;
      const rev = this.rush ? 0 : know.revealed(kL, k0);
      const slicing = this.state !== 'sweep' && rev > SLICE_AT && kL >= 0;
      const best = know.aimSpot(slicing ? kL : k0, 2600, this.rush ? undefined : now);
      if (best && best.k !== this.aimK) { this.aimK = best.k; this.onSince = -1; know.headAt(best.k, this.aim); }
      if (!this.rush) {
        // at the chokepoint: sweep what opens up
        let enter = false;
        if (this.choke && !this.passed && bot.body.pos.distanceTo(this.choke) < 112) { this.passed = true; enter = true; }
        if (this.state === 'sweep') {
          if (now > this.sweepUntil || !best || best.score < this.sweepRef * 0.3) this.endSweep(bot, now);
        } else if (slicing) {
          if (this.state !== 'slice') {
            this.state = 'slice'; this.sliced++; this.sliceRev = 0;
            this.wide = Math.random() < (P.peekStyle ?? 0.4);
            if (!this.wide) this.stopUntil = now + 0.2 + Math.random() * 0.35; // set the crosshair before edging out
          }
          this.sliceRev = Math.max(this.sliceRev, rev);
        } else {
          // through the corner: if it opened onto a lot of threat, sweep it
          if (this.state === 'slice' && this.sliceRev > SWEEP_AT) enter = true;
          if (this.state === 'slice') this.state = 'move';
        }
        if (enter && this.state !== 'sweep' && now >= this.sweepCool && best) this.startSweep(now, best, P);
      }
    }
    const pace = P.clearPace ?? 0.5, walk = max * MOVE.walkScale;
    let speed = this.rush ? max : walk + (max - walk) * pace;
    if (this.state === 'slice') speed = this.wide ? max : walk * (0.8 + 0.4 * pace);
    // shift-walk while sweeping (below ~85 u/s ground friction wins over acceleration and the body barely moves)
    if (this.state === 'sweep') speed = walk * 0.8;
    let move;
    if (now < this.stopUntil) move = stop(bot);
    else move = this.follow.step(bot.body, now, speed);
    if (move.done) { this.state = 'onsite'; bot.navPath = null; move = stop(bot); }
    return { move, aim: this.aimK >= 0 ? this.aim : null };
  }

  startSweep(now, best, P) {
    this.state = 'sweep'; this.sweeps++;
    this.sweepRef = best.score;
    this.sweepUntil = now + (P.sweepTime ?? 2) * (0.75 + Math.random() * 0.5);
    this.stopUntil = now + 0.15; // plant the feet first
  }
  endSweep(bot, now) {
    this.state = 'move'; this.sweepCool = now + 2.5;
    this.plan(bot); // the route's danger cost with what it has now cleared
  }

  // crosshair on the peek point for sweepDwell seconds with nothing there: checked, move on to the next one
  dwell(bot, now, know, P) {
    if (this.aimK < 0) return;
    const a = anglesTo(bot.eyePos(_eye), this.aim);
    const on = Math.abs(angleDiff(a.yaw + bot.preaimOff.y, bot.yaw)) < ON_ANGLE && Math.abs(a.pitch + bot.preaimOff.p - bot.pitch) < ON_ANGLE;
    if (!on) { this.onSince = -1; return; }
    if (this.onSince < 0) { this.onSince = now; return; }
    const sweeping = this.state === 'sweep';
    // walking: hold the main angle longer, and only move on if another angle is nearly as dangerous
    if (now - this.onSince >= (P.sweepDwell ?? 0.3) * (sweeping ? 1 : 2.5)) {
      if (!sweeping && !this.rival(know)) { this.onSince = now; return; }
      know.markChecked(this.aimK, now); this.checked++;
      this.onSince = -1; this.nextCheck = now; // pick the next angle right away
    }
  }

  watch(bot, now, know) {
    if (now >= this.nextCheck) {
      this.nextCheck = now + 0.25;
      const best = know.aimSpot(know.k0 ?? know.spotOf(bot.body.pos));
      if (best && (this.aimK < 0 || best.score > (know.score[this.aimK] || 0) * 1.4)) { this.aimK = best.k; know.headAt(best.k, this.aim); }
    }
    return { move: stop(bot), aim: this.aimK >= 0 ? this.aim : null };
  }

  describe() {
    if (this.bot.game.now < this.startAt) return 'waiting in spawn';
    if (this.state === 'onsite') return 'on the site';
    if (this.rush) return 'rushing';
    if (this.state === 'sweep') return 'sweeping the area';
    if (this.state === 'slice') return this.wide ? 'wide swing' : 'slicing a corner';
    return 'clearing';
  }
}

function pathLen(nav, p) { let s = 0; for (let i = 1; i < p.length; i++) s += Math.hypot(nav.x[p[i]] - nav.x[p[i - 1]], nav.z[p[i]] - nav.z[p[i - 1]]); return s; }

// counter-strafe to a stop
function stop(bot) {
  const b = bot.body, sp = b.speed2d;
  if (sp > 20) return { wx: -b.vel.x / sp, wz: -b.vel.z / sp, speed: bot.weapon.def.maxSpeed };
  return { wx: 0, wz: 0, speed: 0 };
}

// which entry to take: rush = random; clear = the one with the least believed threat around its route, softly
function pickEntry(site, know, rush) {
  const es = site.atkEntries;
  if (!es.length) return -1;
  if (rush || !know) return es[(Math.random() * es.length) | 0].index;
  const dm = know.dangerMap(), vis = know.vis;
  const scored = es.map(e => {
    let d = 0; for (const n of e.members) { const c = vis.coarseOf(n); if (c >= 0) d += dm[c]; }
    return { e, d: d / e.members.length };
  });
  const w = scored.map(s => Math.exp(-s.d * 6));
  let r = Math.random() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < w.length; i++) { r -= w[i]; if (r <= 0) return scored[i].e.index; }
  return scored[0].e.index;
}
