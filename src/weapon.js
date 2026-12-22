import { RECOIL, AIM_PUNCH } from './config.js';
import { AimPunch, recoilTable } from './recoil.js';

const LN10 = Math.LN10, RAD2DEG = 180 / Math.PI;
const _clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const _viewDir = (yawDeg, pitchDeg = 0) => {
  const y = yawDeg * Math.PI / 180, p = pitchDeg * Math.PI / 180;
  return { x: -Math.sin(y) * Math.cos(p), y: Math.sin(p), z: -Math.cos(y) * Math.cos(p) };
};

// Shared weapon state for the player and bots: fire rate, ammo, spray pattern, aim punch and CS2's accuracy model.
//
// Accuracy follows CS2's C_CSWeaponBase (GetInaccuracy / UpdateAccuracyPenalty / GetRecoveryTime):
//   m_fAccuracyPenalty  starts at 0, is raised to the posture baseline (crouch / stand / stand + jump in air,
//                       + reload) when that is higher, and otherwise decays exponentially towards the baseline with
//                       the weapon's recovery time (crouch/stand base → Final over the recovery-transition bullets;
//                       ×4 while airborne). Each shot adds m_flInaccuracyFire; landing adds m_flInaccuracyLand.
//   GetInaccuracy       = penalty
//                       + movement: speed remapped [0.34, 0.95] × max speed → [0, 1], raised to 0.25 while crouched,
//                         × m_flInaccuracyMove
//                       + airborne: jumpApex for |vz| <= 200, blending to jumpInitial at |vz| = 800
//                       clamped to 1 rad.
//   FX_CalculateSpread  two independent uniform disks (inaccuracy radius & intrinsic m_flSpread radius) added
//                       as a vector on the view plane.
//   Recoil              each shot kicks the aim punch with its entry of the weapon's seeded table (recoil.js); the
//                       recoil index decays exponentially once firing pauses, and snaps to 0 below the cutoff
//                       (pattern / recovery restart).
export class WeaponState {
  constructor(def) {
    this.def = def;
    this.reset();
  }
  reset() {
    this.ammo = this.def.mag;
    this.reserve = this.def.reserve;
    this.nextFire = 0;
    this.reloadEnd = 0;
    this.penalty = 0;          // m_fAccuracyPenalty, in 1/1000 rad
    this.recoilIdx = 0;        // integer part of recoilTime: shot position in the spray pattern / recovery transition
    this.recoilTime = 0;       // m_flRecoilIndex: continuous index, decays after firing stops (pattern follows it)
    this.aimPunch = new AimPunch();
    this.punch = { p: 0, y: 0 }; // aim punch now, in degrees (bullet offset from the view angles)
    this.lastShot = -10;
    this.infinite = false;
    // Optional turning inaccuracy state (CS2 C_CSWeaponBase fields; cvar default off).
    this.turningDelta = 0;       // m_flTurningInaccuracyDelta
    this.turningInaccuracy = 0;  // m_flTurningInaccuracy
    this.lastViewDir = null;     // m_vecTurningInaccuracyEyeDirLast
    this.nextStab = 0;       // melee: next allowed stab time
    this.lastSlashAt = -10;  // melee: previous slash time + whether it connected (first swing / follow-up)
    this.lastSlashHit = false;
  }
  get reloading() { return this.reloadEnd > 0; }

  startReload(now) {
    if (this.def.melee || this.reloading || this.ammo >= this.def.mag || (!this.infinite && this.reserve <= 0)) return false;
    this.reloadEnd = now + this.def.reloadTime;
    return true;
  }

