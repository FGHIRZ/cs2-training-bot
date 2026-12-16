// Global tuning. Units are Source-style "units" (1 unit ≈ 1 inch, ~39.37 units per metre).
// Weapon stats come from CS2's game data (see WEAPONS); movement constants are CS2's default cvars.
// Rifle recoil patterns are published measurements (see below); punch decay and bot presets are hand-tuned.

export const TICK = 64;
export const DT = 1 / TICK;
export const UNITS_PER_M = 39.37;
export const YAW_DEG_PER_COUNT = 0.022; // same m_yaw as CS, so your in-game sensitivity transfers

export const MOVE = {
  gravity: 800,
  jumpImpulse: 301.993,
  friction: 5.2,
  stopSpeed: 80,
  accelerate: 5.5,
  airAccelerate: 12,
  airCap: 30,
  walkScale: 0.52,
  crouchScale: 0.34,
  stepHeight: 18,
  hullRadius: 16,
  standHeight: 72,
  crouchHeight: 54,
  standEye: 64,
  crouchEye: 46,
  // Crouch stamina (hidden, like CS2's crouch spam slowdown). A full crouch or stand-up takes duckTime s. Every change
  // of crouch (pressing or releasing) uses duckCost of a 0..1 stamina that refills at duckRegen per second. Above
  // duckFree there's no slowdown, so a few dodges are free; below it each crouch / stand-up gets slower, down to
  // duckSlowest × the normal speed at empty. Spamming (several changes a second) drains it in about a second.
  // Hull, speed and accuracy count as crouched past half-way; eye height and the hitbox pose follow smoothly.
  // My own approximations, not values measured from CS2.
  // Tagging: getting shot slows you. A hit multiplies your current speed by tag[group] and caps your top speed the
  // same way; the cap recovers linearly to full over tagRecover s. Legs slow the most. My own approximations.
  tag: { head: 0.75, neck: 0.75, chest: 0.75, stomach: 0.75, arm: 0.85, legs: 0.6 }, tagRecover: 0.6,
  duckTime: 0.2, duckCost: 0.12, duckRegen: 0.3, duckFree: 0.6, duckSlowest: 0.25,
  accurateFraction: 0.34, // below 34% of weapon max speed you are "accurate" (same as RECOIL.lowSpeed)
};

// Recoil patterns are cumulative bullet offsets in degrees: [pitchUp, yawRight], relative to bullet 1.
// AK-47 and M4A4: published per-bullet kick from SamGu-NRX/cs2-stats (app/src/stats/recoil.ts, median of
// bullet direction minus view angle over 489 pro demos). Source convention is [pitch down, yaw]; pitch is negated
// here. Yaw is taken as positive = right (bullets 10-15 drift left, as the AK pattern does on a wall).
const AK47 = [
  [0, 0], [0.2099, -0.1085], [1.2721, 0.0015], [2.867, -0.1461], [4.6183, -0.1969], [6.2682, 0.4629],
  [7.7557, 0.8987], [8.8796, 1.6131], [9.7384, 0.797], [9.5332, -1.4883], [9.7462, -2.7133], [10.2799, -2.0815],
  [10.3725, -2.8549], [10.0297, -4.2203], [10.2341, -4.4578], [10.4595, -2.4663], [10.7903, -1.301], [11.117, -0.4705],
  [11.1476, 0.9157], [10.6732, 2.7721], [10.6912, 1.784], [10.8067, 1.9936], [11.0957, 1.6118], [11.3729, 1.1694],
  [11.2156, 2.1538], [11.2784, 2.5007], [11.4, 1.4536], [11.2392, -0.3641], [10.3777, -2.7356], [10.2889, -3.6459],
];
const M4A4 = [
  [0, 0], [0.1851, 0.0405], [0.7508, 0.0715], [1.6725, -0.2021], [2.8829, 0.0863], [4.182, -0.3115],
  [5.4531, -0.559], [6.3451, 0.267], [7.1325, 0.8445], [7.3182, 2.0508], [7.7721, 1.8038], [8.1681, 0.9001],
  [8.0898, -0.6863], [7.9227, -2.0785], [7.5548, -3.3838], [7.7893, -3.475], [8.193, -3.0585], [8.1168, -3.5703],
  [7.8757, -4.2866], [8.0516, -4.2239], [8.1954, -2.5088], [8.411, -1.7947], [8.4548, -0.4135], [8.6445, 0.1232],
  [8.8059, 0.7344], [8.9184, 0.2022], [9.0192, 0.4436], [9.1471, 0.646], [9.2594, 0.8237], [9.3296, 1.0656],
];
// Desert Eagle: no published per-bullet data; original approximation.
const PISTOL = [[0, 0], [2.3, 0.15], [4.2, -0.35], [5.8, 0.3], [7.0, -0.2], [7.9, 0.5], [8.6, -0.1]];

