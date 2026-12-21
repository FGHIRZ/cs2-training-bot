# Bot

Each module does one job, so you can change how the bot aims without touching how it moves, and so on.

| File | Job |
|---|---|
| `index.js` | `Bot`: owns the state (body, weapon, hitboxes) and runs one tick: perception → reaction → movement → targeting → aim → fire |
| `perception.js` | Can I see the target (on my screen, not behind a wall)? Short memory of where its head/chest were (for tracking delay), a 0..1 **movement complexity** score, and **movement prediction** |
| `targeting.js` | Head or body, from the target's movement complexity |
| `aim.js` | The **aim spring** that moves the crosshair, plus the one-off flick misjudgement |
| `spray.js` | The bot's **learned version of the recoil pattern**, which it pulls against |
| `movement.js` | Where to walk: peek / hold / jiggle / strafe dummy, and fight movement (ADAD strafing, counter-strafing) |
| `view.js` | Looks only: CS2 agent skin (skinned mesh driven by `src/agents.js`; capsule body until the assets are loaded or without them), the AK-47 / M4A4 skin for its weapon on the `wpn` bone (`src/weapons.js`; box gun fallback), hit flash, spectator x-ray and aim line |
| `knowledge.js` | The **threat map**: where the bot believes the enemy is, and where to pre-aim from that |
| `behaviors/` | Site-round plans: `hold.js` (defend), `clear.js` (clear and rush), `site.js` (what a site looks like to them) |

Skill parameters live in `BOT_PRESETS` in `src/config.js`. Every slider in the menu's Custom bot is one of them.

## One tick

1. **Perception.** Records the target's head/chest/velocity. It sees the target only inside its view, the same as a player's screen in CS2 at 16:9 (106° wide, 74° tall, from where it looks, pitch included), plus line of sight to its head, its chest or the end of a limb (upper arms, hands, upper legs, ankles). That's the **exposure lead**: a shoulder shows before the eyes can see, so whoever is nearer the corner is seen first (docs/GAME_THEORY.md law 2). With several enemies it picks the visible one closest to its crosshair; it never reacts to one it can't see.
   **Movement prediction** (`predict`, drawn in Aim calibration, used by the aim, step 5): from the last moment it saw the target (as old as its tracking delay), it plays the movement forward with the velocity it saw plus the acceleration it saw over the 0.1 s before (fading out over 0.15 s, so a stop it saw starting finishes), capped at running speed, with gravity in the air. It gives where the head is now and in 0.1 / 0.2 / 0.3 s.
2. **Reaction.** On first sight it waits `reactionMs ± reactionJitterMs` before acting. At that moment it also rolls its intent for the fight (head with probability `headPreference`, else chest).
3. **Movement.** `moveIntent`, then physics. The role's movement (peek, hold, jiggle) applies until the bot has reacted to an enemy; then it switches to fight movement until it loses track of it.
4. **Targeting.** Head if it intends the head and the target's movement complexity is under `complexityTolerance`, otherwise chest. Hysteresis is ±0.08.
5. **Aim.** The point it wants to aim at: the target part as seen `trackDelayMs` ago, moved `anticipation` (0..1) of the way to its movement prediction for *now + the motor's own lag* (`motorLag` in `aim.js`: how far a settled crosshair trails a steady mover, about 50 ms for Hard). So a bot that trusts its prediction makes up for both its delay and its hand trailing behind. Easy (0) aims where it saw the target. Then:
   - plus the motor's movement error (drawn when the wanted point jumps, corrected over `errorTau`);
   - minus the recoil as the bot remembers it (`spray.js`).

   The spring pulls the crosshair there.
   **It aims at what it can see** (`visiblePart`): if the head or chest it wants is behind cover (no line of sight as it saw it), it aims at the nearest visible part instead: chest → stomach → shoulders → head → pelvis → shins → feet (from the head: chest first). It keeps that part while it stays visible, so the aim doesn't flicker. Against the old aim (shooting the wall in front of a hidden chest) it wins 58% (300 corridor duels, Hard vs Hard).
