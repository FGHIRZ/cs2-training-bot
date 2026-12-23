# Duel Trainer (Three.js)

Browser-based aim and movement trainer that mimics tactical-shooter mechanics: Source-style movement, counter-strafing, spray patterns, first-shot accuracy, and tunable bots.

## Run

```
python serve.py
```
Then open http://localhost:8124 and click **Play**. Mouse capture uses raw input when the browser supports it, so your in-game sensitivity carries over 1:1 (yaw 0.022).

**Ctrl+W:** crouching with Ctrl while moving forward presses the browser's close-tab shortcut, which a web page can't block. While you play, the page asks the browser to confirm leaving instead, so choose **Stay** / **Cancel** and click back into the game. Crouching with `C` avoids it entirely.

### CS2 parity (FOV, speeds, crouch)

- **FOV / camera:** the game camera uses CS2's `fov 90` (Source convention: horizontal at 4:3, expanding horizontally on wider windows, vertical stays 73.74°) in every mode; its origin is the player's eye — the hull origin at the feet + 64 u standing / 46 u crouched (`m_vecViewOffset`, `MOVE.standEye` / `crouchEye`). The first-person viewmodel (weapons + arms) uses CS2's default `viewmodel_fov 60` (horizontal at 4:3 → 46.83° vertical), rendered in its own scene with the camera at the eye origin. Every first-person weapon (AK-47, M4A4, Desert Eagle, knife) is placed directly in CS2's viewmodel model space (x forward, y left, z up, scale 1) by CS2's own viewmodel skeleton and clips — no hand-framed offset — so its screen position matches CS2's; the old hand-framed arms / box weapons remain only as fallback. The small view bob and recoil kick added on top of the clips are procedural (not CS2's engine sway).
- **Movement keys** (Settings → General): Auto reads keys by position, so ZQSD on a French AZERTY keyboard and WASD
  on QWERTY both work with no change. WASD or ZQSD reads the letter instead; with ZQSD, A switches to the last weapon
  (Q's job on QWERTY).
- **Vertical sensitivity** (Settings → General): up/down speed as a multiple of the sideways one, CS's
  `m_pitch ÷ m_yaw` (×1 by default; ×1.33 evens out a 4:3 stretched picture).
- **Import from CS2** (`src/cfgimport.js`): drop files anywhere on the menu, or pick them in Settings. A `.cfg` or
  `cs2_user_convars_0_slot0.vcfg` gives the sensitivity, `m_pitch` / `m_yaw` and crosshair (size, gap, thickness, colour,
  dot, outline); `cs2_video.txt` gives the resolution, so the stretched view (a `.cfg` never holds it). Binds and
  everything else are ignored. The new pixel crosshair commands (`cl_crosshair_length`, `_gap`, `_thickness`) and the
  older ones (scaled by height / 480; approximate) both work. Files are read in the browser, never uploaded.
- **Stretched view** (Settings → General; 4:3, 5:4 or 16:10): at 4:3 the view is made for a 4:3 screen (90° wide, same 73.74° vertical) and
  drawn across the whole window, like CS2 at a 4:3 resolution stretched on a 16:9 monitor: models look wider and you
  see less to the sides. Mouse sensitivity is unchanged in degrees per count, so the screen moves faster sideways, as
  in CS2. No effect on a 4:3 window.
- **Movement speed:** run = the weapon's `m_flMaxSpeed` from CS2's `scripts/weapons.vdata_c` (AK-47 215, M4A4 225, Desert Eagle 230 u/s). `Shift` walks at ×0.52 (AK 111.8, M4A4 117, Deagle 119.6); crouching caps at ×0.34 (AK 73.1, M4A4 76.5, Deagle 78.2), blended with the duck amount as in CS2 and ignoring the walk key while ducked (crouch-walking is never compounded). Player, duel/spectate bots and site-round behaviours all go through the same `Body.simulate` and the same stance caps; the walk limit also drives walking inaccuracy and bot pace (site clear/sweep speeds are derived from `maxSpeed × 0.52`). Ground acceleration uses `max(250, wishSpeed)` (CS2/CS:GO's acceleration scale) so low wish speeds such as crouch-walking can actually accelerate from standstill.
- **Crouch:** one `Body` for everyone: hull 72 → 54, eye height 64 → 46, duck / stand-up time and the hidden crouch-stamina slowdown, the same air crouch (hull shrinks from the feet up for crouch-jumps), and jumping works while ducked (as in CS2: you jump crouched). Bots in site rounds use the same `duckTick`; player and bots share weapon accuracy/recoil crouch rules. The stamina numbers, tagging (`MOVE.tag`) and aim pitch on hitboxes remain approximations (not measured from CS2).
- **Shooting (`src/weapon.js`, `RECOIL` / `WEAPONS` in `src/config.js`):** one `WeaponState` for the player and bots, following CS2's `C_CSWeaponBase` / `FX_CalculateSpread` pipeline:
  - **Data from CS2:** spread, inaccuracy stand / crouch / move / fire / jump / jump-initial / jump-apex / land / ladder / reload, recovery times (stand, crouch, Final, transition bullets), recoil angle / variance / magnitude / variance / seed, cycle time, range & range modifier, damage, armor ratio, headshot multiplier, max speed — all read from `scripts/weapons.vdata_c` for the AK-47, M4A4 (vdata `weapon_m4a1`) and Desert Eagle.
  - **Inaccuracy:** `m_fAccuracyPenalty` (in 1/1000 rad) sits at the posture baseline (stand, crouch, or stand + `jump` while airborne, + reload inaccuracy), raised instantly when the new baseline is higher and otherwise decaying exponentially with the recovery time (`0.1^(dt/τ)`, τ = crouch / stand → Final over the transition bullets, ×4 in the air). Each shot adds `inaccuracyFire`; landing adds `inaccuracyLand`. `GetInaccuracy` = penalty + movement term (speed remapped from 0.34 to 0.95 × max speed, linear; `factor^0.25` while crouched) + airborne term (`jumpApex` for |vz| ≤ 200, blending to `jumpInitial` at 800), clamped to 1 rad.
  - **Spread:** two independent uniform disks — the inaccuracy radius and the weapon's intrinsic `m_flSpread` — sampled and summed as a vector on the view plane, then `atan` onto yaw/pitch.
  - **Recoil / spray (`src/recoil.js`):** CS2's recoil engine. Each weapon's `m_nRecoilSeed` generates its fixed 64-shot table of kicks (AK-47 223, M4A4 38965, Desert Eagle 1454); each shot adds its kick to the aim punch velocity, and the punch moves and decays at 128 Hz (8/s exponential + 18°/s linear, velocity 4.5/s), during the spray as well as after it. The view follows 45% of the punch, like `view_recoil_tracking`, bullets follow all of it. The recoil index is continuous (`m_flRecoilIndex`): each shot adds 1, and when firing pauses for more than 1.1 × cycle time it decays as `exp(-2 ln10 dt) = 10^(-2 dt)` and snaps to 0 at the 0.1 cutoff. The spray pattern entry and recovery-transition index are the integer part of it (as in `int nRecoilIndex = m_flRecoilIndex`), so a new burst resumes where the decayed index sits and drops back to bullet 1 once it falls below 1 — e.g. a 5-bullet burst is fully reset after ~0.5 s, a 20-bullet spray after ~0.8 s, a full 30-bullet spray after ~0.9 s. The resulting sprays match the per-bullet offsets measured in pro demos (SamGu-NRX/cs2-stats) to about 0.04° on average for the AK-47 and M4A4, and the same code matches ten other CS2 weapons (`research/recoil_check.mjs`). The Desert Eagle comes from its seed too, but there is no demo data to check it against.
  - **Aim punch when hit (flinch, `AIM_PUNCH` in `src/config.js`):** from CS2/CS:GO's `CCSPlayer::TraceAttack`. A chest or stomach hit kicks the victim's aim up by `0.1 × pre-armour damage` with no armor, and `0.005 ×` (20× less) while any kevlar is left, clamped at 4° (AK-47: 3.6° vs 0.18°). A headshot without a helmet adds `0.5 ×` headshot damage (clamp 12°); with a helmet it adds nothing. Arms, legs and neck add nothing. The kick is a separate offset that decays as `exp(-18 dt)` (`view_punch_decay`, gone in about 0.2 s); it moves the camera and the victim's next bullets and is applied to the player (bots / online shooters), bots hit by the player or other bots and the spectate POV.
  - **Optional cheat-gated accuracy (off by default, matching CS2 matchmaking):** strafing and turning inaccuracy are implemented in `weapon.js` behind `RECOIL.strafeEnabled` / `RECOIL.turningEnabled` (`sv_strafing_inaccuracy_enabled = false`, bias `0.5`, scale `0.1`; `sv_turning_inaccuracy_enabled = false`, angle_min `4°`, decay `0.8` — the public GameTracking-CS2 convar defaults). They are disabled by default like live CS2 but can be enabled for private-server parity tests.
  - **Wall penetration / armor:** `traceShot` in `main.js` walks air and solid intervals through `world.raycastIntervals`: air applies `rangeModifier^(distance/500)` and each solid wall thickness `T` loses `T²/(24·penMod) + penPowerLoss + dmgMod·D` (same-material wood/cardboard `penMod 3`, plastic `2`, concrete/metal `1`, glass `penMod 3 / dmgMod 0.05`); bullets stop when remaining damage drops below 1 HP, with penetration budget 4 and 3000 u max distance. Hitgroup/armor resolution (`evaluateDamage` / `applyDamageToTarget`) follows `ApplyArmorDamageCalculation`: head/neck require a helmet, chest/stomach/arms use kevlar, legs are never protected; armored health damage is `scaled × (m_flArmorRatio × 0.5)`, armor durability costs `max(1, (scaled − new) × 0.5)`, overflow when armor is exhausted spills into health, and final health/armor loss is truncated.
- **Draw & reload animations / sounds (`src/viewmodel.js`, assets in `src/assets/weapons/<id>/vm.json` + `vm.bin`):** all first-person weapons use CS2's real viewmodel clips and skeleton, including the weapon's own skeleton from each clip's secondary animation (bolt, magazine/clip, slide, hammer...), so the AK-47, M4A4 and Desert Eagle show CS2's draw and reload animations with the magazine dropping / sliding / the bolt cycling.
  - **Draw:** pulling out a weapon plays its CS2 `draw` clip and locks firing for the vdata deploy time: AK-47 1.0 s, M4A4 1.133 s, Desert Eagle 1.0 s (knife 1.0 s); back to idle once drawn.
  - **Reload:** starting a reload (R, empty-mag auto reload, dry fire) plays the weapon's CS2 `reload` clip for the reload time — AK-47 2.467 s (clip 2.433 s, last frame held 34 ms), M4A4 3.067 s, Desert Eagle 2.2 s (empty magazine uses CS2's `reload_empty_deagle`: slide locked back variant) — and returns to idle when the magazine is full. Switching weapons or finishing a round mid-reload cancels it. The clip's viewmodel root/arms motion and the weapon skeleton's clip/bolt/slide motion are both decoded from CS2's clips.
  - **Sounds:** each draw/reload clip carries its CS2 SoundEvents at their clip times, extracted into `index.json → weaponEvents` and queued in game time: AK-47 `WeaponMove1` / `Draw` / `BoltPull_Q` (draw), `Clipout` 0.151 s, `Clipin` 0.438 s, `AddAmmo` 0.452 s, `BoltPull` 0.658 s (reload); M4A4 `Draw` / `BoltForward_Q` / `BoltBack_Q` (draw), `Clipout` 0.141 s, `Clipin` 0.38 s, `AddAmmo` 0.446 s, `ClipHit` 0.652 s (reload); Desert Eagle `Draw` (draw), `Clipout`, `Clipin`, `AddAmmo`, `Slideback`, `Slideforward` (reload; different order for the empty reload). Insignificant inspect clicks (volume 0.01) are left out.
- **Knife (`WEAPONS.knife` / `melee` in `src/config.js`, `WeaponState` melee timers in `src/weapon.js`):** take it out with `V` (toggle back to the previous weapon) or `3`; `Q` still swaps to the last weapon. **Movement:** 250 u/s (vdata `m_flMaxSpeed`; AK-47 215), walk 130, crouch-walk 85 — the same stance caps and `Body.simulate` as the guns. **Attacks** (`CKnife::SwingOrStab`): Mouse1 slash, 48 u reach — 40 damage front, 25 on a quick follow-up swing, 90 from behind; Mouse2 stab, 32 u reach — 65 front, 180 from behind (instant kill). A hit is a backstab when `dot(victim forward, attacker→victim) > 0.475`. Next attack: slash 0.4 s miss / 0.5 s hit (the other button 0.5 s); stab 1.0 s miss / 1.1 s hit; a slash is a full-damage "first swing" again once 0.4 s have passed after the last slash's delay (0.8 / 0.9 s gap). Damage goes through the same `computeDamage` (headshot ×4, stomach ×1.25, legs ×0.75, kevlar ×0.85 from vdata `m_flArmorRatio` 1.7, no range falloff), so an armoured front slash does 34, a backstab 153, a helmet headshot slash 136. Draw/deploy time 1.0 s (vdata `m_flDeployDuration` = length of CS2's `draw_knife` viewmodel clip; attacks are blocked until it finishes). A knife hit also applies the victim's flinch; HUD shows `Knife —`. **First-person viewmodel (`src/viewmodel.js`):** CS2's real knife viewmodel — the agent's first-person arms re-skinned by bone name onto CS2's viewmodel skeleton (`animation/skeletons/characters/viewmodel`, 56 bones), the knife mesh on its `wpn` bone, animated by CS2's own `_default_knife` clips: `idle_knife` loop, `draw_knife` when pulled out, and `light_/heavy_` + `miss1/2` / `hit1/2` / `backstab` for slashes and stabs (alternating swing variants). The old hand-framed arms / box knife remain only as fallback if those assets are missing. The knife sounds are CS2's `Weapon_Knife.*` events, and online play syncs the weapon id (`knife`) and melee swings/hits (other clients hear the swing / hit / wall sound, no tracer).

### Exercises (`src/drills.js`, Drill arena in `src/maps.js`)

Play → **Exercises**: short scored drills in sets. Each rep ends ✓ or ✗ with the reason; the HUD shows the set's
score, your streak, the best streak and best set (saved in the browser) and the last reps.
- **Aim check** (`src/aimcheck.js`, about 3 min, movement locked, no shooting): a diagnosis, not a drill. Keep your
  crosshair on a bot's head through 24 segments of 5 s: 8 kinds of movement (runs, short / long / random ADAD, walk
  strafes, crouch spam, jump strafes, run-stop-run, all with the real movement physics) x 3 ranges (6 / 15 / 30 m),
  placed up to 25° either side of centre. The report: time on the head by movement and range; by the direction the
  head moves (how far behind, error, stalls = the crosshair stops while the head moves, the wrist blocking);
  overshoot and turn-back time at direction changes; settle time when it stops; height error on crouches and jumps;
  error by where your crosshair is (your hand on the pad: a cranky angle). Up to 8 findings in plain words, compared
  with your previous check. Kept in the browser (last 10); the raw recording also goes to `research/demos/aimcheck/`
  when served by `serve.py`.