  // GetRecoveryTime: airborne → crouch recovery × 4; crouched / standing recovery, transitioning from the base value
  // to the Final value between m_nRecoveryTransitionStartBullet and EndBullet shots into the spray.
  recoveryTime(body) {
    const d = this.def, r = d.recovery;
    if (!body.onGround) return r.crouch * RECOIL.airRecovery;
    let rec = body.crouched ? r.crouch : r.stand;
    const fin = body.crouched ? r.crouchFinal : r.standFinal;
    if (fin !== undefined && fin >= 0) {
      const [t0, t1] = r.transition || [0, 1];
      rec += _clamp((this.recoilIdx - t0) / (t1 - t0), 0, 1) * (fin - rec);
    }
    return rec;
  }

  // called when the body touches the ground after being in the air
  onLand() { if (!this.def.melee) this.penalty += this.def.inacc.land; }

  // UpdateTurningInaccuracy (client.dll @ 0x00828d90). Runs once per view-angles update; gated by
  // sv_turning_inaccuracy_enabled (public CS2 default: false).
  updateTurning(view) {
    const R = RECOIL;
    if (!R.turningEnabled) {
      this.turningDelta = 0; this.turningInaccuracy = 0; this.lastViewDir = null;
      return;
    }
    if (!view) return;
    const cur = _viewDir(view.yaw, view.pitch || 0);
    if (!this.lastViewDir) { this.lastViewDir = cur; return; }
    const dot = _clamp(cur.x * this.lastViewDir.x + cur.y * this.lastViewDir.y + cur.z * this.lastViewDir.z, -1, 1);
    let deltaDeg = Math.abs(Math.acos(dot)) * RAD2DEG;
    if (deltaDeg > 180) deltaDeg = 180;
    this.turningDelta *= R.turningDecay;
    if (this.turningDelta < 1e-5) this.turningDelta = 0;
    if (R.turningAngleMin < 180 && deltaDeg > R.turningAngleMin) {
      this.turningDelta += _clamp((deltaDeg - R.turningAngleMin) / (180 - R.turningAngleMin), 0, 1);
    }
    this.turningDelta = _clamp(this.turningDelta, 0, 1);
    this.turningInaccuracy = this.turningDelta;
    this.lastViewDir = cur;
  }

  update(dt, now, body, view = null) {
    const d = this.def;
    if (d.melee) return; // the knife has no accuracy penalty / recoil to update
    if (this.reloading && now >= this.reloadEnd) {
      const need = d.mag - this.ammo;
      const take = this.infinite ? need : Math.min(need, this.reserve);
      this.ammo += take;
      if (!this.infinite) this.reserve -= take;
      this.reloadEnd = 0;
    }
    // posture baseline target, then exponential decay towards it (or straight up to it if it is higher)
    let target = d.inacc.stand;
    if (!body.onGround) target = d.inacc.stand + d.inacc.jump;
    else if (body.crouched) target = d.inacc.crouch;
    if (this.reloading) target += d.inacc.reload;
    if (target > this.penalty) this.penalty = target;
    else this.penalty = target + (this.penalty - target) * Math.exp(-(LN10 / this.recoveryTime(body)) * dt);

    // turning inaccuracy (m_flTurningInaccuracyDelta / m_flTurningInaccuracy); no-op unless enabled
    if (view) this.updateTurning(view);
    else if (!RECOIL.turningEnabled) { this.turningDelta = 0; this.turningInaccuracy = 0; this.lastViewDir = null; }

    const idle = now - this.lastShot > d.fireInterval * RECOIL.decayThreshold;
    // Continuous recoil index (m_flRecoilIndex): decays while not firing full-auto. The pattern / recovery-transition
    // index is its integer part (as in CS:GO: `int nRecoilIndex = m_flRecoilIndex`), so the spray resumes from where
    // the decayed index sits, drops back to bullet 1 once it falls below 1, and snaps to 0 at the cutoff.
    if (this.recoilTime > 0) {
      if (idle) this.recoilTime = this.recoilTime <= RECOIL.cutoff ? 0 : this.recoilTime * Math.exp(-RECOIL.decayCoefficient * LN10 * dt);
      if (this.recoilTime <= RECOIL.cutoff) this.recoilTime = 0;
      this.recoilIdx = Math.floor(this.recoilTime + 1e-9);
    }
    this.updatePunch(now);
  }