// Weapon stats below are extracted from CS2's scripts/weapons.vdata_c (pak01_dir.vpk), primary mode, current build.
// Inaccuracy / spread / recovery fields are ×1000 (the game stores tangent-unit radii: 1000 = 1 rad).
// Conversions: armorPen = m_flArmorRatio / 2, reloadTime = m_flDisallowAttackAfterReloadStartDuration,
// reserve = m_nPrimaryReserveAmmoMax clips × mag. `jump` is m_flInaccuracyJump (added to the standing baseline
// while airborne), `jumpInitial` / `jumpApex` are m_flInaccuracyJumpInitial / Apex, `land` is m_flInaccuracyLand.
// `recoil` holds m_flRecoilAngle/…Variance, m_flRecoilMagnitude/…Variance, m_nRecoilSeed (the engine generates its
// 64-shot recoil table from the seed; see RECOIL below).
// Only the per-bullet spray patterns are not from vdata: AK-47 and M4A4 are published measurements (median bullet
// offset minus view angle over pro demos, SamGu-NRX/cs2-stats recoil.ts), Desert Eagle is an approximation.
export const WEAPONS = {
  rifle: {
    id: 'rifle', name: 'AK-47', slot: 1, automatic: true,
    damage: 36, armorPen: 0.775, rangeMod: 0.98, hsMult: 4,
    fireInterval: 0.1, mag: 30, reserve: 90, reloadTime: 2.467, maxSpeed: 215,
    deployTime: 1.0, // m_flDeployDuration (draw_ak viewmodel clip)
    spread: 0.6,
    inacc: { stand: 6.41, crouch: 4.81, move: 175.06, fire: 7.8, jump: 140.76, jumpInitial: 100.94, jumpApex: 0, land: 0.242, ladder: 140, reload: 0 },
    recovery: { stand: 0.368, crouch: 0.305257, standFinal: 0.506, crouchFinal: 0.419728, transition: [2, 5] },
    recoil: { angleVar: 70, magnitude: 30, magnitudeVar: 0, seed: 223 },
    pattern: AK47,
  },
  rifle2: {
    id: 'rifle2', name: 'M4A4', slot: 1, automatic: true,
    damage: 33, armorPen: 0.7, rangeMod: 0.97, hsMult: 4,
    fireInterval: 0.09, mag: 30, reserve: 120, reloadTime: 3.067, maxSpeed: 225,
    deployTime: 1.1333, // m_flDeployDuration (draw_m4a4 viewmodel clip)
    spread: 0.6,
    inacc: { stand: 4.9, crouch: 4.1, move: 137.88, fire: 7.0, jump: 97.27, jumpInitial: 94.41, jumpApex: 0, land: 0.192, ladder: 110.994, reload: 0 },
    recovery: { stand: 0.338941, crouch: 0.2421, standFinal: 0.466044, crouchFinal: 0.332888, transition: [2, 5] },
    recoil: { angleVar: 70, magnitude: 23, magnitudeVar: 0, seed: 38965 },
    pattern: M4A4,
  },
  pistol: {
    id: 'pistol', name: 'Desert Eagle', slot: 2, automatic: false,
    damage: 53, armorPen: 0.932, rangeMod: 0.85, hsMult: 3.9,
    fireInterval: 0.225, mag: 7, reserve: 21, reloadTime: 2.2, maxSpeed: 230,
    deployTime: 1.0, // m_flDeployDuration (draw_deagle viewmodel clip)
    spread: 2,
    inacc: { stand: 4.2, crouch: 2.18, move: 48.1, fire: 72.23, jump: 40.55, jumpInitial: 548.82, jumpApex: 331.55, land: 0.043, ladder: 152, reload: 0 },
    recovery: { stand: 0.8112, crouch: 0.449927, standFinal: 0.8112, crouchFinal: 0.449927, transition: [3, 10] },
    recoil: { angleVar: 60, magnitude: 48.2, magnitudeVar: 18, seed: 1454 },
    pattern: PISTOL,
  },
  // Default knife (weapon_knife in scripts/weapons.vdata_c): max speed 250, armorRatio 1.7 → armorPen 0.85,
  // headshot ×4 (m_nDamage 50 is unused: melee damage comes from CKnife::SwingOrStab, below). No range falloff
  // (the vdata's 0.99 modifier isn't used by CKnife).
  knife: {
    id: 'knife', name: 'Knife', slot: 3, melee: true, automatic: false,
    damage: 50, armorPen: 0.85, rangeMod: 1, hsMult: 4,
    fireInterval: 0.4, mag: 0, reserve: 0, reloadTime: 0, maxSpeed: 250, spread: 0,
    deployTime: 1.0, // m_flDeployDuration / draw_knife viewmodel clip length (attack blocked until drawn)
    inacc: { stand: 0, crouch: 0, move: 0, fire: 0, jump: 0, jumpInitial: 0, jumpApex: 0, land: 0, ladder: 0, reload: 0 },
    recovery: { stand: 1, crouch: 1, standFinal: 1, crouchFinal: 1, transition: [0, 0] },
    // CKnife::SwingOrStab (CS:GO / CS2):
    //   slash (Mouse1) 48 u reach: 40 front, 25 on a quick follow-up swing, 90 from behind;
    //   stab (Mouse2) 32 u reach: 65 front, 180 from behind;
    //   backstab when dot(victim forward, attacker→victim) > 0.475 (the victim faces away);
    //   next attack: slash 0.4 s miss / 0.5 s hit (the other button 0.5 s), stab 1.0 s miss / 1.1 s hit;
    //   a slash is a full-damage "first swing" again once 0.4 s have passed after the last slash's delay (0.8 / 0.9 s).
    melee: {
      backstabDot: 0.475,
      slash: { damage: 40, followUp: 25, backstab: 90, range: 48, missDelay: 0.4, hitDelay: 0.5 },
      stab: { damage: 65, backstab: 180, range: 32, missDelay: 1.0, hitDelay: 1.1 },
      otherDelay: 0.5,
    },
  },
};

