# Duel lab: experiment log

Evidence behind `docs/GAME_THEORY.md`. Two kinds of experiments:

- **Offline models** (`research/*.mjs`, run with `node --experimental-default-type=module research/<file>.mjs`): the game's own weapon code (CS2 inaccuracy, spread, recoil, damage) with an idealised shooter.
- **Simulated duels** (`src/lab/duellab.js`, in the page): two Hard bots (AK-47 unless stated) on the corridor map, one wall, everything else controlled. Win rates are the share of decided rounds, with a 95% margin of about ±4–5 points at n = 400–500.

Unless stated, "peeker" = A, "holder" = B, and the holder's crosshair is on the point where the peeker first appears (the edge), at head height. "Exposure lead on" = a bot counts as seen when *any* hitbox capsule end is visible (shoulder, gun arm), not just its head or chest centre (`bot.lab.seeAny`).

---

## 1. Per-bullet accuracy (offline, `bullets.mjs`)

Chance that bullet k of a burst hits the head, still shooter, perfect aim and perfect recoil control (only CS2 inaccuracy and spread):

| | bullet 1 | 2 | 3 | 4 | 5 |
|---|---|---|---|---|---|
| AK, 20 m, standing | 85% | 52% | 43% | 38% | 34% |
| AK, 20 m, crouched | 100% | 65% | 53% | 47% | 43% |
| AK, 30 m, standing | 56% | 35% | 28% | 25% | 23% |
| AK, 30 m, crouched | 75% | 43% | 36% | 31% | 29% |
| M4A4, 30 m, standing | 74% | 42% | 34% | 29% | 26% |

- The AK's first bullet is not perfect past ~15 m (standing inaccuracy 6.4 mrad is a disk of 7.6 u at 30 m, the head is 4.3 u).
- **Crouching is worth about +20 points of first-bullet head chance at 20–40 m.**
- Bullets 2 and 3 keep about 60% and 45% of the first bullet's chance; after that, recoil control decides (with 80% control, bullet 4 is down to a few % at 20 m+).

## 2. Best burst (offline, `burst.mjs`)

P(kill within 0.6 s / 1.2 s), aiming at the head, aim noise 0.15° (good) or 0.35° (average), 80% recoil control:

| AK-47 | best | full-reset tap (1 shot / 370 ms) | spray |
|---|---|---|---|
| 15 m, 0.15° | 3 × / 250 ms: 100/100 | 96/100 | 98/98 |
| 22 m, 0.15° | 2 × / 370 ms: 92/97 | 82/95 | 82/82 |
| 30 m, 0.15° | 2 × / 370 ms: 76/88 | 59/82 | 62/62 |
| 40 m, 0.15° | 2 × / 250 ms: 53/74 | 40/63 | 43/43 |
| 22 m, 0.35° | 2 × / 250 ms: 63/84 | 42/66 | 55/55 |
| 30 m, 0.35° | 3 × / 250 ms: 42/58 | 24/42 | 35/35 |

M4A4 (2 head hits needed): a full-reset tap is far worse still (30 m, 0.15°: 33/76 against 63–67 for 1 shot / 150 ms or 2 × / 150 ms).

**A full-reset tap is never the fastest kill.** Waiting for first-shot accuracy costs more time than the accuracy gains.

## 3. Fire mode in the simulation (`duellab`, both still, both 4° off, both aim at the head)

A's win rate with each fire mode against the same opponent using 2-round bursts / 250 ms:

| | tap 370 ms | single / 150 ms | 2 × / 250 | 3 × / 250 | 5 × / 300 | spray |
|---|---|---|---|---|---|---|
| 12 m | **16** | 36 | 52 | 54 | 53 | **56** |
| 22 m | 33 | 49 | **54** | 48 | 44 | 47 |
| 32 m | 40 | **55** | 49 | 50 | 43 | 38 |
| 45 m | 45 | **57** | 52 | 48 | 38 | 29 |

Confirms the offline model: spray close, 2–3-round bursts mid, quick single shots (~150 ms apart) far. The full-reset tap loses everywhere.

## 4. Crosshair placement (open field, both see each other at once, 400 trials a cell)

A's win rate when A's crosshair is e° off the enemy's head and B's is exactly on it:

| e | 0° | 1° | 2° | 4° | 8° | 15° | 30° | 60° |
|---|---|---|---|---|---|---|---|---|
| 10 m, both still | 55 | 24 | 2 | 0 | 2 | 4 | 3 | 1 |
| 25 m, both still | 51 | 15 | 14 | 14 | 14 | 11 | 10 | 8 |
| 10 m, fight movement | 54 | 23 | 10 | 10 | 12 | 11 | 9 | 12 |

**Placement is close to binary:** on the head, or not. 2° off and 30° off lose about equally; what costs is having to correct at all.

Exchange rate (15 m, still): A on target with a slower reaction against B 3–30° off with 250 ms: A still wins 94% at +50 ms, 88% at +100 ms, 55–72% at +200 ms. **An exact placement is worth about 200 ms of reaction time.**

Skill presets, moving fight, 15 m: Medium vs Hard (both on target) 19.5%; Medium on target vs Pro 2° off 39%, vs Pro 5° off 35.5%.

## 5. Head or body (open field, both 4° off)

Win rate of a body-aimer against a head-aimer:

| | 8 m | 20 m | 35 m |
|---|---|---|---|
| AK, both still | 0 | 24 | 28 |
| AK, both fight-moving | 52 | 44 | 36 |
| M4A4, both still | 1 | 27 | 30 |
| M4A4, both fight-moving | **65** | 47 | 32 |

Head wins against still targets at every range. Up close against a moving target, body is equal (AK) or better (M4: two head hits needed).

## 6. Fight movement (open field, both 4° off): payoff matrix and equilibrium

Row style's win rate against column style (row order = column order):

20 m: standStill, crouchTap, adad, sideCrouch, adadSmall, crouchCircle, sweep

```
standStill    50 38 41 39 42 68 59
crouchTap     62 50 41 38 47 66 58
adad          59 59 50 49 58 75 62
sideCrouch    61 62 51 50 60 73 64
adadSmall     58 53 42 40 50 74 56
crouchCircle  32 34 25 27 26 50 37
sweep         41 42 38 36 44 64 50
```

| | equilibrium mix |
|---|---|
| 8 m | sideCrouch 58%, crouchCircle 31%, crouchTap 11% |
| 20 m | sideCrouch 100% (adad within 1–2 points) |
| 35 m | sideCrouch 100% (adad within 1–2 points) |

- **Crouching at the moment of contact** (crouchTap, crouchSpray) beats a standing opponent 88% at 8 m and 70% at 20 m; **being crouched already** (crouchStill) only 55% and 52%. The gain comes from the head *moving* after the enemy started aiming at it.
- Standing still is never in the equilibrium. Running and gunning (sweep, crouchCircle) loses at 20 m+.

## 7. Corner peeks (`corner()`: wall 240 u wide, holder at distance R behind it and 0.35·R to the side, peeker r behind the wall)

### 7.1 Exposure lead (peeker win %, holder saw first by … ms)

| | tight walk, r 50 | tight walk, r 300 | tight run, r 50 | tight run, r 300 | wide, r 50 | wide, r 300 |
|---|---|---|---|---|---|---|
| R 200, head/chest only | 82 | 80 | 67 | 77 | 32 | 60 |
| R 200, exposure lead on | 51 (−111 ms) | 59 (peeker first) | 47 (−66) | 67 (−6) | 40 (−61) | 50 (peeker first) |
| R 600, exposure lead on | 45 (−116) | 43 (−82) | 46 (−68) | 50 (−54) | 34 (−83) | 46 (−57) |
| R 1100, exposure lead on | 44 (−127) | 49 (−94) | 46 (−80) | 49 (−58) | 36 (−76) | 40 (−64) |