  // the aim punch at time now (also called between ticks, for a smooth view)
  updatePunch(now) { this.punch = this.aimPunch.at(now); }

  // composite inaccuracy (tangent units, radians): GetInaccuracy
  // view: optional {yaw, pitch} view angles, needed for strafing inaccuracy when that cvar is enabled.
  inaccuracy(body, view = null) {
    const d = this.def;
    let v = this.penalty;
    // movement speed modulation (applies on the ground and in the air, as in GetInaccuracy)
    const sp = body.speed2d, lo = d.maxSpeed * RECOIL.lowSpeed, hi = d.maxSpeed * RECOIL.highSpeed;
    let f = _clamp((sp - lo) / (hi - lo), 0, 1);
    if (f > 0) {
      if (body.crouched) f = Math.pow(f, RECOIL.crouchCurve);
      v += f * d.inacc.move;
    }
    if (!body.onGround) {
      // airborne vertical-speed term: apex value near the top of the jump, blending to the initial value
      const vz = Math.abs(body.vel.y);
      const t = _clamp((vz - RECOIL.airApexSpeed) / (RECOIL.airTerminalSpeed - RECOIL.airApexSpeed), 0, 1);
      v += d.inacc.jumpApex + t * (d.inacc.jumpInitial - d.inacc.jumpApex);
    }
    // optional strafing inaccuracy (sv_strafing_inaccuracy_*; public CS2 default disabled)
    if (RECOIL.strafeEnabled && view && body.vel) {
      const vx = body.vel.x || 0, vy = body.vel.y || 0, vz = body.vel.z || 0;
      const speedSqr = vx * vx + vy * vy + vz * vz;
      if (speedSqr >= 0.001) {
        const speed = Math.sqrt(speedSqr);
        const dir = _viewDir(view.yaw, view.pitch || 0);
        const dot = (dir.x * vx + dir.y * vy + dir.z * vz) / speed;
        const perp = 1 - Math.min(1, Math.abs(dot));
        const biased = Math.pow(_clamp(perp, 0, 1), RECOIL.strafeBias);
        v += (speed / RECOIL.strafeRefSpeed) * biased * RECOIL.strafeScale * 1000;
      }
    }
    // optional turning inaccuracy scalar (0..1) added straight into total inaccuracy
    if (this.turningInaccuracy > 0) v += this.turningInaccuracy * 1000;
    return Math.min(v, RECOIL.maxInaccuracy * 1000) / 1000;
  }

  isAccurate(body) {
    return body.onGround && body.speed2d <= this.def.maxSpeed * RECOIL.lowSpeed;
  }

  // stab = false: primary (slash / gun shot), true: knife secondary (stab)
  canFire(now, stab = false) {
    if (this.def.melee) return now >= (stab ? this.nextStab : this.nextFire);
    return !this.reloading && this.ammo > 0 && now >= this.nextFire;
  }

  // Knife timing after a slash (stab = false) or stab (stab = true), as in CKnife::SwingOrStab.
  knifeAttack(now, stab, hit) {
    const m = this.def.melee;
    if (stab) {
      const delay = hit ? m.stab.hitDelay : m.stab.missDelay;
      this.nextFire = this.nextStab = now + delay;
    } else {
      const delay = hit ? m.slash.hitDelay : m.slash.missDelay;
      this.nextFire = now + delay;
      this.nextStab = now + m.otherDelay;
      this.lastSlashAt = now; this.lastSlashHit = hit;
    }
    this.lastShot = now;
  }

  // true while the next slash is the full-damage "first swing" (the first swing since the last one's window ended)
  knifeFirstSwing(now) {
    const s = this.def.melee.slash;
    return now - this.lastSlashAt > (this.lastSlashHit ? s.hitDelay : s.missDelay) + 0.4;
  }