// CS2 shooting mechanics constants (client.dll: C_CSWeaponBase::GetInaccuracy / UpdateAccuracyPenalty /
// GetRecoveryTime / FX_CalculateSpread; convar defaults).
export const RECOIL = {
  decayCoefficient: 2.0, // weapon_recoil_decay_coefficient: recoil index × exp(-2 ln10 dt) once firing pauses
  decayThreshold: 1.1,   // ...pause = more than cycleTime × 1.1 since the last shot (never while holding full-auto)
  cutoff: 0.1,           // recoil index snaps to 0 (pattern / recovery reset) at or below this
  decayExp: 8,           // weapon_recoil_decay2_exp: aim punch exponential decay (1/s)
  decayLin: 18,          // weapon_recoil_decay2_lin: aim punch linear decay (degrees/s)
  airRecovery: 4.0,      // recovery time ×4 while airborne
  lowSpeed: 0.34,        // movement inaccuracy starts above 0.34 × max speed (same as the crouch speed)
  highSpeed: 0.95,       // ...and maxes out at 0.95 × max speed
  crouchCurve: 0.25,     // movement inaccuracy curve while crouched: factor^0.25 (linear otherwise)
  airApexSpeed: 200,     // airborne vertical speed band: |vz| <= 200 → jumpApex
  airTerminalSpeed: 800, // ...blending linearly to jumpInitial at |vz| >= 800
  maxInaccuracy: 1.0,    // composite inaccuracy is clamped to 1 rad
};

// Incoming aim punch ("flinch") from CCSPlayer::TraceAttack (CS:GO / CS2) and view_punch_decay: a transient pitch
// kick that decays on its own and moves where bullets go (not the player's own mouse aim).
export const AIM_PUNCH = {
  body: 0.1,          // chest / stomach, no armour: 0.1° per point of pre-armour damage (AK-47: 3.6°)
  bodyArmored: 0.005, // ...with kevlar: 20× less (AK-47: 0.18°)
  bodyMax: 4,         // accumulated body punch is clamped to 4°
  head: 0.5,          // headshot without a helmet: 0.5° per point, clamped to 12°; a helmet cancels it
  headMax: 12,
  decay: 18,          // view_punch_decay: exp(-18 × dt) per second (gone in ~0.2 s)
};

// Hitgroups come from CS2's hitbox set: head, neck, chest, stomach, arm, legs. Head uses weapon.hsMult.
// Neck and arms are treated like chest (×1, covered by kevlar); CS2's exact neck/arm scaling isn't in the data files.
// Aim pitch on third-person hitboxes. CS2 tilts the upper body in code (CNmAimCSNode in the anim graph), so
// this is an approximation: `torso` of the pitch bends the spine above the pelvis, the rest turns the head and
// the arms, so head and gun end up following the full view pitch.
export const AIM_PITCH = { torso: 0.45 };

