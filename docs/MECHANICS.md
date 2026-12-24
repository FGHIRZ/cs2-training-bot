# Game mechanics and bot logic

A reference of everything the simulation does, written to be discussed and changed. Each section says what happens, with the numbers, and where it lives in the code. Section 11 lists known problems and open questions.

Units: 1 unit (u) ≈ 1 inch, 39.37 u = 1 m. The simulation runs at 64 ticks per second.

---

## 1. Movement (player and bots alike)

One `Body` (`src/physics.js`) for everyone, Source-style.

- **Speeds:** run = the weapon's max speed (AK-47 215, M4A4 225, Desert Eagle 230, knife 250 u/s). Walk (Shift) ×0.52. Crouch ×0.34; walking while crouched doesn't slow you further.
- **Physics:** friction 5.2, stop speed 80, acceleration 5.5 (on `max(250, wish speed)`), air acceleration 12 with a 30 u/s cap (air strafing), gravity 800, jump impulse 302, step height 18.
- **Hull:** radius 16, height 72 standing / 54 crouched. Eye height 64 / 46.
- **Crouching:** a full crouch or stand-up takes 0.2 s. A hidden crouch stamina slows crouch spam: each change costs 0.12 of a 0–1 stamina that refills at 0.3/s. Above 0.6 stamina it's free; below that each change gets slower, down to ×0.25 speed at empty.
- **Tagging (slowed when hit):** a hit multiplies your speed and caps your top speed: head, chest, stomach ×0.75, arms ×0.85, legs ×0.6. The cap recovers linearly over 0.6 s. These numbers are my approximations.
- **"Accurate" speed:** below 34% of the weapon's max speed (AK 73 u/s).

## 2. Weapons (`src/weapon.js`, `WEAPONS` / `RECOIL` in `src/config.js`)

Stats are read from CS2's game data (AK-47, M4A4, Desert Eagle, knife).

- **Inaccuracy:** an accuracy penalty sits at the stance baseline (stand / crouch / in the air) and decays toward it with the recovery time. Each shot adds `inaccFire`; landing adds `inaccLand`. On top of it:
  - **movement:** none below 34% of max speed, full at 95%, linear in between; flatter curve when crouched;
  - **air:** depends on vertical speed.