6. **Fire.** It shoots when the crosshair is within the target part's angular size of where the bot *believes* it should aim, and the bot is slow enough to be accurate. A burst already under way may finish; a new tap or burst always waits until it is accurate again, and a bot that is mid-burst when a fight starts finishes it before stepping out (in 300 duels: no shots on the move outside run-and-gun styles; your demos had 38 in 263). Its beliefs can be wrong (flick error, wrong spray model), and that's where misses come from. Once a burst has started it keeps the trigger down unless it's clearly off target.
   **How it fires depends on range** (picked when it starts shooting; `FIRE_RANGE` in `config.js`):

   | Range | Mode | What it does |
   |---|---|---|
   | over 30 m | tap | one shot, then waits for the weapon to be back to first-shot accuracy (`tapReset` in `weapon.js`: AK-47 0.37 s, M4A4 0.34 s, Desert Eagle 0.81 s), off by `tapTimingErr` (random each tap: Pro ±4%, Hard ±10%, Medium ±20%, Easy ±35%; kept between 60% and 200% of the reset, so a tap never turns into a burst). Early = a less accurate shot, late = slower |
   | 15–30 m | burst | `burstMin`..`burstMax` shots, then a 0.22–0.42 s pause |
   | under 15 m | spray | holds until it's clearly off target, the target dies or the magazine is empty |

   A burst or spray it lets go of (no shot for 1.5 fire intervals) is over: the next shot decides again from the range then.

   **Doctrine fights** (`combat.doc`, below) never wait for the full accuracy reset. Far: single shots about 150 ms apart. Mid: bursts of 2–3 with about 250 ms between them. Close: spray, as above. This is the measured fastest kill (research/RESULTS.md §2–3).

## Movement complexity (perception.js)

This scores what's happened over the last 1.2 s, as seen from the bot. Only sideways motion counts, because that's what aim has to follow.

| Event | Adds |
|---|---|
| In the air now | 1 |
| Landed in the last 0.6 s | 0.6 |
| Each sideways direction reversal (above 40 u/s) | 0.28 |
| Each crouch toggle | 0.2 |

The total is clamped to 1 and smoothed with a 0.15 s time constant. A target standing still or running in a straight line stays near 0. An A-D jiggle, jump or crouch spam quickly goes above 0.6.

## Aim spring (aim.js)

The aim motor (`aim.js`). The bot decides where it **wants** to aim: the enemy's head or chest as it perceives it (`trackDelayMs` old, moved toward its movement prediction by `anticipation`), plus the recoil it expects; or its pre-aim spot. The motor gets the crosshair there like a hand:

- **Movements and error.** When the wanted point jumps by more than 1° in a tick (first sight, new target, new pre-aim angle), a new movement starts and its endpoint is misjudged: a random error with a standard deviation of `aimErrorPct` × the size of the movement (vertical 60%). The bot fires when the crosshair reaches the point it *believes* in, so an uncorrected error is a miss. The error is corrected over `errorTau`.
- **Fast and rough far, slow and precise close.** A spring pulls the crosshair (`accel = w²·(target − aim) − c·velocity`). Its stiffness is `aimFreq` far away and `aimFreqNear` within `aimNearDeg`, blended up to 4 × `aimNearDeg`. The braking `c` stays the far spring's, so close in the motion is over-damped: it creeps onto the point instead of swinging past. `aimDamping` below 1 lets the fast phase overshoot. Turn speed is capped at 2000 °/s; the spring runs at 256 Hz.
- **Always some randomness.** Hand jitter of `aimNoiseDeg` (a wandering offset, time constant 0.12 s, 30% while idle), plus a share that grows with the crosshair's speed (`aimErrorPct` × 1% of the speed in °/s).

Measured with `bot/aimtest.js` (motor only, no delay; median time to stay within 1° of a 30° flick / tracking error on a strafing target at 1000 u): easy 840 ms / 1.2°, medium 270 ms / 0.8°, hard 110 ms / 0.6°, pro 95 ms / 0.4°. Pro stays within 0.25° after 200 ms; hard is still off by about 0.25° (its jitter).

Tuning per level: delay = `reactionMs` + `trackDelayMs`; error = `aimErrorPct`, `errorTau`, `aimNoiseDeg`; speed = `aimFreq`, `aimFreqNear`, `aimNearDeg`, `aimDamping`.

## Spray model (spray.js)

Each bot carries its own version of the pattern:

- `sprayShape`: blends a rough gist (key points every 8 bullets, joined by straight lines) with the exact pattern.
- `sprayScaleErr`: over/under-pull. It's a fixed habit per bot (horizontal 1.5× bigger) plus about half as much random change per spray.
- `sprayNoiseDeg`: half of it is a fixed per-bullet habit (the same mistakes every spray); the rest is fresh noise each spray. Both grow over the spray.
- `sprayLag`: how many bullets behind the real recoil it pulls.

A bot's random habits are drawn once when the bot is created, so it keeps its "personality" across rounds. Test at 600 units, full sprays at a still chest, hits for bullets 16–30: easy ~32%, medium ~43%, hard ~75%, pro ~84%.

## Fight movement (movement.js)

When a fight starts, the bot picks a **fight style** for the range it's at. The ranges are the same as for firing (`FIRE_RANGE`), so movement matches how it shoots. `combatStrafe` is the chance it picks one of the moving styles over the stiller one.

| Range | Moving styles | Still style |
|---|---|---|
| close (under 15 m, sprays) | **sweep**: runs sideways and shoots while running, inaccurate but close · **crouch-walk around**: crouches and walks around the enemy while spraying | **crouch and spray**: stops, crouches, empties the magazine |
| mid (15–30 m, bursts) | **ADAD, burst at each stop** · **side step, crouch burst**: one step to the side, stop, crouch, burst; if the enemy is still alive it stands and ADADs back the other way | side step, crouch burst |
| long (over 30 m, taps) | **small ADAD**: short steps, a tap at each stop | **crouch and tap** |

**Threat** (`bot.threat`, `index.js`): how much the enemy is aiming at the bot, 0 to 1. It is 1 when the enemy's crosshair is on its body and 0 beyond about 6 body widths (or when the enemy can't see it). The bot reads it with its own tracking delay.
- **Step length:** ADAD steps get shorter the more it's aimed at (×1.2 at no threat down to ×0.4 at full threat).
- **Dodge:** when the enemy's aim gets on it (threat over 0.6) while it's stopped to shoot, it dodges, but only once it has at least one bullet off: it always tries to keep its shot. Half the time it crouches and keeps shooting; half the time it moves off and drops the rest of the burst.

Spectate → Watch → **Corridor duel** puts two bots behind cover walls in a 25 m-wide corridor (`lane` map) at a chosen range: one peeks, the other holds or peeks too (main.js `startLaneRound`). The panel shows each bot's role, attention, style and threat live, plus a win-rate table per style.