export const HITGROUP_MULT = { head: 1, neck: 1, chest: 1, arm: 1, stomach: 1.25, legs: 0.75 };

// Bot skill presets. Angles in degrees, times in seconds unless suffixed Ms. What each one does: src/bot/README.md.
//   reaction        reactionMs, reactionJitterMs
//   head or body    headPreference (chance to go for the head), complexityTolerance (how unpredictable the target can
//                   move before dropping to the body)
//   aim (aim.js)    delay: trackDelayMs (how old the information it aims at is), anticipation (0..1 lead)
//                   speed: aimFreq (Hz, far: fast flicks), aimFreqNear (Hz, within aimNearDeg: slow precise settle),
//                   aimDamping (<1 overshoots)
//                   error: aimErrorPct (a movement ends off by this share of its size), errorTau (time to correct
//                   it), aimNoiseDeg (hand jitter, always there; grows with crosshair speed)
//   spray           sprayShape (0 rough gist .. 1 exact), sprayScaleErr (over/under-pull), sprayNoiseDeg, sprayLag
//   fight movement  combatStrafe (chance to ADAD in a fight), strafeMinMs/strafeMaxMs (random leg length),
//                   strafeRange (how far from the fight's start spot), counterStrafe (stop to shoot accurately)
//   other           burstMin/Max, preaimErrorDeg (crosshair placement)
export const BOT_PRESETS = {
  easy: {
    reactionMs: 480, reactionJitterMs: 90, headPreference: 0.4, complexityTolerance: 0.2,
    aimFreq: 3.5, aimFreqNear: 2.7, aimNearDeg: 6, aimDamping: 0.5, trackDelayMs: 220, anticipation: 0, aimNoiseDeg: 0.8, aimErrorPct: 0.13, errorTau: 0.35,
    sprayShape: 0.1, sprayScaleErr: 0.35, sprayNoiseDeg: 0.9, sprayLag: 1.5,
    burstMin: 3, burstMax: 7, counterStrafe: false, preaimErrorDeg: 9,
    combatStrafe: 0.35, strafeMinMs: 250, strafeMaxMs: 700, strafeRange: 80,
    clearPace: 0.75, peekStyle: 0.6, fallbackHp: 0, metaKnowledge: 0, sweepDwell: 0.45, sweepTime: 1.2,
  },
  medium: {
    reactionMs: 330, reactionJitterMs: 60, headPreference: 0.65, complexityTolerance: 0.35,
    aimFreq: 5, aimFreqNear: 3.9, aimNearDeg: 5, aimDamping: 0.6, trackDelayMs: 160, anticipation: 0.3, aimNoiseDeg: 0.45, aimErrorPct: 0.08, errorTau: 0.25,
    sprayShape: 0.45, sprayScaleErr: 0.22, sprayNoiseDeg: 0.5, sprayLag: 1.0,
    burstMin: 1, burstMax: 5, counterStrafe: true, preaimErrorDeg: 5,
    combatStrafe: 0.6, strafeMinMs: 200, strafeMaxMs: 550, strafeRange: 100,
    clearPace: 0.55, peekStyle: 0.45, fallbackHp: 25, metaKnowledge: 0.3, sweepDwell: 0.32, sweepTime: 2,
  },
  hard: {
    reactionMs: 250, reactionJitterMs: 40, headPreference: 0.85, complexityTolerance: 0.5,
    aimFreq: 6.5, aimFreqNear: 5.2, aimNearDeg: 4, aimDamping: 0.7, trackDelayMs: 110, anticipation: 0.55, aimNoiseDeg: 0.25, aimErrorPct: 0.05, errorTau: 0.18,
    sprayShape: 0.75, sprayScaleErr: 0.12, sprayNoiseDeg: 0.3, sprayLag: 0.6,
    burstMin: 1, burstMax: 4, counterStrafe: true, preaimErrorDeg: 2.5,
    combatStrafe: 0.8, strafeMinMs: 160, strafeMaxMs: 450, strafeRange: 120,
    clearPace: 0.4, peekStyle: 0.35, fallbackHp: 40, metaKnowledge: 0.6, sweepDwell: 0.24, sweepTime: 2.6,
  },
  pro: {
    reactionMs: 195, reactionJitterMs: 30, headPreference: 0.95, complexityTolerance: 0.65,
    aimFreq: 8, aimFreqNear: 6.6, aimNearDeg: 3, aimDamping: 0.78, trackDelayMs: 80, anticipation: 0.75, aimNoiseDeg: 0.12, aimErrorPct: 0.03, errorTau: 0.12,
    sprayShape: 0.92, sprayScaleErr: 0.06, sprayNoiseDeg: 0.15, sprayLag: 0.3,
    burstMin: 1, burstMax: 3, counterStrafe: true, preaimErrorDeg: 1.2,
    combatStrafe: 0.9, strafeMinMs: 120, strafeMaxMs: 380, strafeRange: 140,
    clearPace: 0.35, peekStyle: 0.3, fallbackHp: 50, metaKnowledge: 0.9, sweepDwell: 0.18, sweepTime: 3,
  },
};