- With exposure lead, the holder sees a walking peeker ~110–127 ms first and a running one ~60–80 ms first: **the lead scales with 1 / speed**, as predicted.
- When the holder is closer to the corner than the peeker (R 200, r 300), **the peeker sees first**, as predicted.
- Without exposure lead (the bots' current perception) the peeker is favoured by up to 30 points. With it the duel is close to even.

### 7.2 The peeker's information (R 600, r 150, exposure lead on)

| peeker's crosshair vs the holder's real spot | 0° | 3° | 8° | 20° |
|---|---|---|---|---|
| tight run | 49 | 29 | 24 | 23 |
| tight walk | 45 | 33 | 29 | 30 |

Knowing the exact spot is worth ~20 points. Again binary: 3° off is almost as bad as 20°.

### 7.3 The holder's lead (holder aims L units past the edge, along the peeker's path; peeker 3° off)

| L | 0 | 40 | 90 | 160 |
|---|---|---|---|---|
| tight run | 31.5 | **10.3** | 34 | 37 |
| tight walk | 35.5 | 33 | 43 | 40 |
| wide | 23 | **16** | 18 | 24 |

**Aim where the peeker will be when you can shoot** (its stop point / its position after your reaction), not where it appears.

### 7.4 Other corner results (R 600, r 150, peeker 3° off, peeker win %)

- **Wide swing** length 100 / 180 / 330 u: 23 / 22 / 24 (lead 0), 17 / 19 / 23 (lead 90). At 15 m a wide swing loses. At 5 m (R 200, r 300) it is even (50–60).
- **Hearing on** (holder turns to running footsteps): tight run 29.7 (deaf: 31.5). Little effect here.
- **Holder pre-crouched:** 29.4 / 43.5 (standing: 31.5 / 35.5). No gain.
- **Pre-fire / primed reaction** (peeker reaction 60 ms instead of 250): 0° off 52 → 58; 3° off **31 → 57**.
- **Run-and-gun peek** (no counter-strafe): R 200: 49 → 57; R 600: 29 → 31.5.
- **Leaving when behind** (holder leads, peeker 8° off): the bots' fight / hide / dodge decision wins 8% (90% losses); always fighting wins 19%. Turning away gives the enemy free time.

### 7.5 Two edges (holder centred, peeker comes out of a random side)

| | tight run | tight walk |
|---|---|---|
| holder commits to one edge (no lead) | 37 | 35 |
| holder splits the middle | 33 | 37 |
| holder commits, lead 40 | **25** | 36.5 |
| holder splits the middle, lead 40 | 31 | 36 |

Committing to one edge is slightly better against fast peeks once the lead is right. Splitting is no better than committing.

### 7.6 Bait and re-peek (holder centred, splits the middle)

| | peeker win % |
|---|---|
| no jiggle, peek the same edge | 38.7 |
| no jiggle, peek the other edge | 31 |
| jiggle right, then peek the same edge | 41.7 |
| jiggle right, then peek wide | 40.6 |
| jiggle right, then peek the **other** edge | **46.8** |

A jiggle moves the holder's crosshair to where it saw you. Coming out somewhere else is worth +16 points.

## 8. The doctrine against the current bots (randomized corner duels, 800 a cell, exposure lead on)

Holder 5–30 m behind the wall, peeker 1–9 m behind it. The peeker pre-aims the "standard" spot with Hard's placement error (±2.5°).

- **Doctrine peeker:** peeks from deep, running; runs and guns when closer than 10 m. Fights with the measured equilibrium style and the fire mode by range, always head, never hides.
- **Doctrine holder:** takes an off-angle (120 u wider than the standard spot), leads 40 u, and uses the same fight doctrine.

| | peeker wins | holder wins | draws |
|---|---|---|---|
| default vs default | 35.8 | 55.1 | 9.1 |
| doctrine peeker vs default holder | **65.4** | 32.3 | 2.4 |
| default peeker vs doctrine holder (exact aim) | 18.6 | **75.3** | 6.1 |
| doctrine vs doctrine (holder exact aim) | 24.3 | 74.9 | 0.9 |

Ablation (holder with normal aim error): see section 9.

## 9. Ablation (holder with normal aim error, 800 duels a cell)

| | peeker wins | holder wins | draws |
|---|---|---|---|
| all default | 37.9 | 53.1 | 9 |
| peeker: deep + running peek (run and gun under 10 m) | 44.6 | 40.6 | 14.8 |
| peeker: fight doctrine | 58.8 | 40.4 | 0.9 |
| peeker: full doctrine | **66.4** | 32 | 1.6 |
| holder: off-angle | 30.8 | 58.3 | 11 |
| holder: lead 40 | 33.3 | 58.4 | 8.4 |
| holder: fight doctrine | 33.5 | 63.4 | 3.1 |
| holder: full doctrine | 25 | **70.5** | 4.5 |
| both full doctrine | 49.9 | 49.4 | 0.8 |

Played in both roles, the doctrine wins **68.5%** of its duels against the current bots (they win 28.5%, the rest are draws). Doctrine against doctrine is even: with good play neither role is favoured.

Fight doctrine, one part at a time (peeker side, default holder; default = 37.9):

| part | peeker wins |
|---|---|
| never hide mid-fight | **55.6** |
| fight style (forces fight + side step / crouch) | 54.4 |
| fire mode by range | 40.5 |
| always head | 36.4 (bots already go for the head 85% of the time) |

The bots' "hide when behind" decision is the largest single loss: turning away mid-race costs about 18 points.

## 10. Primed peeker against the doctrine (both full doctrine)

| peeker reaction (holder 250 ms) | 250 | 210 | 170 |
|---|---|---|---|
| peeker wins | 51 | 49.8 | 50.3 |

Against an off-angle and a leading crosshair, a faster (primed) reaction buys the peeker nothing: it still has to correct its aim. Against a holder on the standard spot it is worth a lot (section 7.4: 31 → 57).

## 11. The doctrine in the game (corridor duel, spectate, Hard vs Hard, 300 rounds a cell)

Implemented as the `doctrine` skill setting (fights: `movement.js` `decide` / `doctrineStyle`, `index.js` fire schedule; perception: exposure lead for every bot; corridor approaches: `main.js` `laneSetUp`).

| | blue (M4A4) wins | orange (AK-47) wins | draws |
|---|---|---|---|
| old vs old | 142 | 152 | 6 |
| doctrine (blue) vs old | **171** | 126 | 3 |
| old vs doctrine (orange) | 102 | **191** | 7 |
| doctrine vs doctrine | 150 | 149 | 1 |

The doctrine side gains 9 points as blue and 13.5 as orange. Over both sides it wins **61%** of decided rounds against the old style.

By approach (600 rounds, doctrine vs old):

| doctrine | win % | old | win % |
|---|---|---|---|
| holds deep | 74 | holds deep | 45 |
| holds an off-angle | 75 | tight peek (walking) | 27 |
| tight peek (running, from deep) | 66 | wide peek | 32 |
| wide peek (walls < 9 m) | 65 (n = 20) | slow clear | 36 |
| bait, then the other side | 55 | fast clear | 21 |
| fast clear | 56 | | |


## 12. Your demos (77 duel rounds on Basin, Hard / Pro, 2026-12-17)

`node research/demo_report.mjs` on research/demos/2026-12-17-22-27-27.

- **Result:** 57% (Hard 62%, Pro 53%). Bot jiggle-peeks 72%, bot peeks 63%, bot holds (you peek) 14%.
- **First damage decides:** hit first → 84% wins, hit first by the bot → 21%.
- **Crosshair placement** when the bot first showed: median 1.7° from its head (87% under 3°). First shot 340 ms after contact, against about 560–600 ms for the bot (220 ms reaction + aiming + stopping). You fired first in 89%.
- **The bot was moving when it appeared** in rounds you won when it peeked you (215 u/s at contact). In those you lost, it was standing and you walked into it (150 u/s).
- **Your fight:** strafing (6.9 A/D changes/s, still 26%), shooting at a median 38 u/s after counter-strafing (87%), bursts of 1–3 (92%). Crouched 34% of the fight in wins, 15% in losses. Hit rate: 23% bullet 1, 16% bullets 2–3, 7% bullets 4–6.
- **Peeking a holder** (2 wins in 14): the bot saw you first in every round. You ran out from next to the wall, crosshair 3.6° off (14–17° on Gate), never crouched; first shot 515 ms vs its 500 ms.
- **Bot flaws found and fixed:**
  - it aimed at a hidden chest or head: 2% hits when it saw 4 or fewer of your 19 hitboxes, 36% with 15 or more;
  - 38 of 263 shots were fired on the move (8% hits): new taps/bursts while still recovering from the last one's recoil, and bursts carried into the first side step.
  - After the fixes: aim at the visible part beats the old aim 173–127 (58%, 300 corridor duels, Hard), and 0 moving shots outside run-and-gun.