- **Sensitivity finder** (`src/senscal.js`, about 6 min): the Aim check's tracking task, but each trial secretly uses
  your sensitivity times a multiplier. An unscored warm-up trial; round 1: 0.6x / 0.77x / 1x / 1.3x / 1.6x, each with
  all six movements (walk strafes, run-stop-run, long ADAD, runs, crouch spam, jump strafes), shuffled; round 2: 3
  values around the best plus 1x again. Score = the average of time within a head-width and smoothness (crosshair
  speed matching the head's on steady strafes). How hard each movement is and the drift over the test (warming up)
  are fitted and taken out; a smoothed curve over log sensitivity gives the peak; a change is only suggested if the
  peak beats 1x in at least 90% of 400 resamples and the range where the peak falls (middle 80%) excludes 1x.
- **Counter-strafe** (sets of 20): strafe A / D between the yellow lines (x ±220; invisible walls stop you there, bullets go through); once you're at full speed a target pops up (1 s to shoot it)
  2–20° off your crosshair, 14–25 m away (sometimes crouched). Your first shot counts: it must be accurate (stopped)
  and hit. Shows how long you took to become accurate and to shoot.
- **Jiggle peek** (sets of 10): a bot (the Difficulty setting) holds the corner you come out of, 15–25 m away. Bait
  its shot with a shoulder or jiggle peek (a shot that misses you while you aren't shooting counts as baited), then
  kill it: within 0.6 s of a baited shot counts as a **punish**. Real bullets both ways.
- **Spray transfer** (sets of 10): three targets 2–4 m apart (in a line, staggered or diagonal), 11–18 m away. ✓ =
  all three dead in one spray (no letting go of Mouse1). Shows time and bullets.
- **Headshot the dodger** (12–50 shots a set, Shots per set setting, default 20): a bot 8–15 m away dodges your crosshair: it reads where you aim a moment late (Easy
  340 ms … Pro 130 ms), breaks away when you're on its head (or jukes toward you), mixes in forward / back, crouches
  and short stops. Easy moves at 55% speed and stops often; Pro runs and almost never stops. One bullet: headshot
  = ✓; a miss or a body hit = ✗; and you have 3, 4 or 6 s (Time to kill setting).
  It makes mistakes now and then (Easy 35% of its dodges … Pro 10%): it freezes for a moment next to your
  crosshair, or reacts late and runs on through it. The results show how many you caught.
- **Peek duel** (same set length): two big walls 7.5 m in front of you with an 8 m gap, and two boxes between them that
  move every round (`duelSpot()`): the bot hides behind either wall or either side of a box, near or far (10–19 m), and
  peeks after a random wait. It comes out with a quick ADAD (about 0.75 s, no shots), then dodges and shoots back: when
  it's accurate (it stops to shoot or crouches), bursts of 2–4 at your neck, so the recoil climbs into your head (real
  damage). Unlimited bullets, but one shot a second (a headshot wins; misses and body hits just cost you that second).
  A short tick plays the moment you become perfectly accurate: slow enough on the ground, and your spread and recoil
  recovered from your last tap.
- **Briefing window** (`src/brief.js`): before every exercise, and between the steps of the Full drill, a window says what to do and
  what counts (texts in `BRIEFS`), with the result of the step you just finished and your best. Nothing runs until you press
  `Space`; then a 3-2-1 countdown. The Full drill ends on a screen with every result.
- **Rooms** (`src/rooms.js`): each step has its own place: A Orbit, B Sunset canyon, C Cherry garden, D Neon city, E Snow outpost,
  F Blue lagoon. Each single exercise and duel map uses one too (`MODE_ROOM`, `MAP_ROOM`). Looks only: sky, light, textures and
  scenery outside the walls; nothing collides or changes what bots see. Walls stay lighter than the bots so heads stand out.
- **Full drill** (src/fulldrill.js; Length: Short 7 min, Normal about 13 min, Long 15 min; Start at A–F): six
  steps in a row, each ramping up.
  **Score** (`src/score.js`), always shown on the right: points = base × difficulty (1 up to 3 as a step gets harder) × combo
  (x2 to x5 after 3, 6, 10 and 15 successes; a miss ends it). The bases (`POINTS`) make a minute of any step worth about as much at a
  normal pace. Points pop where you hit, with dings that climb with the combo, up to coins and a jackpot. A bad strafe in A or D
  gives a red screen, a buzzer, no combo and fewer points (A 100, D 25). Your best is compared per step and per length.
  **A** Stop at the gap (`src/stopring.js`): a sphere (40 u) in the middle, inside a thick cylinder (95 u) that hides it except
  through one gap, a channel you have to line up with. You're on a ring around it (360 u, 9 m away; you can't leave it). An arrow says which way to strafe; when
  the gap faces you, stop and shoot the sphere through it. The bullet must really go through the gap, and you must be
  stopped (under 34% of your run speed). Then the cylinder turns: the gap moves 28–60° left or right (175–380 u), or one time in four
  only 9–13° (55–80 u) with an 8 u gap. It
  narrows from 24 to 10 units wide over the step (about a head's width). Each gap is one strafe, one stop, one bullet: shooting while
  moving, moving again after the stop (holding the opposite key up to 0.15 s too long is fine), walking there, or missing is a fault: red screen, and you're put back
  where that move started after 0.8 s. A counter shows how many you've done clean in a row. No time limit per gap.
  **B** Shoot under fire (always 1 minute): a Medium bot tracks your head (bursts of 2–5 aimed at your neck, 0.35 s between bursts), with
  an alarm that beeps faster and higher as its crosshair closes in (silent beyond 8 head-widths), inside the strafe
  lane (a sideways corridor: no circling it). You score by shooting inside the circle around it (45 units): every
  bullet fired while stopped counts. The gun works as in a match: tap, burst or spray, no limit (and no reloads). Circle: green = shoot now,
  yellow = on it but still moving, red dashes = off it. Dying ends your combo; the results also keep the good bullets of your best life.
  **C** Headshot the dodger (you can't move, only aim; the bot is called Connard), from below Easy (slow, long legs, many stops and mistakes, no fakes) to Hard.
  **D** Headshots on the beat: a ring closes on your crosshair and meets the inner circle on each beat (35 → 70 BPM, green during
  the ±250 ms window): strafe, stop and tap on it, while an easy dodging bot dodges in front of you; your taps can
  headshot it. Only taps on tempo and accurate count: a headshot is a kill (chime), a body or arm hit half a
  kill; off-tempo hits don't count. The points depend on the timing (±70 ms perfect, ±140 great) and pop at your crosshair for the tap, above the
  bot for the hit; a perfect headshot on a good combo is the jackpot. The beat never stops and you're never moved: when a bot dies the next one appears in
  front of you at once. A small tune follows the tempo (`src/music.js`: the big hit is the moment to shoot, two rising notes lead into it, a streak adds
  layers). A beat with no tap halves your combo.
  **E** Peek duel (above, one shot every 0.6 s, accurate tick, 4 s per bot), adaptive: it starts between Medium and Hard
  and goes up 7% each time you win, down 5% each time you lose (0% Medium, 50% Hard, 100% Pro; bot aim included).
  **F** Burst control (below), always 2 minutes.
  A time bar under the crosshair shows how long you have left for each bot in C and E.
  Results per step in the menu, and a **feedback page** (`results.html`, linked from the menu): for any run, the time
  each gap took (A), every tap against the click (D) with what went wrong, points of each life (B), the time each bot took (D), each bot with
  the success rate over time (C, E); then your progress across runs (hits a minute, good taps, points, average life, kills,
  duels won, bot level reached), spaced by
  date, with the change since your previous and first run, and a table of all runs. Each run (also one you quit
  midway: the steps you finished) is kept in the browser (last 100) and on disk in `research/demos/full/rNNN.json`
  (never overwritten); the page reads both (`GET /fullruns`, from this PC only), so clearing the browser loses nothing.
- **Burst control** (`src/sprayladder.js`, also step F of the Full drill): sprays in the proportion you use them, each
  extra bullet half as likely, from 2 bullets: 2 3 2 4 2 3 2 5… (`lengthAt()`: a new longest spray each time you've done twice as many,
  so about 8 bullets in a good run; 10 at most). Every bullet must land inside the lit ring (`RINGS`: 2–3 bullets 2.5 u,
  4–6 4 u, 7–10 6 u, 10 m away: too small to pass from 3 bullets on without following the recoil), then the target moves (at least 6°); a fail or letting go early retries on the
  same target, with no limit on tries. 2 minutes, score = sprays passed. The gun has no random spread here (`WeaponState.noSpread`), only recoil. The number to fire is written above the target. Bullets are marked
  green / red on the target and, numbered, in a zoomed view beside it; the sign says which way the misses went, and
  the Spray guide setting shows the path your crosshair must follow.
- **Dodge bullets** (5–20 rounds a set): the reverse of Headshot the dodger. A bot stands 11–19 m away and tracks your head with
  the difficulty's aim, shooting whenever it's on you (real damage; a headshot kills). You can't shoot: dodge (strafe,
  change direction, crouch, jump) for 4, 6 or 10 s. Every shot it fires is logged with what you were doing; the
  results show its hit rate for each (strafing at speed, just changed direction, slow, crouching, in the air), how you
  spent your time, and your recent sets. Saved to `research/demos/evade/rNNN.json`.
- **Dodge results**: after a set the game returns to the menu with your results: headshots, time to headshot,
  typical miss (head-widths), a shot map (where your crosshair was around its head, turned so it moves right: misses
  on the left were behind it, on the right ahead of it), findings (behind / ahead / above / below, timeouts while you
  were on its head, moving shots, weak bot states), headshots by what the bot was doing (stopped, just turned,
  strafing, crouching), your recent sets, and a comparison by sensitivity. Each set is saved to
  `research/demos/dodge/rNNN.json`.

### Bomb site (you vs bots)

Play → **Bomb site**: a round with a real goal against 1–3 bots, on a map with a site. Default **Depot**
(`src/depot.js`, an original small one-site map on 32-unit cells):
- **The site** (about 13 × 11 m): a big double box in the middle, a box by each T entrance, a low corner box, and
  a raised platform in the back whose parapet is a head-glitch (only your head shows over it).
- **Three T routes:** **Long** (a straight lane with a car; rifle range; a dead-end pocket past the doors for a
  close CT off-angle), **Short** (a tunnel with a dog-leg, a small pit, a tight choke: the fastest and closest
  fights), **Mid** (a courtyard with a ledge, then the connector up into the CT hall: a flank behind the site; a
  side link joins the courtyard to the pit for a mid-to-short split). The connector looks straight down mid, so
  crossing the bottom of mid is a duel.
- **Two CT entries:** the CT hall and the back alley (for retakes).
- **Timings** at rifle speed (nav grid): Ts reach short in 4.9 s, the long doors in 6.3 s, the bottom of mid in
  2.2 s and the connector in 7 s. CTs reach a short hold in 3 s, the site in 3.6 s, the long box in 4.2 s, the
  connector in 1.1 s and the mid courtyard in 3.1 s (so mid is contested).
- **Pillars** (`src/pillars.js`, the user's own drawing) is still in the list.
- **T:** plant within 60 s: hold <kbd>E</kbd> standing in the site for 3 s.
- **CT:** stop the plant; once planted, hold <kbd>E</kbd> on the bomb for 5 s before it goes off (30 s).
- Planting and defusing lock your movement and your gun (it drops out of view; the bomb comes up: a code typed
  on the keypad, or a cutter on the wires). Getting shot starts them over.
- **Sounds carry:** the start of a plant (a rustle and the keypad code) and of a defuse (a case snapping open)
  play once per attempt, and the bots hear them: most bot CTs rush the site on a plant sound, most bot Ts rush
  the bomb on a defuse sound. So letting go early is a **fake**. A second sound confirms the plant (armed chirp)
  or the defuse. All bomb sounds are original synthesized ones (`src/audio.js`).
- **The bomb beeps** from where it lies, once a second at the plant, faster and faster down to about 8 a second at
  the end, and its light blinks with it. Then it goes off.
- Your side: T, CT, or switching every round. With *Hard / Pro*, the level switches every two rounds so you
  meet both on both sides.
- The bots use the site-round behaviours (Ts clear or rush a lane and plant, CTs hold a spot, then hold the
  bomb or retake it). Rounds are recorded as demos like duels (role `bomb-T` / `bomb-CT`).
- Timings are `BOMB` at the top of `src/main.js`.

### Duel demos

Duel mode records every round (Play → *Record demos*, on by default): each tick of your position, view, keys,
recoil and health, the bot's position, state and fight style, who can see how much of whom, and every shot.
With `python serve.py` running, rounds are saved to `research/demos/<session>/r001.json` and onward (not
committed). Elsewhere they stay in the page: *Download* in the duel stats. Difficulty *Hard / Pro* switches
the bot level every round. Summarise them with:

```
node research/demo_report.mjs            # every session; add --rounds for one line per round
```

## Play online with friends

```
python serve.py --online
```
1. One person hosts. `--online` needs cloudflared, installed once with `winget install Cloudflare.cloudflared` (free, no account). It gives your PC a temporary public address; it changes every time and stops working when you close the server.
2. Open http://localhost:8124, choose **Online**, type a name, and press **Play**. **Copy link** gives the invite for friends: they open it and press Play. Nothing to install for them.
3. On the same home network, plain `python serve.py` is enough (Windows may ask to let Python through the firewall).

Rules: 2 to 8 players, everyone against everyone, last one alive wins the round, first to 10 rounds. Spawns are random and out of each other's sight. Dead players watch someone who is still alive. The host (longest in the room) picks the map; changes apply next round. The match keeps running while your menu is open. `Tab` shows the score.

How it works: `serve.py` only relays messages between the players of a room (`/ws`) and serves nothing but the game files. Each browser simulates its own player (`src/net/online.js`) and plays the others back a little in the past (`src/net/remote.js`). Hits are decided on the shooter's screen, so you never have to lead for lag, but you can be hit just after reaching cover. It trusts the players: fine for friends, not cheat-proof.

## Layout

| File | What it does |
|---|---|
| `src/config.js` | All tuning: movement constants, weapons (damage, inaccuracy, recoil seeds), bot presets |
| `src/physics.js` | AABB world, ray casts, Source-style movement (friction, accel, air strafe, step-up) |
| `src/weapon.js` | Fire rate, ammo, recoil index, movement/fire inaccuracy, damage model |
| `src/recoil.js` | CS2 recoil engine: seed → kick table, aim punch, spray patterns |
| `src/hitboxes.js` | CS2's 19 hitbox capsules, animation blend (idle / walk / run / crouch, jump takeoff, in-air, crouched in-air, 4 directions) plus approximate aim pitch, ray-capsule hit test, capsule body for bots |
| `src/poses.js` | Capsule positions baked from CS2's rifle animation clips (generated, don't edit) |
| `src/bot/` | Bot AI, one module per job: perception (sight, tracking memory, movement complexity), targeting (head or body), aim spring, learned spray model, movement, view, threat map (`knowledge.js`) and site behaviours (`behaviors/`: hold, clear, rush). See `src/bot/README.md` |
| `src/nav/` | `navgrid.js`: walkable grid (32-unit cells, stacked floors, steps, drops, crouch-jumps), A*, path smoothing. `follow.js`: walks a body along a path. `visibility.js`: who sees whom between spots (cached in IndexedDB) |
| `src/meta/` | `geometry.js`: per-spot map metrics and site entries. `heatmap.js`: the H / K overlays. `learner.js`: the learned meta. `lab.js`: the Meta lab batch runner |
| `src/rooms.js` | The look of each place: sky, light, textures, scenery |
| `src/brief.js` | The briefing window and its texts |
| `src/score.js` | The Full drill's score, combo and effects |
| `src/music.js` | The tune of Headshots on the beat |
| `src/maps.js` | Grey-box maps and duel setups (+ a self-check that each setup's sightlines work) |
| `src/quarry.js` | Quarry: an original two-site map (A / B sites, long, mid with doors and a CT bridge, catwalk, B tunnels, underpass) built from a 64-unit height grid; 7 duel setups, named areas, site-round spawns and sites |
| `src/basin.js` | Basin: an original one-site map. An open plain (about 2300 × 1200 u) with the bomb site on it (crates, stacks, low walls, a boulder, a hut with doors and a window, a tower with a head-glitch parapet, a hill, a site platform). CTs reach the plain first (5.5 s, site 6.4 s); Ts come in through three chokepoints (Gate ~8 s, Canyon 8–12 s, East ledge with a drop 8–12 s, depending on the spawn), before CTs can reach the forward spots (tower 9.3 s, hill 9.4 s, T-side chokes 10–11 s). 3 duel setups |
| `src/mirage.js` | **Mirage (greybox)**: built from the real de_mirage map data in your CS2 install (`maps/de_mirage.vpk`: `world_physics.vmdl_c` collision mesh + convex hulls and `de_mirage.nav` navmesh) by `tools/extract_mirage.py`, which writes the boxes to `src/mirage_data.js`: original boxes only (no Valve map assets) on a 64-unit grid, with the actual walkable floors and heights (stacked floors, stairs/ramps smoothed into 16u steps), walls/buildings and low cover props from the map. Same orientation as Mirage's radar: T Spawn right-middle, CT Spawn bottom-left, A Site bottom-centre (Palace to its right, A Ramp / T Roof above-right, Connector / Jungle to its left), B Site top-left (B Apartments / Market / B Short-Arches around it), Mid in the centre (Top Mid right, Catwalk / Window / Underpass left), T Apartments / B Apartments along the top. 2 sites, 5+5 site-round spawns, 6 duel setups (A Ramp, Palace, Connector, Mid / Top Mid, B Apartments, Market); valid for duel, online, site rounds and the meta lab |
| `src/mirage_data.js` | Generated by `tools/extract_mirage.py` from your own CS2 install: the greybox boxes for Mirage (floors, platforms, cover and walls). Re-run the extractor to regenerate it; don't edit by hand |
| `src/gridmap.js` | Helpers for maps built on a cell height grid (used by Basin) |
| `src/main.js` | Game loop (64 tick, interpolated rendering), modes (duel, spray lab, counter-strafe, spectate), shooting, cameras, HUD, stats |
| `src/agents.js` | CS2 agent skins: loads `src/assets/agents/` (models, skeleton, textures, rifle animation clips) and skins the bot bodies on the same clips that pose the hitbox capsules (third-person bots: SAS for blue/CT, Phoenix for orange/T; capsule bodies remain as a fallback if the assets are missing) |
| `src/assets/agents/` | Extracted agent skins (`ctm_sas`, `tm_phoenix`) and shared clip data, generated by `tools/extract_agents.py` from your own CS2 install (~6.9 MB: third-person + first-person arm meshes, 1024 px color/normal and 512 px ORM textures, 29 clips) |
| `src/weapons.js` | CS2 weapon skins: loads `src/assets/weapons/` (default AK-47, M4A4, Desert Eagle and knife world models + textures, rigid skin bone per vertex) and makes mesh instances for the first-person viewmodels and for the weapons agents hold on their `wpn` bone |
| `src/assets/weapons/` | Extracted default weapon skins (`ak47`, `m4a4`, `deagle`, `knife`), generated by `tools/extract_weapons.py` from your own CS2 install (~9.3 MB: meshes + color/normal/ORM textures + rigid skin joints, plus `<id>/vm.json` + `vm.bin`: CS2's 56-bone viewmodel skeleton, viewmodel clips, and for the guns the weapon skeleton with bolt/clip/slide secondary animation — knife 11 clips, AK 3, M4 3, Deagle 4) |
| `src/viewmodel.js` | CS2 first-person viewmodels: re-skins the agent's first-person arms on CS2's viewmodel skeleton (inverse binds from the agent bind pose, twist helper bones folded into their arm bone), hangs each weapon on the viewmodel `wpn` bone (skinned onto its own weapon skeleton for the guns), and plays the extracted viewmodel clips (knife idle/draw/slash/stab; guns idle/draw/reload) |
| `src/audio.js` | WebAudio sound kit: plays the extracted CS2 samples (positional gunshots, hit feedback, footsteps, dry fire, knife swings/hits/wall/deploy, named draw/reload SoundEvents) with panners, plus the menu/UI beeps; falls back to synthesized sounds if the samples are missing |
| `src/assets/sounds/` | Extracted CS2 sounds (`index.json` + 58 files: mono WAVs + MP3s such as the knife wall hits and M4 clip sounds, ~3.4 MB), generated by `tools/extract_sounds.py` from your own CS2 install |
| `src/aimtest/` | Aim test: `drills.js` (the drills you play, recording), `fit.js` (fits bot aim settings to the recording), `profile.js` (the saved "You" bot level), `selftest.js` (debug check) |
| `src/net/` | Online play: `online.js` (room, rounds, hits), `remote.js` (another player, interpolated) |
| `serve.py` | Static server, online rooms (WebSocket relay), optional public link |
| `src/ui.js` | Menu and settings binding |

## Spectate mode

Two bots (blue with an M4A4, orange with an AK-47) fight on the duel map and setups. One holds the player's spot, the other walks the bot path and peeks (or jiggles); they swap every round. Pick each bot's skill under **Spectate** in the menu, or press `B` while spectating to open the tuning panel: every bot parameter as a slider, separately for blue and orange, applied live while the round keeps running (`B` or the button goes back, `Esc` opens the menu). Moving a slider switches that bot to its own Custom profile.

Cameras: `1` / `2` blue / orange POV, `3` free camera (`WASD` fly, `Space` / `Ctrl` up/down, `Shift` fast), `Mouse1` / `Mouse2` cycle forward / back. `T` toggles slow motion (0.25×). The free camera jumps to an overview of each new setup, and shows each bot through walls (`X`) and its aim line from the eyes to the first wall (`L`; solid while it sees the other bot).

### Site rounds

Pick the **Spectate** mode: the menu then shows only its settings. **Rounds: Bomb plant** (the default) and a **Map**: Basin (one open site), Quarry (A and B) or Mirage greybox (A and B). **Bots per side** sets 1v1 up to 5v5. Blue is always the CTs (M4A4, the CT skill preset), orange always the Ts (AK-47, the T skill preset). Ts spawn at T spawn and take the site, CTs spawn at CT spawn and hold it. **Side balance:** the AK-47 kills with one headshot through a helmet and the M4A4 doesn't, so with full armour on both sides Ts won about 61%. Like a T economy that can't always afford it, each T has a helmet only 30% of the time (CTs always do); that brings Ts to 49.7% over ~700 test rounds (Basin 1v1, 3v3, 5v5 and Quarry 3v3). Holding the Ts in spawn longer was tried and made it worse (CTs who wait longer hold their angles worse). The constant is `T_HELMET` in `src/main.js`.

- **Teams:** each bot fights the enemy it can see (on its screen, 106° × 74°) closest to its crosshair (a new target means a new reaction time). Bullets pass through teammates. A bot that sees an enemy calls it out: its teammates' threat maps get a blurred contact there. The Ts share one plan (entry + clear / rush); each extra T has a 30% chance to split through another entry. Each CT holds a different spot (at least 300 u apart).
- The attacker **clears** (danger-avoiding route, stops at corners to pre-aim, edges out at walking pace, or swings wide) or **rushes** (shortest route, full speed), through one entry.
- The defender **holds** a spot: still, crosshair where the enemy would first appear; hurt after a fight, it falls back to cover and re-holds somewhere else.
- **Plant**: any T, 3 s in the site without getting shot or fighting. Then the Ts hold spots around the site and the CTs retake (clear or rush) toward the bomb: one CT must stay 5 s on it to **defuse** before it goes off (30 s). Ts win when all CTs are dead or the bomb goes off; CTs win when all Ts are dead before a plant, on a defuse, or when 75 s pass with no plant.
- **Cameras:** `1` / `2` cycle through the blue / orange bots' POVs, Mouse1 / Mouse2 through every camera, `K` through each bot's threat map.
- Each bot has a **threat map**: where it believes the enemy is. It starts from the routes / likely spots, is cleared by what the bot looks at, and jumps to gunshots and running footsteps. Attackers remember the ground they've seen empty and sweep peek points one by one when they step through a chokepoint, coming back to angles they've left open.

Free-camera overlays: `N` nav grid and the bots' paths, `K` a bot's threat map (red = threat, green = cleared, cyan = checked angles, magenta = current aim), `H` heat maps (exposure, head-only cover, angles, escape distance, what each spot watches on A / B, learned hold spots, where fights happen).

### Corridor duel (peek or hold)
Spectate → Watch → **Corridor duel**: a corridor (`lane` map, 25 m wide, 80 m long, lines every 5 m) with two cover walls and two crates, all moved every round. Each bot starts hidden behind its own wall; the walls are a **Range** apart: close (5–15 m), mid (15–30 m), long (30–50 m) or random. The crates stand in the open between the walls when there's room (walls over about 12 m apart). Nobody can see anybody at the start: setups where they could are rolled again.

Each bot picks an approach:

| Approach | What it does |
|---|---|
| holds deep | stands far back behind one edge of its wall, crosshair on the edges of the enemy's wall. Far from the corner, it sees a peeker before much of itself shows, and it's a step from cover |
| tight-peeks | from deep behind its wall, shift-walks (silent) just past the edge and stops |
| wide-peeks | hugs its wall's edge, then runs out very wide without slowing, away from where the holder pre-aims |
| clears slowly | shift-walks crate to crate toward the enemy's wall, waiting 1–1.5 s behind each one to give the enemy the chance to peek, then swings wide around the enemy's wall |
| clears fast | the same route, running, without stopping |

A bot playing the **doctrine** that round (its `doctrine` setting, docs/GAME_THEORY.md) plays them differently:

| Approach | By the doctrine |
|---|---|
| holds deep | deeper (220–320 u). Its crosshair goes on the peeker's **stop point**: the line from its eye past the enemy wall's edge, one body width further out. After a contact it moves to the other side of its wall |
| holds an off-angle | the same, but wider (190–250 u out), away from where peekers pre-aim |
| tight-peeks | from deeper, **running** (never a slow peek). It pre-aims the enemy's standard hold spot |
| wide-peeks | only when the walls are under 9 m apart |
| baits | runs out just past one edge and straight back, waits, then peeks the other side |
| clears | only the fast way |

Measured over 1,200 corridor rounds, Hard against Hard: a doctrine bot beats an old-style one about 61% of the time, on either side. Doctrine against doctrine is 50/50.

- **Re-peeks:** a peeker that finds nobody goes back behind its wall and peeks the other side. After three empty peeks it goes and clears.
- **Patience:** when both hold, the first to run out of patience (2–7 s) peeks.
- **After a fight or after hiding:** a holder walks back to its spot (in every mode).
- **Never in the open:** in every mode, a holder whose spot has no cover a step away moves to the nearest corner that still sees its angle (see Never hold in the open in `src/bot/README.md`).
- **Finding the enemy:** a bot never knows where the other is. Its crosshair only moves by sweeping between the enemy wall's edges, getting shot at, or hearing it (see Attention in `src/bot/README.md`).
- **Surprised:** when a fight starts, each bot decides to fight, hide or dodge, depending on who would land the kill first (see Fight, hide or dodge in `src/bot/README.md`).
- **Panel:** each bot's approach, what its crosshair is doing (holds its angle, sweeps, heard footsteps, shot at), whether it hides or dodges, its fight style and how much it's being aimed at (the threat bar, red when it dodges). Tables give the win rate per approach, per decision and per fight style. Styles and threat are described in `src/bot/README.md` (Fight movement). The same fight movement is used in every mode with bots.

### Aim calibration
Spectate → Watch → **Aim calibration**, on the Aim range map (`src/aimcal.js`). One shooter bot (AK-47, the Blue preset) stands still and takes 10 targets: 5 standing (two on platforms) and 5 strafing, 8 to 30 m away, spread so it has to flick. It never reloads, and it gives up on a target after 6 s.

- **Markers** (M: simple → detailed → off): simple shows a green ring where the bot wants to aim (the target as it perceives it, late by its delay) and its crosshair with a short trail. Detailed adds where its hand is heading (wanted point + the error it hasn't noticed yet) and where the target really is.
- **Vision:** the shooter only picks targets it can see (on its screen, not behind cover), the one closest to its crosshair; with none in view it turns slowly (50°/s) to look. It gives up on a target out of sight for 1 s.
- **Movement prediction:** a cyan ring + line show where the shooter predicts the target's head is now and will be in 0.1 / 0.2 / 0.3 s (from what it last saw, its delay played forward). The aim uses it: bots aim `anticipation` (0..1) of the way from where they saw the target to where they predict it will be once their hand gets there (now + the aim motor's lag). Against the strafers, 3 × 100 s per preset, same random seeds, old straight-line lead → prediction: Medium 10% → 16% accuracy (aim error 2.32° → 2.19°), Hard 22% → 32% (1.76° → 1.58°), Pro 26% → 37% (1.16° → 1.01°). Easy doesn't predict. `AIM_DEBUG.legacy` in `bot/perception.js` switches back to the old lead for comparisons. The readout scores it: average miss now vs the delayed position it saw, and in 0.3 s vs "it stays where it was seen". First run (Hard, 40 s): 7 cm vs 29 cm now, 73 cm vs 89 cm in 0.3 s (the strafers change direction at random).
- **Stats:** reaction, first hit, time to kill, accuracy and headshot kills, for still and moving targets. Times count from the moment it sees the target.
- **Tuning:** B opens 5 plain sliders (reaction time, aim delay, aim speed, aim error, hand shake) while it keeps shooting; "Show all settings" brings back the full list. Aim speed moves the far and close spring speeds together. Stats restart whenever the shooter's settings change; R restarts them by hand.

### Aim test (a bot that aims like you)
Play → **Aim test** (`src/aimtest/`). About 3 minutes on the Aim range with movement locked; your crosshair is recorded at 64 Hz:
1. **Flicks:** 30 targets one at a time (21 still, 9 strafing; small, medium and large angles). Each appears once your crosshair rests. One hit anywhere takes it down.
2. **Tracking:** 20 s keeping your crosshair on a strafing target's head.
3. **Spray:** 3 full sprays (15+ bullets) at a still target's chest.

`fit.js` then measures the same numbers on you and on a simulated bot facing the exact same drills (its real aim motor, spray memory, recoil, delay and movement prediction): time from starting to move to the first shot, first-shot error, overshoot and error 100 / 200 / 400 ms in, per flick size; tracking error, wobble and lag; spray pull error per bullet range. It starts from the closest preset and searches the 13 aim and spray settings until the bot's numbers match yours. Reaction time, head preference and how long you stay on the head against moving targets are taken directly from your flicks. Everything the test doesn't measure (movement, bursts, crosshair placement, site behaviour) comes from the closest preset.

The result is saved in this browser as the bot level **You (measured)**, in every bot dropdown (duel, spectate, tuning panel, Meta lab). The Aim test panel shows your numbers next to the simulated bot's, and can export, import or delete the profile.

Self-check (`selftest.js`, from the console): a fake player that aims exactly like a preset takes the test; the fitted bot is compared with that preset on the separate aim bench. Results: each preset is recovered as the closest one, reaction within about 25 ms, settle times and tracking lag within about 30 ms, tracking error a little high (by up to 0.2°). With only 21 still flicks, head preference is within about 0.15.

### Tagging and crouch stamina

- **Tagging** (all players and bots, `MOVE.tag` in `config.js`, `Body.tag`): getting shot slows you. A hit multiplies your speed at once and caps your top speed the same way: × 0.75 for head, neck, chest or stomach, × 0.85 for arms, × 0.6 for legs. Running at 250, a chest hit drops you to 188 and you're back to 95% speed in about 0.3 s; a leg hit drops you to 150, back in about 0.4 s. (Softened from × 0.5 / 0.7 / 0.3.) These are approximations, not values measured from CS2.
- **Crouch stamina** (all players and bots, `MOVE.duck*` in `config.js`, `Body.duckTick`): a full crouch or stand-up takes 0.2 s. Every press or release uses some of a hidden 0..1 stamina, which refills over time. Above 60% there's no slowdown, so crouching to dodge now and then is free (once a second stays at full speed forever). Below that, crouching and standing up get slower, down to a quarter of the speed. Hard spam (every 0.15 s) gets 4 quick crouches, then the head barely dips. Eye height and hitbox pose follow the crouch amount; hull, speed and accuracy count as crouched past half-way. These are approximations, not values measured from CS2.

### Meta lab

The **Meta lab** tab in the menu runs hundreds of site rounds on the chosen map (Quarry, Basin or Mirage greybox) without drawing them (about 10 rounds per second). Both bots choose hold spots and attack plans from what they've learned so far (Thompson sampling over decayed win/loss counts, ×0.998 per round), so they keep exploring uncertain choices and exploit good ones; popular spots and routes also become what the other side expects. Results are saved in the browser (IndexedDB), and can be exported / imported as JSON or reset. Bots in spectate use the learned meta with probability **Uses the learned meta** (`metaKnowledge`).

## Adding things

- **Site rounds on a new map**: give it `areas` (named rectangles), `spawns: { attack, defend }` (no spawn may see the other side's; the map check warns) and `sites: { A: areaKey, B: areaKey }`, as in `quarry.js`. For a site out in the open, also list its chokepoints (`siteEntries`, with `side: 'T' | 'CT'`) and how far from the site defenders may hold (`holdMargin`), as in `basin.js`. Then add it to the Site map lists in `index.html`. The nav grid, sight lines, metrics and entries are computed on load.
- **New duel setup**: add an entry to `setups` in `maps.js` (or `quarry.js`; cells convert with `at(cx, cz)`) (player hold/cover spots, bot path from hidden home to peek spot). Check the console for `Setup problems` on load.
- **New weapon**: add to `WEAPONS` in `config.js`; the pattern is cumulative `[pitchUp, yawRight]` degrees per bullet.
- **New bot behaviour**: movement roles in `src/bot/movement.js` (pick the role in `Game.startRound`); aim / spray / head-or-body logic in their own modules under `src/bot/`.

Weapon stats (damage, armor, range, fire rate, speed, spread, inaccuracy, recovery, recoil parameters) are taken from CS2's `scripts/weapons.vdata_c`, and the accuracy / spread / recovery / decay rules follow CS2's `C_CSWeaponBase` pipeline (see *CS2 parity* above). Spray patterns are generated from CS2's recoil seeds and checked against the per-bullet measurements of [SamGu-NRX/cs2-stats](https://github.com/SamGu-NRX/cs2-stats) (`app/src/stats/recoil.ts`, median over pro demos). The bot presets are hand-tuned. Tune everything in `config.js`.

## Agent skins

Bots (duel opponent, spectate bots, strafe dummies, online players, aim calibration shooter) are drawn with the two default CS2 agent models instead of the hitbox capsules: **SAS** for blue / CT-side bots (`ctm_sas`) and **Phoenix** for orange / T-side bots (`tm_phoenix`); other colours (online players) pick the closer one. Each bot gets its own skinned meshes, skeleton and gun (a box mounted on the animated weapon bone `wpn`), while hit detection still uses the same animation clips to place the 19 hitbox capsules, so what you see and what gets hit stay in sync. The first-person viewmodel is unchanged.

- **Meshes and textures:** third-person body + default gloves of each agent (mesh groups `thirdperson_default`, the default mesh group mask of the model) and its first-person arms / gloves / sleeves (`firstperson_*` embedded meshes, used by the first-person viewmodel), with materials and textures from the same install: color map, normal map (decoded from CS2's hemi-octahedron RG encoding), and packed ORM (R = AO, G = roughness from the anisotropic-gloss map or the normal map's B channel, B = metalness).
- **Animation:** the same world-model rifle clips that pose the hitbox capsules (`idle`, `walk_*`, `run_*`, `crouch_*`, `idle_crouch`, `jump_*`, `inair_*`, `inair_crouch_*`; 29 clips, 64 bones shared by both agents) are blended with the exact weights and cycle phase of `Animator` in `src/hitboxes.js`, then applied to the agent skeleton, plus the `AIM_PITCH` torso/head/arms bend from the bot's aim pitch.
- **Extraction:** `python tools/extract_agents.py` reads your CS2 install (default `K:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\csgo\pak01_dir.vpk`, or pass `--cs2 <path>`), decodes the embedded meshes (meshopt vertex/index streams), skeleton, materials, textures and clips, and rewrites `src/assets/agents/` (`anim.json` + `anim.bin`, `<agent>/model.json` + `model.bin`, `textures/*.jpg`). It needs Pillow and numpy (`pip install pillow numpy`); `zstandard` is only needed for the tiny zstd-compressed tool buffers, which the third-person meshes don't use. Agent ids can be passed as arguments (default `ctm_sas tm_phoenix`); the simulator loads the two in `AGENT_IDS` in `src/agents.js` and picks between them by bot colour/heuristic (`agentForColor`).
- **Without the assets:** if `src/assets/agents/` is missing or fails to load, `BotView` logs a warning and keeps drawing capsule bodies; nothing else changes.

## Weapon skins (AK-47, M4A4, knife)

The default AK-47, M4A4, Desert Eagle and knife skins from the same install replace the box weapons:

- **First-person viewmodel:** the player's (or spectated bot's) weapon is the real AK-47 / M4A4 / Desert Eagle / knife model with its textures, held by the agent's first-person arms, hands and sleeves (SAS for the player / CT-side bots, Phoenix when looking out of a T-side bot) on CS2's viewmodel skeleton, with CS2's own viewmodel clips (described under Draw & reload animations and Knife above; `src/viewmodel.js`). Muzzle flashes sit at the weapon skeleton's extracted `muzzle` bone; the old arms-on-rifle layout and box weapons / box knife are kept only as fallbacks.
- **Bots:** a bot holding `rifle` (AK-47: orange/T-side bots, the duel opponent) gets the AK-47 mesh, and `rifle2` (M4A4: blue/CT-side bots) gets the M4A4 mesh, hung on the animated `wpn` bone (meshes are extracted in the weapon-bone frame, barrel along +X). A bot or online player holding `pistol` / `knife` gets the Desert Eagle / knife mesh on the same bone. The box gun remains as the fallback when the weapon or agent assets are missing.
- **Extraction:** `python tools/extract_weapons.py` reads the default world models `weapons/models/ak47/weapon_rif_ak47.vmdl_c`, `weapons/models/m4a4/weapon_rif_m4a4.vmdl_c` (highest-detail body mesh, `body_hd`), `weapons/models/deagle/weapon_pist_deagle.vmdl_c` and `weapons/models/knife/knife_default_ct/weapon_knife_default_ct.vmdl_c`, decodes their meshes and textures (color and normal up to 2048 px, packed ORM up to 1024 px: R = AO, G = roughness from the rough texture's R channel, B = metalness from its G channel), and rewrites `src/assets/weapons/` (`index.json`, `<id>/model.json` + `model.bin`, `textures/*.jpg`). Each vertex also keeps its rigid skin bone (from BLENDINDICES, remapped through the model's remapping table) so the viewmodel can move the magazine / bolt / slide. Same dependencies as `extract_agents.py` (Pillow, numpy). The M4A4 material is a KV3 v4 block, so the script picks its textures by role from the material's string table instead of parsing the KV3. The knife model is authored with the blade along +Z, so the script rotates it +90° about Y to put the blade along +X like the gun barrels (origin at the grip); its material only references the flat default normal map, so the knife is written without a normal map. It also decodes CS2's viewmodel skeleton (`animation/skeletons/characters/viewmodel.vnmskel_c`) with the knife clips into `knife/vm.json` + `knife/vm.bin` (11 clips: `idle_knife`, `draw_knife`, `light_miss1/2`, `light_hit1/2`, `light_backstab/backstab2`, `heavy_miss1`, `heavy_hit1`, `heavy_backstab`; 416 frames × 56 bones), and for AK-47 / M4A4 / Desert Eagle their clips (`idle`, `draw`, `reload`, plus `reload_empty` for the Deagle; AK 74 frames / 2.433 s reload, M4 93 / 3.067 s, Deagle 67 / 2.2 s) with the weapon skeleton's secondary magazine/bolt/slide animation into `<id>/vm.json` + `vm.bin`.

## Sounds

The simulator's sound kit comes from CS2's own sound events (extracted into `src/assets/sounds/`):

- **Gunshots:** AK-47 (3 samples), M4A4 (4, from `Weapon_M4A1.Single`) and Desert Eagle (2), picked at random per shot with slight pitch variation; bots' / other players' shots are positional (WebAudio HRTF panner) and switch to the matching distant sample beyond ~45 m (1800 u). First-person / spectated-POV shots play dry (no panner).
- **Hit feedback:** CS2's attacker feedback sounds — headshot with helmet (`headshot_armor_e1`), headshot without helmet, armoured body (`kevlar_*`) and flesh (`mud_impact_bullet*`), chosen from the victim's armour / helmet state; the bot POV hit marker uses the same sounds.
- **Footsteps:** 6 concrete footstep samples (`CT_Default.StepLeft` list) with random pitch, positional, for running bots.
- **Dry fire:** `clipempty_rifle` / `clipempty_pistol` when firing on an empty magazine.
- **Knife:** CS2's `Weapon_Knife.*` events — `slash` (whiffed swing, `knife_slash1/2`), `hit` (slash hits a player, `knife_hit1/2`), `stab` (stab hits a player, `knife_stab`), `hitWall` (`knife_hit_01..05`, extracted as MP3 and played as-is) and `deploy` (`knife_deploy1`); your own attacks play 2D, other online players' swings are positional.
- **Draw / reload:** the SoundEvents named in the gun viewmodel clips, extracted as `weaponEvents` and played at their clip times — `Weapon_AK47.Clipout/Clipin/AddAmmo/BoltPull`, `Weapon_AK47.Draw/BoltPull_Q/WeaponMove1`; `Weapon_M4A1.Clipout/Clipin/AddAmmo/ClipHit`, `Weapon_M4A1.Draw/BoltForward_Q/BoltBack_Q`; `Weapon_DEagle.Clipout/Clipin/AddAmmo/Slideback/Slideforward/Draw` (some of these share files, e.g. `magazine_slide_01`; several M4/AK/Deagle ones are MP3 and played as-is).
- **UI tones:** kill ding, round-start beep and player-hurt beep are still tiny synthesized tones in `src/audio.js`.
- **Extraction:** `python tools/extract_sounds.py` reads the VPK sound resources named in the weapon / player / footsteps sound event files (`soundevents/game_sounds_*.vsndevts_c`), decodes the `.vsnd_c` files (v4 DATA header or v5 CTRL KV3; 16/8-bit PCM mixed to mono, trailing silence trimmed, short fades, peak normalised; MP3 streams are passed through as-is) and writes mono 16-bit WAVs (or MP3) + `index.json`. No extra Python packages are needed.
- **Fallback:** if `src/assets/sounds/` is missing, `Sound` logs a warning and keeps the synthesized noise shots / beeps.

## Game data extraction (`tools/`)

Offline readers for your own CS2 install: `vpk.py` (VPK index), `kv3.py` (KV3 v5 binary + LZ4/Zstd, including multi-block blobs whose later LZ4 blocks reference earlier output), `lz4b.py` (LZ4 block), `meshopt.py` (meshopt vertex/index decoders for MVTX/MIDX blocks), `vtex.py` (`.vtex_c` mip 0 → RGBA via Pillow's BCn decoders), `cs2res.py` (resource blocks / KV3 helper), `nmclip.py` (animation clip track decoding), `getclip.py` (extract + decode one rifle clip), `bake.py` / `bakeall.py` (pose the hitbox capsules per frame and write the data behind `src/poses.js`), `extract_agents.py` (agent skins + skeleton clips behind `src/assets/agents/`), `extract_weapons.py` (AK-47, M4A4, Desert Eagle and knife skins, rigid skin joints, and the first-person viewmodel skeleton / clips / weapon secondary animations behind `src/assets/weapons/`), `extract_sounds.py` (gunshots, hit feedback, footsteps, dry fire, knife sounds, draw/reload SoundEvents behind `src/assets/sounds/`), `extract_mirage.py` (greybox Mirage boxes in `src/mirage_data.js` from `maps/de_mirage.vpk`). The bake scripts expect the decoded skeleton and hitbox set in `extract/`, as produced during the first extraction (not needed for `extract_agents.py` / `extract_weapons.py` / `extract_sounds.py` / `extract_mirage.py`).

```
python tools/vpk.py "<CS2>/game/csgo/pak01_dir.vpk" get scripts/weapons.vdata_c weapons.vdata_c
python tools/extract_agents.py
python tools/extract_weapons.py
python tools/extract_sounds.py
python tools/extract_mirage.py
```
Sources used: `scripts/weapons.vdata_c` (weapon stats), `agents/models/ctm_sas/ctm_sas.vmdl_c` (hitbox set; also the SAS skin) and `agents/models/tm_phoenix/tm_phoenix.vmdl_c` (Phoenix skin), their material `.vmat_c` and texture `.vtex_c` files, `animation/skeletons/characters/worldmodel.vnmskel_c` and `animation/anims/world/rifle/_default_rifle/` idle, walk, run, crouch, jump and in-air clips (poses and skeleton animation), `weapons/models/ak47/weapon_rif_ak47.vmdl_c` / `weapons/models/m4a4/weapon_rif_m4a4.vmdl_c` / `weapons/models/deagle/weapon_pist_deagle.vmdl_c` / `weapons/models/knife/knife_default_ct/weapon_knife_default_ct.vmdl_c` with their material and texture `.vtex_c` files (weapon skins), `animation/skeletons/characters/viewmodel.vnmskel_c`, `animation/skeletons/weapons/{ak47,m4a4,deagle}.vnmskel_c` and `animation/anims/viewmodel/knife/_default_knife/*.vnmclip_c` / `rifle/rifle_ak/*.vnmclip_c` / `rifle/rifle_m4a4/*.vnmclip_c` / `pistol/pistol_deagle/*.vnmclip_c` (first-person viewmodel rig, animations and weapon-bone secondary animations), and `soundevents/game_sounds_weapons.vsndevts_c` / `game_sounds_player.vsndevts_c` / `game_sounds_footsteps.vsndevts_c` → the `sounds/weapons/...` (including `sounds/weapons/knife/...`, `ak47`, `m4a1`, `deagle`, `magazine_slide_01`, `movement3`), `sounds/player/...`, `sounds/physics/...` `.vsnd_c` files they list (sounds). Aim pitch is not data-driven in CS2 (code node `CNmAimCSNode`), so `AIM_PITCH` in `config.js` is an approximation. `src/assets/agents/`, `src/assets/weapons/` and `src/assets/sounds/` hold the extracted meshes, textures, clips and sounds from your own install (not bundled with the repository's Python tools). The Mirage extractor reads `maps/de_mirage.vpk` (`maps/de_mirage/world_physics.vmdl_c` collision mesh + convex hulls and `maps/de_mirage.nav` navmesh) and needs numpy and zstandard.