- **Spread:** two random disks (inaccuracy and the weapon's own spread) added together.
- **Optional cheat-gated inaccuracy (off by default in CS2 matchmaking):** strafing acceleration direction term (`sv_strafing_inaccuracy_enabled false`, bias 0.5, scale 0.1) and per-tick turning inaccuracy (`sv_turning_inaccuracy_enabled false`, angle_min 4°, decay 0.8) are implemented in `weapon.js` behind `RECOIL.strafeEnabled` / `RECOIL.turningEnabled`. With defaults off they do nothing; enabling them activates the exact CS2 code paths.
- **Wall penetration (`src/ballistics.js`, `Game.traceShot`):** bullets travel through air and solid intervals; air applies distance falloff, solids lose `T²/(24·penMod) + penPowerLoss + dmgMod·D` (wood/cardboard penMod 3, plastic 2, concrete/metal 1, glass/dmgMod 0.05), stop below 1 HP, 4-wall budget, 3000 u max penetration travel. Each map box has a material (`cover` wood, walls/floors/platforms/spray concrete).
- **Recoil (`src/recoil.js`):** each weapon's CS2 seed generates a fixed table of kicks; each shot pushes the aim, which then moves and decays. This reproduces the sprays measured in pro demos (AK-47, M4A4: about 0.04° on average; no demo data for the Deagle). The view follows 45% of it, bullets follow all of it.
  - **Recoil index:** +1 per shot. After a pause longer than 1.1 × the fire interval it decays ×10^(−2·dt) and snaps to 0 below 0.1. So a 5-bullet burst has fully reset after about 0.5 s, a full spray after about 0.9 s.
  - **Aim punch** decays at 8/s exponentially plus 18°/s linearly, its velocity at 4.5/s, all the time (also between the shots of a spray). After a full spray it takes about 0.5 s to settle.
- **Tap reset** (`tapReset`): the time until a weapon is back to first-shot accuracy after one shot. AK-47 0.37 s, M4A4 0.34 s, Desert Eagle 0.81 s. Bots time their taps on it.
- **Damage:** base × rangeMod^(distance / 500), then wall penetration losses. Head ×4 (Deagle ×3.9), stomach ×1.25, legs ×0.75, chest/arms/neck ×1. Kevlar covers chest/stomach/arms; head and neck require a helmet; legs are never protected. Armored hits multiply damage by the armour penetration (AK 0.775, M4 0.7), cost `max(1, (scaled − new) × 0.5)` armour durability, overflow into health when armour runs out, and truncate final health/armour loss to integers (same as `ApplyArmorDamageCalculation`).
  - The AK kills with one headshot through a helmet; the M4A4 doesn't.
  - In site rounds each T has a helmet only 30% of the time, to balance the sides.
- **Flinch (aim punch when hit):** chest or stomach hit, no kevlar: 0.1° per point of damage (max 4°). With kevlar: 20× less. Headshot without a helmet: 0.5° per point (max 12°); with a helmet: none. It fades in about 0.2 s.
- **Knife:** slash (48 u reach) 40 / 25 follow-up / 90 backstab; stab (32 u) 65 / 180 backstab.

## 3. Hitboxes (`src/hitboxes.js`)

CS2's 19 capsules (head, neck, chest, stomach, arms, legs), posed by CS2's rifle animations (idle, walk, run, crouch, jump, 4 directions). The upper body tilts with the aim pitch: 45% in the spine, the rest in the head and arms (an approximation).

## 4. Game modes

- **Duel:** you against one bot on a duel setup (Yard, Quarry, Basin). The bot either peeks your spot from a hidden one, holds while you peek, or jiggle-peeks. 1.2 s freeze, 40 s round limit.
- **Spectate:**
  - **Duel setups:** two bots on the same setups, taking turns peeking.
  - **Corridor duel:** section 8.
  - **Site rounds:** 1v1 to 5v5 bomb plant on Basin or Quarry, section 9.
  - **Aim calibration:** one still bot shooting 10 targets.
- **Full drill, Sensitivity finder:** aim training (`src/fulldrill.js`, `src/senscal.js`); their bots move by their own rules (`drillMove`).
- **Online:** multiplayer, no bots.

---

## 5. The bot: one tick (`src/bot/index.js`)

Every tick, in order:

1. **Pick a target** (team modes): the visible enemy closest to its crosshair. A new target restarts the reaction.
2. **Perception:** can it see the target? It records the target's body points (head, chest, etc.) for delayed aiming and prediction.
3. **Reaction:** on first sight, it waits its reaction time before doing anything about it.
4. **Attention** (when it sees no one): what moves its crosshair (section 6.2).
5. **Movement:** its role's movement (peek, hold, clear…) until it has reacted to an enemy. Then fight movement, which starts with a fight / hide / dodge decision (section 7).
6. **Aim:** where it wants to aim (the enemy as it perceives it, or its pre-aim spot), and the aim "hand" that gets the crosshair there.
7. **Fire:** shoots when the crosshair is where it believes it should be and it's steady enough. It taps, bursts or sprays depending on range.

## 6. Seeing and noticing

### 6.1 Vision (`perception.js`)
- **What it can see:** an enemy is seen only if its head or chest is on the bot's "screen" (the CS2 16:9 view: 106° wide, 74° tall, around where it looks) **and** in line of sight (not behind a wall).
- **Not cheating:** it never reacts to, aims at or shoots an enemy it can't see.
- **Losing sight:** the fight ends 0.35 s after it stops seeing the enemy. Its crosshair stays where the enemy disappeared.

### 6.2 Attention: what moves the crosshair before it sees anyone (`notice` / `attend`)
On spawn the bot holds an angle: the spot its setup gives it, or one of its **watch spots** (where an enemy could show up). This is map knowledge, never where the enemy actually is. Only three things move its crosshair:

| Cause | What it does | Direction error | Distance error |
|---|---|---|---|
| Sweep | with several watch spots, holds one 1.2–4 s, then sweeps to another | its pre-aim error | — |
| Shot at | a bullet hits it or passes within 80 u: turns to the shooter | 4° | 15% |
| Gunshot heard | any enemy shot within 3000 u (76 m) | 7° | 25% |
| Footsteps heard | an enemy running (over 55% of max speed) within 1100 u (28 m); walking is silent | 12° | 30% |

- **Errors** scale with `preaimErrorDeg` / 3: weaker bots guess worse.
- **Turn time:** it turns after its reaction time, ×1.3 for a noise.
- **Priority:** shot > gunshot > steps. A quieter cause can't override a louder one within 0.8 s.
- **After turning:** it keeps its crosshair there 3.5 s (2 s for steps), then goes back to its angle or sweeps on.

*Site rounds also have a threat map (section 9) that reacts to the same sounds.*

### 6.3 Reaction
- **Reaction time:** `reactionMs ± reactionJitterMs` (normal noise, at least 80 ms) after first sight.
- **Head or body:** at that moment it rolls its intent for the fight: head with probability `headPreference`, otherwise chest.

### 6.4 Threat: "how much am I aimed at"
- **Scale:** 0–1. It is 1 when the enemy's crosshair is on the bot's body and falls to 0 at about 6 body widths away (or when it can't see the enemy).
- **Lag:** it's read through the bot's own tracking delay.
- **Used for:** the length of ADAD steps, and dodging (section 7.3).

## 7. Fighting

### 7.1 Fight, hide or dodge (`movement.js` `decide`)
Decided once, when the bot starts a fight: who lands the kill first?

- **Its own time:** a flick from its crosshair to the enemy's head, `0.06 + 0.045·log2(1 + angle°) × 5/aimFreq` s. Add 0.12 s if it must stop first (moving too fast, and it counter-strafes). Add 0.1 s unless its crosshair is already on the head.
- **The enemy's time:** the same, from the enemy's crosshair to the bot's chest (read from the enemy's model; it assumes the enemy aims as fast as it does), plus the enemy's stop and bullets.
- **Error:** its read is off by about ±60 ms (less for better bots).
- **Ahead, or within 40 ms → fight.**
- **Behind → hide:** run to the nearest spot it can reach in about 0.6 s where the enemy can't see its head or chest (`findCover`), without shooting. If it's still seen after 1.2 s, it fights it out.
- **Behind, no cover → dodge:** a moving fight style that changes direction at once.

### 7.2 Fight styles by range (`fightMove`)
The style is picked by range when the fight starts; `combatStrafe` is the chance of a moving style.

| Range | Moving styles | Still style |
|---|---|---|
| Close, under 15 m | sweep (runs sideways and shoots while running) · crouch-walk around the enemy while spraying | crouch and spray (empties the magazine) |
| Mid, 15–30 m | ADAD with a burst at each stop · side step, crouch burst, then ADAD back the other way | side step, crouch burst |
| Long, over 30 m | small ADAD, a tap at each stop | crouch and tap |

- **ADAD:**
  - **Steps:** sideways relative to the enemy, with random leg lengths (log-uniform between `strafeMinMs` and `strafeMaxMs`), shortened by threat (×1.2 at none down to ×0.4 at full).
  - **When it shoots:** it fires at the stops, when it's slow enough to be accurate.
  - **Mid-burst:** with `counterStrafe` it stops until the burst is done.
  - **Limits:** it reverses before walls and drops, and within `strafeRange` of where the fight began.
- **Run-and-gun styles** (sweep, crouch-walk around) shoot while moving, inaccurate or not.

### 7.3 Dodge
While stopped to shoot, if threat goes over 0.6 and it has fired at least one bullet (it keeps its shot), it dodges once. Half the time it crouches and keeps shooting; half the time it moves off and drops the rest of the burst.

### 7.4 Head or body (`targeting.js`)
- **Movement complexity:** a 0–1 score over the last 1.2 s of how unpredictable the target is:
  - in the air: 1;
  - just landed: 0.6;
  - +0.28 per sideways reversal;
  - +0.2 per crouch toggle.
- **Choice:** it aims at the head if its intent is head and complexity is under `complexityTolerance` (±0.08 hysteresis), otherwise at the chest.

### 7.5 Aim (`aim.js`, `perception.js`)
- **Where it wants to aim:** the target part as it saw it `trackDelayMs` ago. That point is moved `anticipation` (0–1) of the way toward its **movement prediction** for when its hand gets there.
  - The prediction replays the seen velocity and acceleration, capped at running speed, with gravity.
- **Recoil:** it subtracts the recoil it expects (its own learned spray, 7.6).
- **The hand (aim spring):** a spring pulls the crosshair toward the wanted point.
  - **Speed:** stiff far away (`aimFreq`), softer close in (`aimFreqNear` within `aimNearDeg`), so it flicks fast and settles slowly. `aimDamping` below 1 overshoots.
  - **Motor error:** each new movement (a jump of over 1° in the wanted point) ends off by `aimErrorPct` × its size. The error is corrected over `errorTau`.
  - **Hand jitter:** `aimNoiseDeg`, growing with crosshair speed.
- **Where misses come from:** it fires when the crosshair reaches where it *believes* it should be. Misses come from the motor error, the delay, a wrong prediction and its imperfect spray model.

### 7.6 Spray model (`spray.js`)
Each bot has its own version of the recoil pattern:
- **Shape:** `sprayShape`, from a rough gist to the exact pattern.
- **Pull strength:** `sprayScaleErr`, over- or under-pulling (a fixed habit plus per-spray variation).
- **Per-bullet error:** `sprayNoiseDeg` (half fixed habit, half fresh).
- **Lag:** `sprayLag`, pulling that many bullets late.

These habits are drawn once per bot, so it keeps its "personality".

### 7.7 Firing (`FIRE_RANGE` in `config.js`)
- **Gate:** it shoots when:
  - the crosshair is within the target's angular size of where it believes it should be (about 1.6 × the head or chest half-size, plus 0.25°; ×3 + 1.5° once a spray has started);
  - it's steady: accurate speed, or a run-and-gun style, or mid-spray, or it doesn't counter-strafe;
  - it's not hiding.
- **Mode, picked by range when it starts shooting:**

| Range | Mode | Details |
|---|---|---|
| over 30 m | tap | one shot, then waits for the tap reset, off by `tapTimingErr` (Pro ±4% … Easy ±35%), kept between 60% and 200% of the reset |
| 15–30 m | burst | `burstMin`–`burstMax` shots, then a 0.22–0.42 s pause |
| under 15 m | spray | until clearly off target, the target dies or the magazine is empty |

- **Re-deciding:** a burst it lets go of (no shot for 1.5 fire intervals) is over; the next one decides again for the range then. If the target gets past 30 m mid-burst, it switches to taps.

## 8. Positioning (outside fights)

### 8.1 Roles (`movement.js` `moveIntent`)
- **hold:** stand on its spot. After a fight or after hiding it walks back to it.
- **peek:** walk a path from a hidden spot to a peek spot, slowing over the last 40 u (unless it's a wide peek). It pauses 1.5 s after losing an enemy.
- **jiggle:** go back and forth between the last two path points.
- **clear:** walk a path whose stops wait a set time.
- **strafe:** the moving targets of Aim calibration.

### 8.2 Never hold in the open (`cornerSpot`)
- **The check:** about to hold, a bot checks for cover a step away (a spot within 64 u its angle can't see).
- **If there is none:** it moves to the nearest spot within 320 u that still sees its angle and has cover a step away.
- **Applies to:** duel and corridor holders, and site-round holds. **Reported not working yet** (section 11).

### 8.3 Corridor duel (`main.js` `startLaneRound`, `lane` map)
- **Map:** a corridor 25 m wide and 80 m long.
- **Each round:**
  - two cover walls (one per bot, 240 u wide) are placed a chosen range apart;
  - up to two crates stand in the open between them (only with over about 12 m between the walls);
  - setups where the bots could see each other at the start are rolled again.
- **Each bot picks an approach:**

| Approach | What it does |
|---|---|
| holds deep (1/3) | 170–290 u behind its wall, just past one edge, crosshair on the enemy wall's edges. Far from the corner = it sees a peeker before much of itself shows |
| tight peek (1/6) | from deep behind its wall, shift-walks (silent) just past the edge and stops |
| wide peek (1/6) | hugs its wall's edge, then runs 210–310 u past it without slowing, away from the holder's pre-aim |
| slow clear (1/6) | shift-walks crate to crate, waiting 1–1.5 s behind each, then swings wide around the enemy's wall |
| fast clear (1/6) | the same route, running, no stops |

- **Re-peeks:** a peeker that finds nobody peeks the other side; after 3 empty peeks it goes and clears.
- **Both holding:** the first to run out of patience (2–7 s) peeks.

## 9. Site rounds (team play)

### 9.1 Rules
- **Sides:** Ts (orange, AK-47) attack, CTs (blue, M4A4) defend.
- **Plant:** any T staying 3 s in the site without being shot or fighting.
- **After the plant:** Ts hold around the site; a CT must stay 5 s on the bomb before 30 s run out.
- **Round end:** a side dies, the defuse or explosion, or 75 s without a plant.

### 9.2 Threat map (`knowledge.js`)
Each bot keeps a probability of where the enemy is, over spots 64 u apart.
- **Before contact:**
  - defenders expect attackers moving along the entry routes at running pace;
  - attackers expect defenders on good hold spots;
  - with `metaKnowledge`, both add how often the other side used each choice (counter-play).
- **Clearing:** spots it looks at lose 85% every 0.1 s. Mass spreads back over time from unseen places.
- **Contacts:** sightings, gunshots, footsteps and teammates' callouts pull the map toward them. With several enemies alive, part of the old belief is kept.
- **Crosshair placement (`aimSpot`):** aim at the visible spot that hidden threat would come out of, at head height.

### 9.3 Behaviours (`behaviors/`)
- **Hold:**
  - **Getting there:** go to its spot (picked by the learner), then stand.
  - **Crosshair:** on the best pre-aim spot, now and then checking the second-best.
  - **Falling back:** hurt below `fallbackHp` after a fight, it retreats to a hidden spot, then holds somewhere else.
- **Clear:**
  - **Route:** avoids threat (danger cost), at most 1.5× the shortest way.
  - **Corners:** at a corner that would reveal over 6% of the threat, it stops 0.2–0.55 s pre-aiming, then edges out at walking pace (or swings wide with chance `peekStyle`).
  - **Chokepoints:** it sweeps angle after angle (each held `sweepDwell` s), for up to `sweepTime` s.
  - **Pace:** set by `clearPace`.
- **Rush:** shortest route, full speed, no stops.

### 9.4 Learned meta (`src/meta/learner.js`)
- **Arms:** about 30 hold spots per site, plus every entry × clear/rush.
- **Scoring:** win/loss counts fade ×0.998 per round; picks use Thompson sampling.
- **Meta lab:** runs many rounds headless to learn which spots and plans win.

## 10. Skill presets (`BOT_PRESETS`)

| | Easy | Medium | Hard | Pro |
|---|---|---|---|---|
| Reaction (ms) | 480 ± 90 | 330 ± 60 | 250 ± 40 | 195 ± 30 |
| Goes for the head | 40% | 65% | 85% | 95% |
| Tracking delay (ms) | 220 | 160 | 110 | 80 |
| Prediction trust | 0 | 0.3 | 0.55 | 0.75 |
| Aim speed far / near (Hz) | 3.5 / 2.7 | 5 / 3.9 | 6.5 / 5.2 | 8 / 6.6 |
| Aim error per movement | 13% | 8% | 5% | 3% |
| Hand jitter | 0.8° | 0.45° | 0.25° | 0.12° |
| Pre-aim error | 9° | 5° | 2.5° | 1.2° |
| Counter-strafes | no | yes | yes | yes |
| Moving fight style | 35% | 60% | 80% | 90% |
| Burst (mid range) | 3–7 | 2–5 | 2–4 | 2–4 |
| Tap timing error | ±35% | ±20% | ±10% | ±4% |
| Falls back below HP | — | 25 | 40 | 50 |

---

## 11. Known problems and open questions

- **Never hold in the open:** reported not working in practice; to investigate.
- **Fights are very short at Hard** (about 0.5–1 s), so fight styles barely have time to matter.
- **Side imbalance in the corridor:** the AK side wins more (one-tap headshot through a helmet); win rates per approach mix in the weapon.
- **Hiding is frequent:** about 45% of fight starts in the corridor. The "who kills first" estimate may be too pessimistic, or too simple.
- **No peeker's advantage from latency:** the simulation has no network delay; the peeker's edge only comes from the holder reacting to a moving target and from a wide peek throwing off its crosshair.
- **Two hearing systems:** duel attention (6.2) and the site threat map (9.2) both handle sounds, separately.
- **Holding far from the corner** is only done in the corridor (deep holds). Duel setups and site spots don't account for it yet.
- **No reloading decisions, no utility (grenades), no economy.**