// Raw skill of the trained AIs (ai/): reaction, perception delay, aim motor and spray control. Values from the aim
// calibration tuned on 2026-12-09 (Easy as the base). The AI never changes these; it only decides how to move, which
// body part to aim at and when to pull the trigger.
export const AI_AIM = {
  ...BOT_PRESETS.easy,
  reactionMs: 190, reactionJitterMs: 20, headPreference: 1, complexityTolerance: 1,
  trackDelayMs: 70, anticipation: 0, aimFreq: 2.2, aimFreqNear: 2.2, aimNearDeg: 6.5, aimDamping: 0.5,
  aimErrorPct: 0.13, errorTau: 0.35, aimNoiseDeg: 0.8, preaimErrorDeg: 9,
  sprayShape: 0.7, sprayScaleErr: 0.21, sprayNoiseDeg: 0.1, sprayLag: 1.5, burstMin: 3, burstMax: 7,
};
// The scripted yardstick opponent: the same raw skill, with Hard's hand-made fight decisions (strafes 80% of
// fights, counter-strafes before shooting, short bursts).
export const AI_YARDSTICK = {
  ...AI_AIM,
  combatStrafe: 0.8, strafeMinMs: 160, strafeMaxMs: 450, strafeRange: 120, counterStrafe: true, burstMin: 1, burstMax: 4,
};

// Scripted training opponents (same raw skill, different hand-made styles), so the AI doesn't only learn to beat one:
//   yard    the yardstick above   stand   never strafes, counter-strafes and taps   strafe  always strafes, wide
//   adad    the simple one: strafe right, stop, one shot, strafe left, stop, one shot... (fixed legs, see fightMove)
export const AI_SCRIPTED = {
  yard: AI_YARDSTICK,
  stand: { ...AI_AIM, combatStrafe: 0, counterStrafe: true, burstMin: 1, burstMax: 3 },
  strafe: { ...AI_YARDSTICK, combatStrafe: 1, strafeMinMs: 120, strafeMaxMs: 320, strafeRange: 220 },
  adad: { ...AI_AIM, combatStrafe: 1, counterStrafe: true, adad: true, adadLegMs: 300, adadWaitMs: 500, burstMin: 1, burstMax: 1 },
};

export const DEFAULT_SETTINGS = {
  sens: 1.5,
  volume: 0.5,
  weapon: 'rifle',
  mode: 'duel',
  onlineName: '', // online play: the name friends see
  onlineMap: 'yard', // online play: the map when you host
  map: 'yard',
  setup: 'random',
  botRole: 'mix',
  botPreset: 'medium',
  specRounds: 'site', // spectate: 'duel' (duel setups), 'site' (site rounds), 'aim' (aim calibration), 'ai' (trained AI duel)
  specSite: 'random', // site rounds: 'A' | 'B' | 'random'
  specTeam: 3, // site rounds: bots per side (1-5)
  aiOpp: 'script', // AI duel spectate: the champion plays 'script' (scripted bot), 'self' or 'hof' (an older champion)
  specMap: 'basin', // site rounds: a map with sites (quarry: A and B, basin: one open site)
  specA: 'hard', // spectate mode: blue bot (M4A4) and orange bot (AK-47) skill presets ('custom' = specCustomA/B)
  specB: 'hard',
  specCustomA: { ...BOT_PRESETS.hard },
  specCustomB: { ...BOT_PRESETS.hard },
  bot: { ...BOT_PRESETS.medium },
  showSpeed: true,
  showTracers: true,
  showPattern: true,
  crosshair: { size: 5, gap: 2, thickness: 1.5, color: '#4cff6a', dot: false, outline: true },
};