  // Fires one bullet. Returns {dp, dy} bullet offset from the view angles, in degrees, and the recoil part of it (punch).
  fire(now, body, view = null) {
    const d = this.def;
    const inacc = this.noSpread ? 0 : this.inaccuracy(body, view); // noSpread: recoil only (Burst control)
    // while the trigger is held, a shot belongs to its exact time in the cadence, not to the tick or frame handling it
    const late = now - this.nextFire, at = late > 0 && late < 0.04 ? this.nextFire : now;
    const punch = this.aimPunch.at(at);
    // FX_CalculateSpread: inaccuracy disk + intrinsic spread disk, summed as vectors on the view plane
    const r1 = Math.random() * inacc, t1 = Math.random() * Math.PI * 2;
    const r2 = this.noSpread ? 0 : Math.random() * d.spread / 1000, t2 = Math.random() * Math.PI * 2;
    const sx = Math.cos(t1) * r1 + Math.cos(t2) * r2;
    const sy = Math.sin(t1) * r1 + Math.sin(t2) * r2;
    const out = {
      dp: punch.p + Math.atan(sy) * RAD2DEG,
      dy: punch.y + Math.atan(sx) * RAD2DEG,
      punch,
      inacc,
      index: this.recoilIdx,
    };
    // kick with the table entry at the integer part of the continuous recoil index, so a shot after a partial pause
    // resumes from the decayed position and a full pause restarts at 1
    const table = recoilTable(d);
    this.aimPunch.kick(at, table[Math.floor(this.recoilTime + 1e-9) % table.length]);
    this.updatePunch(now);
    this.recoilTime += 1;
    this.recoilIdx = Math.floor(this.recoilTime + 1e-9);

    this.penalty += d.inacc.fire;
    this.ammo--;
    this.lastShot = now;
    // keep exact cadence while holding the trigger, otherwise start counting from now
    this.nextFire = (now - this.nextFire <= d.fireInterval) ? this.nextFire + d.fireInterval : now + d.fireInterval;
    return out;
  }
}

// CS2 CCSPlayerPawn::ApplyArmorDamageCalculation (server.dll, hit_registration_damage.cpp):
//   distanceDamage is the damage after distance falloff and wall penetration, before hitgroup scaling.
//   hitgroup multipliers: head hsMult (4.0 in VData, Deagle 3.9), stomach 1.25, legs 0.75, chest/arms/neck 1.0.
//   IsArmored: armor > 0 and (head/neck need helmet; chest/stomach/arms use kevlar; legs never).
//   Armored: health damage = scaled * (m_flArmorRatio * 0.5), armor cost = max(1, (scaled - new) * 0.5);
//   if armor cost exceeds remaining armor, remaining armor is consumed and the rest overflows into health.
//   Final health and armor loss are truncated to int32_t.
export function evaluateDamage(def, group, distanceDamage, armorValue = 0, helmet = false) {
  let mult = 1;
  if (group === 'head') mult = def.hsMult;
  else if (group === 'stomach') mult = 1.25;
  else if (group === 'legs') mult = 0.75;
  const scaled = distanceDamage * mult;
  const protectedHit = armorValue > 0 && ((group === 'head' || group === 'neck') ? !!helmet : group !== 'legs');
  let healthFloat = scaled, armorFloat = 0;
  if (protectedHit && scaled > 0) {
    const newDmg = scaled * def.armorPen;
    let aDmg = (scaled - newDmg) * 0.5;
    if (aDmg > 0 && aDmg < 1) aDmg = 1;
    if (aDmg > armorValue) {
      aDmg = armorValue;
      healthFloat = scaled - aDmg / 0.5;
    } else {
      healthFloat = newDmg;
    }
    armorFloat = aDmg;
  }
  return {
    healthLost: Math.max(0, Math.trunc(healthFloat)),
    armorLost: Math.max(0, Math.trunc(armorFloat)),
    scaledDamage: scaled,
    distanceDamage,
    protectedHit,
    wasArmored: armorValue > 0,
  };
}

