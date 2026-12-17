// Hold an angle (defend).
//   goto      run to the chosen spot, checking angles on the way (pre-aims what the threat map says)
//   corner    the spot is in the open (no cover a step away): walk to the nearest corner that still sees its
//             angle (movement.js cornerSpot) and hold from there
//   hold      stand still on the spot; crosshair on the best pre-aim spot (bot/knowledge.js aimSpot: where the
//             most threat would appear), now and then switching to the second-best angle for a moment
//   fallback  after a fight, hurt below fallbackHp: run to the nearest spot the enemy (as believed) can't see,
//             then pick a different hold spot (repositioning: don't re-peek the same angle)
// The spot comes from opts.spot (the learner, phase 4), else a soft pick among the site's hold spots by their
// geometric score.
import * as THREE from '../../three.js';
import { NavFollower } from '../../nav/follow.js';
import { pickSoft } from './site.js';
import { cornerSpot } from '../movement.js';

const MOVE_WALK = 0.52; // shift-walk to the corner (silent, it's in position already)

export class HoldBehavior {
  constructor(bot, ctx, opts = {}) {
    this.name = 'hold'; this.ctx = ctx; this.bot = bot;
    this.follow = new NavFollower(ctx.nav);
    this.excluded = new Set();
    this.aim = new THREE.Vector3();
    this.aimK = -1; this.aimScore = 0; this.nextAim = 0; this.switchAt = 0; this.switchUntil = 0;
    this.goTo(opts.spot || this.chooseSpot());
  }

  chooseSpot(avoidSeenFrom = -1) {
    const vis = this.ctx.vis;
    let list = this.ctx.site.spots.filter(s => !this.excluded.has(s.k));
    if (avoidSeenFrom >= 0) { const l2 = list.filter(s => !vis.sees(avoidSeenFrom, s.k)); if (l2.length) list = l2; }
    return pickSoft(list) || this.ctx.site.spots[0];
  }

  goTo(spot) {
    this.spot = spot; this.state = 'goto'; this.cornerChecked = false;
    this.excluded.add(spot.k);
    if (!this.follow.plan(this.bot.body, spot.node)) this.state = 'hold';
    this.bot.navPath = this.follow.points;
  }

  tick(bot, now) {
    const P = bot.p, know = bot.know, speed = bot.weapon.def.maxSpeed;
    let move = { wx: 0, wz: 0, speed: 0 };
    // a fight just ended and we're hurt: fall back to cover
    if (this.state !== 'fallback' && bot.health < (P.fallbackHp ?? 0) && bot.lastSeen > (this.handledFight ?? -1) && now - bot.lastSeen < 1.5) {
      this.handledFight = bot.lastSeen;
      const cover = this.coverSpot();
      if (cover >= 0 && this.follow.plan(bot.body, this.ctx.vis.ids[cover])) { this.state = 'fallback'; bot.navPath = this.follow.points; }
    }
    if (this.state === 'goto' || this.state === 'fallback') {
      const m = this.follow.step(bot.body, now, speed);
      move = m;
      if (m.done) {
        if (this.state === 'fallback') {
          const enemy = this.enemySpot();
          this.goTo(this.chooseSpot(enemy)); // re-hold somewhere else
        } else { this.state = 'hold'; bot.navPath = null; }
      }
    }
    if (this.state === 'hold' && !this.cornerChecked && this.aimK >= 0) {
      this.cornerChecked = true;
      const c = cornerSpot(bot, this.aim, bot.body.pos.clone());
      if (c && c.distanceTo(bot.body.pos) > 10) { this.corner = c; this.state = 'corner'; }
    }
    if (this.state === 'corner') {
      const dx = this.corner.x - bot.body.pos.x, dz = this.corner.z - bot.body.pos.z, d = Math.hypot(dx, dz);
      if (d < 8) this.state = 'hold';
      else move = { wx: dx / d, wz: dz / d, speed: speed * MOVE_WALK * (d < 40 ? Math.max(0.3, d / 40) : 1) };
    }
    this.updateAim(bot, now, know);
    return { move, aim: this.aimK >= 0 ? this.aim : null };
  }

  updateAim(bot, now, know) {
    if (now < this.nextAim) return;
    this.nextAim = now + 0.25;
    const k0 = know.k0 ?? know.spotOf(bot.body.pos);
    const best = know.aimSpot(k0);
    if (!best) return;
    // stick with the current angle unless a clearly better one appears; now and then check the other one
    if (this.state === 'hold' && now >= this.switchAt) {
      this.switchAt = now + 2.5 + Math.random() * 3.5;
      const other = know.aimSpotOther(best.k);
      if (other && other.score > best.score * 0.35 && Math.random() < 0.45) {
        this.aimK = other.k; this.aimScore = other.score; this.switchUntil = now + 0.8 + Math.random() * 0.8;
        know.headAt(this.aimK, this.aim);
        return;
      }
    }
    if (now < this.switchUntil) return;
    if (this.aimK < 0 || best.k === this.aimK || best.score > this.aimScore * 1.4 || know.score[this.aimK] < best.score * 0.5) {
      this.aimK = best.k; this.aimScore = best.score;
      know.headAt(this.aimK, this.aim);
    } else this.aimScore = know.score[this.aimK];
  }

  // where the enemy most likely is (coarse spot)
  enemySpot() {
    const p = this.bot.know.p; let best = -1, bv = 0;
    for (let k = 0; k < p.length; k++) if (p[k] > bv) { bv = p[k]; best = k; }
    return best;
  }

  // nearest spot (straight-line, within 800 u) hidden from where the enemy probably is
  coverSpot() {
    const vis = this.ctx.vis, e = this.enemySpot(), pos = this.bot.body.pos;
    let best = -1, bd = Infinity;
    for (let k = 0; k < vis.N; k++) {
      const p = vis.pos(k), d = Math.hypot(p.x - pos.x, p.z - pos.z);
      if (d < 64 || d > 800 || Math.abs(p.y - pos.y) > 60) continue;
      if (e >= 0 && vis.sees(e, k)) continue;
      if (d < bd) { bd = d; best = k; }
    }
    return best;
  }

  describe() {
    return { goto: 'moving to its spot', corner: 'moving to a corner', hold: 'holding', fallback: 'falling back' }[this.state];
  }
}
