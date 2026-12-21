// CS2 server-side bullet penetration (server.dll EvaluateSurfacePenetration / EvaluateBulletPenetration,
// reconstructed in cs2-reverse game/server/bullet_penetration.cpp).
//
// A bullet moves through alternating air and solid intervals. Air intervals apply distance falloff:
//   D = D * rangeModifier ^ (distance / 500)
// A solid interval of thickness T and surface (penMod, dmgMod) loses:
//   penModInv = 1 / penMod
//   lostDist  = T^2 * penModInv / 24
//   lostEntry = max(0, (3 / penPower) * 1.25) * (penModInv * 3) + dmgMod * D
//   D -= lostDist + lostEntry
// If the remaining damage is < 1 HP, the bullet stops at the entry face.
import { PENETRATION } from './config.js';

export const MATERIAL_BY_KIND = {
  cover: 'wood',      // crates / wooden cover
  wall: 'concrete',
  floor: 'concrete',
  plat: 'concrete',
  spray: 'concrete',
};

export function surfaceFor(materialName) {
  return PENETRATION.surfaces[materialName] || PENETRATION.surfaces.concrete;
}

export function materialForKind(kind) {
  return MATERIAL_BY_KIND[kind] || 'concrete';
}

// Returns { damage, stopped, lost, thickness, ... } after passing through one same-material solid interval.
export function penetrateSurface(currentDamage, thickness, penPower, surfaceName) {
  const surf = surfaceFor(surfaceName);
  const penMod = surf.penMod, dmgMod = surf.dmgMod;
  if (!(penMod > 0) || penMod < 0.1) {
    return { damage: 0, stopped: true, lost: currentDamage, penMod, dmgMod };
  }
  const penModInv = Math.max(0, 1 / penMod);
  const lostDistance = (thickness * thickness * penModInv) / 24;
  const penPowerTerm = Math.max(0, (3 / Math.max(1e-6, penPower)) * 1.25);
  const lostEntry = penPowerTerm * (penModInv * 3) + dmgMod * currentDamage;
  const totalLost = lostDistance + lostEntry;
  if (totalLost >= currentDamage || (currentDamage - totalLost) < 1.0) {
    return { damage: 0, stopped: true, lost: currentDamage, penMod, dmgMod };
  }
  return {
    damage: currentDamage - totalLost,
    stopped: false,
    lost: totalLost,
    thickness,
    penMod,
    dmgMod,
    lostDistance,
    lostEntry,
  };
}