// Backwards-compatible helper for offline models / callers with booleans: returns health damage only.
export function computeDamage(def, group, dist, armored, helmet, base = def.damage) {
  const distanceDamage = base * Math.pow(def.rangeMod, dist / 500);
  return evaluateDamage(def, group, distanceDamage, armored ? 100 : 0, helmet).healthLost;
}

// Apply a hit to a target object with {health, armor, helmet}; mutates health/armor and returns the breakdown.
export function applyDamageToTarget(target, def, group, distanceDamage) {
  const res = evaluateDamage(def, group, distanceDamage, target.armor || 0, target.helmet);
  target.armor = Math.max(0, (target.armor || 0) - res.armorLost);
  target.health = Math.max(0, (target.health || 0) - res.healthLost);
  return res;
}

// CS:GO / CS2 aim punch when shot (CCSPlayer::TraceAttack), in degrees of pitch kick:
//   chest / stomach  no armour: 0.1 × pre-armour damage, kevlar (armor > 0): 0.005 × pre-armour damage, clamp 4°
//   head  no helmet: 0.5 × headshot damage, clamp 12°;  with a helmet: none
//   arms / legs / neck: none
export function flinchPunch(def, group, dist, armored, helmet, base = def.damage, distanceDamage = null) {
  const dmg = distanceDamage !== null ? distanceDamage : base * Math.pow(def.rangeMod, dist / 500);
  if (group === 'head') {
    if (helmet) return 0;
    return Math.min(AIM_PUNCH.head * dmg * def.hsMult, AIM_PUNCH.headMax);
  }
  if (group !== 'chest' && group !== 'stomach') return 0;
  if (group === 'stomach') return Math.min((armored ? AIM_PUNCH.bodyArmored : AIM_PUNCH.body) * dmg * 1.25, AIM_PUNCH.bodyMax);
  return Math.min((armored ? AIM_PUNCH.bodyArmored : AIM_PUNCH.body) * dmg, AIM_PUNCH.bodyMax);
}

// add the kick to a victim's decaying aim punch (target.aimPunch, degrees), clamped like the raw aim punch angle
export function addFlinch(target, def, group, dist, armored, helmet, base = def.damage, distanceDamage = null) {
  const v = flinchPunch(def, group, dist, armored, helmet, base, distanceDamage);
  if (!v) return;
  const max = group === 'head' ? AIM_PUNCH.headMax : AIM_PUNCH.bodyMax;
  target.aimPunch = Math.min(max, (target.aimPunch || 0) + v);
}

// How long after a single shot this weapon is back to first-shot accuracy, standing still: the firing penalty has
// decayed to within 10% of what one shot adds, and the aim punch to under 0.05°. That's the ideal tap interval
// (AK-47 ≈ 0.37 s, M4A4 ≈ 0.34 s, Desert Eagle ≈ 0.81 s). Measured by stepping the real weapon model, cached.
const tapCache = new Map();
export function tapReset(def) {
  if (tapCache.has(def.id)) return tapCache.get(def.id);
  let t = def.fireInterval;
  if (!def.melee) {
    const w = new WeaponState(def), body = { onGround: true, crouched: false, speed2d: 0, vel: { y: 0 } }, dt = 1 / 256;
    w.update(dt, 0, body); w.fire(0, body);
    for (t = dt; t < 3; t += dt) {
      w.update(dt, t, body);
      if (w.penalty - def.inacc.stand <= def.inacc.fire * 0.1 && Math.hypot(w.punch.p, w.punch.y) < 0.05) break;
    }
    t = Math.max(t, def.fireInterval);
  }
  tapCache.set(def.id, t);
  return t;
}