### Never hold in the open
A bot about to hold an angle checks its spot: is there cover a step away (a spot within 64 u its angle can't see)? If not, it walks to the nearest spot within 320 u that still sees its angle and has cover a step away, and holds from there (`movement.js` `cornerSpot`; results are cached per spot). This applies to duel-setup and corridor holders (role `hold`) and to site-round holds (`behaviors/hold.js`, state "moving to a corner"). After a fight or after hiding, a holder walks back to that spot.

### Fight, hide or dodge
When a fight starts (the bot has just reacted to an enemy), it estimates who lands the kill first (`movement.js` `decide`):

- **Kill time:** for each side, a flick from where its crosshair is to the target (longer for a bigger angle, faster with a faster aim spring). It adds about 120 ms to stop first if it's moving too fast to be accurate. It adds about 100 ms for a few more bullets, unless the crosshair is already on the head (one tap).
- **Inputs:** its own time uses its crosshair-to-the-enemy's-head angle. The enemy's uses the enemy's crosshair-to-my-chest angle, read from its model; it assumes the enemy aims as fast as it does.
- **Error:** its read is off by up to about ±60 ms, less for a better bot (`preaimErrorDeg`).
- **Ahead, or within 40 ms:** it fights. A holder with its crosshair well placed usually is.
- **Behind:** it hides at the nearest spot it can reach in about 0.6 s where the enemy can't see its head or chest (`findCover`, rings 32 u apart), without shooting. If it is still seen after 1.2 s, it fights it out.
- **Behind with no cover in reach:** it dodges, with a moving fight style that changes direction at once.

A bot caught walking in the open with its crosshair elsewhere usually hides or dodges. A wide peek throws the holder's crosshair off, so the holder is the one at a disadvantage.

### The doctrine (`doctrine`, docs/GAME_THEORY.md)
`doctrine` is the chance (each fight, and each corridor round) that the bot plays by the measured game style. Presets: Easy 15%, Medium 50%, Hard 85%, Pro 100%. A doctrine fight:

- **Commits.** Behind in the race, it hides only if cover is one step away (64 u). Otherwise it fights it out: no long run to cover, no dodge. Turning away mid-race lost 18 points in the lab.
- **Fights with the equilibrium style.** From 10 m out it uses side step, stop, crouch-burst, reverse. Closer, it mixes side step 58%, crouch-walk around 31% and crouch on contact 11%.
- **Fires by range** as above.

In the corridor duel a doctrine round also changes how it holds and peeks (see the main README).

### Attention (before it sees anyone)
A bot can't aim at an enemy it doesn't see. On spawn it holds an angle: the spot its setup gives it (`lookAt`) or one of its watch spots (`watch`, where an enemy could show up), never the enemy itself. Only three things move its crosshair before it sees someone (`index.js` `notice` / `attend`):

| Cause | What happens | Direction error | Distance error |
|---|---|---|---|
| Sweep | with several watch spots, it holds one for 1.2–4 s, then sweeps to another | the round's pre-aim error | — |
| Shot at | a bullet hits it or passes within 80 u: it turns to the shooter (main.js `shotNoise`) | 4° | 15% |
| Gunshot heard | any enemy shot within 3000 u | 7° | 25% |
| Footsteps heard | an enemy running (over 55% of its weapon's max speed; walking is silent) within 1100 u | 12° | 30% |

- **Errors:** the errors are scaled by `preaimErrorDeg` / 3, so weaker bots guess worse.
- **Reaction:** it turns after a reaction time, 1.3× longer for a noise than for a bullet.
- **Priority:** a louder cause (shot > gunshot > steps) isn't overridden by a quieter one for 0.8 s.
- **After turning:** it keeps its crosshair there for 3.5 s (2 s for steps), with no sweeping, and site-round behaviours don't move it. Then it goes back to its angle, or sweeps on.

The rest of this section describes how ADAD works:

- **Strafing:** it runs sideways relative to the enemy and reverses after a random leg time. Leg times are log-uniform between `strafeMinMs` and `strafeMaxMs`: mostly short, sometimes long, so the rhythm can't be read.
- **When it shoots:** each reversal passes through a moment slow enough to be accurate. That's when the fire check lets a shot out, so the bot shoots at the stop of a strafe.
- **Mid-burst:** a bot with `counterStrafe` stops until the burst is done, then resumes. One without it keeps moving and sprays inaccurately.
- **Limits:** it reverses early before a wall or a drop bigger than a step, and when it gets `strafeRange` units from where the fight started. Boxed in on both sides, it stands.

Measured over 3-minute bot-vs-bot runs:

| | Easy | Pro |
|---|---|---|
| Median leg | ~380 ms | ~210 ms |
| Time moving during fights | ~35–40% | ~40–50% |
| Average speed when firing | ~41–54 u/s | ~32–36 u/s |

The AK is accurate below 73 u/s. No bot fell off a ledge.

## Ideas for next steps

- **Reaction:** log-normal reaction times; slower when the enemy appears far from the crosshair; sound cues that trigger a pre-aim.
- **Movement:** wide swings, shoulder peeks to bait, imperfect counter-strafe timing, crouch spraying, re-peek or fall back after taking damage, strafing toward cover rather than randomly.
- **Decisions:** reload behind cover, give up a fight, per-bot personality (aggressive / passive).


## Site rounds: threat map and behaviours

**Threat map (`knowledge.js`).** A probability over the map's spots (64-unit lattice).

- **Before contact, the defender** expects the attacker along the routes in. Each route carries a bump that moves at running pace. A route whose current front it sees empty loses most of its weight.
- **The attacker** expects the defender on good hold spots, weighted by their geometric score.
- **With `metaKnowledge`**, both blend in how often the other side made each choice in the learned meta. That's the counter-play: a popular spot gets pre-aimed.
- **Clearing.** Every 0.1 s, spots in line of sight and inside the field of view (±50°, up to 2200 u) lose 85% of their mass.
- **Spreading.** After a contact the mass spreads to walkable neighbours over time.
- **Sounds.** Gunshots (3000 u) and running footsteps (above 150 u/s, 1100 u) collapse the map toward the sound.
- **Teams.** Sounds come from every enemy. With more than one enemy alive, a sighting or a noise keeps 40–60% of the old belief instead of wiping it, because the others are still somewhere. Teammates' sightings arrive as callouts: a contact blurred over 96 u that keeps half the old belief.

**Crosshair placement (`aimSpot`).**
- **Hidden threat** flows breadth-first over walkable neighbours to the nearest visible spot that borders it, losing 7% per hop.
- **Unchecked threat:** threat on visible spots the bot hasn't looked at counts directly, ×1.5.
- **Aim:** the best spot, at head height. This is "aim where they'll appear".

**Hold (`behaviors/hold.js`).**
- **Getting there:** run to the spot, then stand still.
- **Crosshair:** on the best pre-aim spot. Every 2.5–6 s there's a 45% chance it checks the second-best angle (more than 300 u from the first) for about a second.
- **Falling back:** after a fight below `fallbackHp`, run to the nearest spot within 800 u that the enemy (as believed) can't see, then pick a new spot it doesn't see.

**Clear / rush (`behaviors/clear.js`).**
- **Route:** spawn → entry → plant spot.
- **Danger cost (clear only):** 900 × the believed threat that can see each node, so it prefers covered approaches.
- **Slicing the pie (clear only):** every 0.2 s it compares what it sees now with what it would see 128 u ahead. If that would reveal more than 6% of the threat, it's at a corner. It stops for 0.2–0.55 s with the crosshair on where the threat would appear, then edges out at walking pace. With chance `peekStyle` it swings wide at full speed instead.
- **Memory of what it has cleared:** every spot the bot has had in view is stamped with the time (`know.seenAt`): that's its map of cleared ground. Threat seeps back into it from places it hasn't seen, so ground left behind slowly becomes worth re-checking.
- **Peek points and sweeping (clear only):** the peek points are the visible spots that hidden threat would come out of (`aimSpot`). When the crosshair sits on one for `sweepDwell` seconds with nothing there, it is marked checked and scores 10% for a moment, recovering over 4 s, so the crosshair moves to the next angle and later comes back to angles left open.
  - **At a chokepoint** (the entry from the site analysis, or the end of a corner that revealed more than 18% of the threat), it shift-walks and sweeps angle after angle, for up to about `sweepTime` seconds or until the angles left are under 30% of the first. Then it re-plans its route with the updated threat map (never more than 1.5× the shortest way: avoiding danger must not turn into a detour).
  - **While walking** it holds the main angle and moves on only if another angle is at least half as dangerous (and after 2.5× `sweepDwell`), so it doesn't flick around.
  - **Measured** (hard vs hard, about 600 clear rounds each, Quarry): crosshair error at first sight median 13.3° vs 16.2° without sweeping. T saw first in 25% of contacts vs 20%. T win 47.9% vs 45.8% (within noise). A first version that swept everywhere checked 32 angles a round and made aim worse (21°).
  - **K overlay:** green = ground seen empty recently, cyan = checked angles, magenta = where the crosshair is going.
- **Pace:** between corners, `clearPace` sets the speed between the CS2 walk speed (`maxSpeed × 0.52`) and a run. Rush runs the shortest route at full speed and never stops.

**Learned meta (`src/meta/learner.js`).**
- **Arms:**
  - per site, about 30 hold spots spread over the site, plus one control spot (inside the site, sees no entry);
  - per site, every entry × clear/rush.
- **Learning:** win/loss counts decay ×0.998 per round (memory of about 500 rounds), and picks use Thompson sampling.
- **Results so far** (1500 hard-bot rounds on A):
  - the control spot came out strong (about 65%): a blind corner is an off-angle in a 1v1, because the attacker walks in and is seen first at close range;
  - spots on the raised platform by catwalk and near the back of the site led (about 70%);
  - the open spots in front of the entries trailed (25–35%).
- **Repeatability:** a second 1500-round run from scratch agreed on 3 of the top 5 spots, including the control corner. Spot win rates correlated at 0.53 between the runs. Attack plans (40–47%) were within noise. Single duels are noisy, so give it a few thousand rounds before trusting a ranking.
- **Algorithm check:** on a synthetic test (31 arms, one at 25%, one at 65%), it picked the bad arm half as often as uniform and the good arm 4× as often after 1500 rounds.
