# Duel Trainer (Three.js)

Browser-based aim and movement trainer that mimics tactical-shooter mechanics: Source-style movement, counter-strafing, spray patterns, first-shot accuracy, and tunable bots.

## Run

```
python serve.py
```
Then open http://localhost:8124 and click **Play**. Mouse capture uses raw input when the browser supports it, so your in-game sensitivity carries over 1:1 (yaw 0.022).

**Fullscreen / Ctrl+W:** in Chrome and Edge the game goes fullscreen on Play and enables the Keyboard Lock API, so the browser's own shortcuts (Ctrl+W while crouching with Ctrl and moving forward, Ctrl+T, Ctrl+N...) reach the game instead of closing the tab; `Esc` opens the menu and leaves fullscreen, giving the shortcuts and window back. Turn it off with **You → Fullscreen** (a checkbox that is hidden in browsers without Keyboard Lock — use `C` to crouch there, since pages cannot cancel Ctrl+W).

### CS2 parity (FOV, speeds, crouch)

- **FOV:** the game camera uses CS2's `fov 90` (Source convention: horizontal at 4:3, expanding horizontally on wider windows, vertical stays 73.74°) in every mode. The first-person viewmodel (weapons + arms) uses CS2's default `viewmodel_fov 60` (horizontal at 4:3 → 46.83° vertical), rendered in its own scene.
- **Movement speed:** run = the weapon's `m_flMaxSpeed` from CS2's `scripts/weapons.vdata_c` (AK-47 215, M4A4 225, Desert Eagle 230 u/s). `Shift` walks at ×0.52 (AK 111.8, M4A4 117, Deagle 119.6); crouching caps at ×0.34 (AK 73.1, M4A4 76.5, Deagle 78.2), blended with the duck amount as in CS2 and ignoring the walk key while ducked (crouch-walking is never compounded). Player, duel/spectate bots, AI-duel brains and site-round behaviours all go through the same `Body.simulate` and the same stance caps; the walk limit also drives walking inaccuracy and bot pace (site clear/sweep speeds are derived from `maxSpeed × 0.52`). Ground acceleration uses `max(250, wishSpeed)` (CS2/CS:GO's acceleration scale) so low wish speeds such as crouch-walking can actually accelerate from standstill.
- **Crouch:** one `Body` for everyone: hull 72 → 54, eye height 64 → 46, duck / stand-up time and the hidden crouch-stamina slowdown, the same air crouch (hull shrinks from the feet up for crouch-jumps), and jumping works while ducked (as in CS2: you jump crouched). Bots in site rounds and AI duels use the same `duckTick`; player and bots share weapon accuracy/recoil crouch rules. The stamina numbers, tagging (`MOVE.tag`) and aim pitch on hitboxes remain approximations (not measured from CS2).
- **Shooting (`src/weapon.js`, `RECOIL` / `WEAPONS` in `src/config.js`):** one `WeaponState` for the player and bots, following CS2's `C_CSWeaponBase` / `FX_CalculateSpread` pipeline:
  - **Data from CS2:** spread, inaccuracy stand / crouch / move / fire / jump / jump-initial / jump-apex / land / ladder / reload, recovery times (stand, crouch, Final, transition bullets), recoil angle / variance / magnitude / variance / seed, cycle time, range & range modifier, damage, armor ratio, headshot multiplier, max speed — all read from `scripts/weapons.vdata_c` for the AK-47, M4A4 (vdata `weapon_m4a1`) and Desert Eagle.
  - **Inaccuracy:** `m_fAccuracyPenalty` (in 1/1000 rad) sits at the posture baseline (stand, crouch, or stand + `jump` while airborne, + reload inaccuracy), raised instantly when the new baseline is higher and otherwise decaying exponentially with the recovery time (`0.1^(dt/τ)`, τ = crouch / stand → Final over the transition bullets, ×4 in the air). Each shot adds `inaccuracyFire`; landing adds `inaccuracyLand`. `GetInaccuracy` = penalty + movement term (speed remapped from 0.34 to 0.95 × max speed, linear; `factor^0.25` while crouched) + airborne term (`jumpApex` for |vz| ≤ 200, blending to `jumpInitial` at 800), clamped to 1 rad.
  - **Spread:** two independent uniform disks — the inaccuracy radius and the weapon's intrinsic `m_flSpread` — sampled and summed as a vector on the view plane, then `atan` onto yaw/pitch.
  - **Recoil / spray:** the spray pattern kicks aim punch per bullet (degrees; the view follows 45% of it, like `view_recoil_tracking`, bullets follow all of it); when firing pauses for more than 1.1 × cycle time the recoil index decays as `exp(-2 ln10 dt)` and snaps to 0 at 0.1 (pattern and recovery restart), and the aim punch decays exponentially (8/s) with a linear term (18°/s). The AK-47 and M4A4 patterns are the published per-bullet measurements (median bullet offset minus view angle over pro demos, SamGu-NRX/cs2-stats); CS2's own 64-shot table is generated in code from `m_nRecoilSeed`, which is kept in the data but not used to regenerate it. The Desert Eagle pattern is still an approximation.
  - **Aim punch when hit (flinch, `AIM_PUNCH` in `src/config.js`):** from CS2/CS:GO's `CCSPlayer::TraceAttack`. A chest or stomach hit kicks the victim's aim up by `0.1 × pre-armour damage` with no armor, and `0.005 ×` (20× less) while any kevlar is left, clamped at 4° (AK-47: 3.6° vs 0.18°). A headshot without a helmet adds `0.5 ×` headshot damage (clamp 12°); with a helmet it adds nothing. Arms, legs and neck add nothing. The kick is a separate offset that decays as `exp(-18 dt)` (`view_punch_decay`, gone in about 0.2 s); it moves the camera and the victim's next bullets and is applied to the player (bots / online shooters), bots hit by the player or other bots, AI-duel bots and the spectate POV.
  - **Not modelled (off by default in CS2 matchmaking):** strafing and turning inaccuracy (`sv_strafing_inaccuracy_enabled` / `sv_turning_inaccuracy_enabled` default false). The bot/AI training numbers elsewhere in this README were measured before the shooting and movement-speed changes above.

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
| `src/config.js` | All tuning: movement constants, weapons (damage, inaccuracy, recoil patterns), bot presets |
| `src/physics.js` | AABB world, ray casts, Source-style movement (friction, accel, air strafe, step-up) |
| `src/weapon.js` | Fire rate, ammo, recoil pattern + punch decay, movement/fire inaccuracy, damage model |
| `src/hitboxes.js` | CS2's 19 hitbox capsules, animation blend (idle / walk / run / crouch, jump takeoff, in-air, crouched in-air, 4 directions) plus approximate aim pitch, ray-capsule hit test, capsule body for bots |
| `src/poses.js` | Capsule positions baked from CS2's rifle animation clips (generated, don't edit) |
| `src/bot/` | Bot AI, one module per job: perception (sight, tracking memory, movement complexity), targeting (head or body), aim spring, learned spray model, movement, view, threat map (`knowledge.js`) and site behaviours (`behaviors/`: hold, clear, rush). See `src/bot/README.md` |
| `src/nav/` | `navgrid.js`: walkable grid (32-unit cells, stacked floors, steps, drops, crouch-jumps), A*, path smoothing. `follow.js`: walks a body along a path. `visibility.js`: who sees whom between spots (cached in IndexedDB) |
| `src/meta/` | `geometry.js`: per-spot map metrics and site entries. `heatmap.js`: the H / K overlays. `learner.js`: the learned meta. `lab.js`: the Meta lab batch runner |
| `src/maps.js` | Grey-box maps and duel setups (+ a self-check that each setup's sightlines work) |
| `src/quarry.js` | Quarry: an original two-site map (A / B sites, long, mid with doors and a CT bridge, catwalk, B tunnels, underpass) built from a 64-unit height grid; 7 duel setups, named areas, site-round spawns and sites |
| `src/basin.js` | Basin: an original one-site map. An open plain (about 2300 × 1200 u) with the bomb site on it (crates, stacks, low walls, a boulder, a hut with doors and a window, a tower with a head-glitch parapet, a hill, a site platform). CTs reach the plain first (5.5 s, site 6.4 s); Ts come in through three chokepoints (Gate ~8 s, Canyon 8–12 s, East ledge with a drop 8–12 s, depending on the spawn), before CTs can reach the forward spots (tower 9.3 s, hill 9.4 s, T-side chokes 10–11 s). 3 duel setups |
| `src/gridmap.js` | Helpers for maps built on a cell height grid (used by Basin) |
| `src/main.js` | Game loop (64 tick, interpolated rendering), modes (duel, spray lab, counter-strafe, spectate), shooting, cameras, HUD, stats |
| `src/agents.js` | CS2 agent skins: loads `src/assets/agents/` (models, skeleton, textures, rifle animation clips) and skins the bot bodies on the same clips that pose the hitbox capsules (third-person bots: SAS for blue/CT, Phoenix for orange/T; capsule bodies remain as a fallback if the assets are missing) |
| `src/assets/agents/` | Extracted agent skins (`ctm_sas`, `tm_phoenix`) and shared clip data, generated by `tools/extract_agents.py` from your own CS2 install (~6.9 MB: third-person + first-person arm meshes, 1024 px color/normal and 512 px ORM textures, 29 clips) |
| `src/weapons.js` | CS2 weapon skins: loads `src/assets/weapons/` (default AK-47 and M4A4 world models + textures) and makes mesh instances for the first-person viewmodel and for the guns bots hold on their `wpn` bone |
| `src/assets/weapons/` | Extracted default weapon skins (`ak47`, `m4a4`), generated by `tools/extract_weapons.py` from your own CS2 install (~5.7 MB: meshes + color/normal/ORM textures) |
| `src/audio.js` | WebAudio sound kit: plays the extracted CS2 samples (positional gunshots, hit feedback, footsteps, dry fire) with panners, plus the menu/UI beeps; falls back to synthesized sounds if the samples are missing |
| `src/assets/sounds/` | Extracted CS2 sounds (`index.json` + 29 mono WAV files, ~2.8 MB), generated by `tools/extract_sounds.py` from your own CS2 install |
| `src/net/` | Online play: `online.js` (room, rounds, hits), `remote.js` (another player, interpolated) |
| `serve.py` | Static server, online rooms (WebSocket relay), optional public link |
| `src/ui.js` | Menu and settings binding |

## Spectate mode

Two bots (blue with an M4A4, orange with an AK-47) fight on the duel map and setups. One holds the player's spot, the other walks the bot path and peeks (or jiggles); they swap every round. Pick each bot's skill under **Spectate** in the menu, or press `B` while spectating to open the tuning panel: every bot parameter as a slider, separately for blue and orange, applied live while the round keeps running (`B` or the button goes back, `Esc` opens the menu). Moving a slider switches that bot to its own Custom profile.

Cameras: `1` / `2` blue / orange POV, `3` free camera (`WASD` fly, `Space` / `Ctrl` up/down, `Shift` fast), `Mouse1` / `Mouse2` cycle forward / back. `T` toggles slow motion (0.25×). The free camera jumps to an overview of each new setup, and shows each bot through walls (`X`) and its aim line from the eyes to the first wall (`L`; solid while it sees the other bot).

### Site rounds

Pick the **Spectate** mode: the menu then shows only its settings. **Rounds: Bomb plant** (the default) and a **Map**: Basin (one open site) or Quarry (A and B). **Bots per side** sets 1v1 up to 5v5. Blue is always the CTs (M4A4, the CT skill preset), orange always the Ts (AK-47, the T skill preset). Ts spawn at T spawn and take the site, CTs spawn at CT spawn and hold it. **Side balance:** the AK-47 kills with one headshot through a helmet and the M4A4 doesn't, so with full armour on both sides Ts won about 61%. Like a T economy that can't always afford it, each T has a helmet only 30% of the time (CTs always do); that brings Ts to 49.7% over ~700 test rounds (Basin 1v1, 3v3, 5v5 and Quarry 3v3). Holding the Ts in spawn longer was tried and made it worse (CTs who wait longer hold their angles worse). The constant is `T_HELMET` in `src/main.js`.

- **Teams:** each bot fights the nearest enemy it can see (a new target means a new reaction time). Bullets pass through teammates. A bot that sees an enemy calls it out: its teammates' threat maps get a blurred contact there. The Ts share one plan (entry + clear / rush); each extra T has a 30% chance to split through another entry. Each CT holds a different spot (at least 300 u apart).
- The attacker **clears** (danger-avoiding route, stops at corners to pre-aim, edges out at walking pace, or swings wide) or **rushes** (shortest route, full speed), through one entry.
- The defender **holds** a spot: still, crosshair where the enemy would first appear; hurt after a fight, it falls back to cover and re-holds somewhere else.
- **Plant**: any T, 3 s in the site without getting shot or fighting. Then the Ts hold spots around the site and the CTs retake (clear or rush) toward the bomb: one CT must stay 5 s on it to **defuse** before it goes off (30 s). Ts win when all CTs are dead or the bomb goes off; CTs win when all Ts are dead before a plant, on a defuse, or when 75 s pass with no plant.
- **Cameras:** `1` / `2` cycle through the blue / orange bots' POVs, Mouse1 / Mouse2 through every camera, `K` through each bot's threat map.
- Each bot has a **threat map**: where it believes the enemy is. It starts from the routes / likely spots, is cleared by what the bot looks at, and jumps to gunshots and running footsteps. Attackers remember the ground they've seen empty and sweep peek points one by one when they step through a chokepoint, coming back to angles they've left open.

Free-camera overlays: `N` nav grid and the bots' paths, `K` a bot's threat map (red = threat, green = cleared, cyan = checked angles, magenta = current aim), `H` heat maps (exposure, head-only cover, angles, escape distance, what each spot watches on A / B, learned hold spots, where fights happen).

### Aim calibration
Spectate → Rounds → **Aim calibration**, on the Aim range map (`src/aimcal.js`). One shooter bot (AK-47, the Blue preset) stands still and takes 10 targets one after the other: 5 standing (two on platforms) and 5 strafing, 8 to 30 m away, spread so it has to flick. It never reloads, and it gives up on a target after 6 s.

- **Markers** (M: simple → detailed → off): simple shows a green ring where the bot wants to aim (the target as it perceives it, late by its delay) and its crosshair with a short trail. Detailed adds where its hand is heading (wanted point + the error it hasn't noticed yet) and where the target really is.
- **Stats:** reaction, first hit, time to kill, accuracy and headshot kills, for still and moving targets. Times count from the moment it sees the target.
- **Tuning:** B opens 5 plain sliders (reaction time, aim delay, aim speed, aim error, hand shake) while it keeps shooting; "Show all settings" brings back the full list. Aim speed moves the far and close spring speeds together. Stats restart whenever the shooter's settings change; R restarts them by hand.

### AI duel (trained, genetic)
Spectate → Rounds → **AI duel**, on the Lane map: a straight open corridor, 25 m wide, with the two bots spawned on the centre line 5 to 40 m apart, facing each other (`src/ai/`).

- **Fixed raw skill:** reaction, tracking delay, aim motor and spray control come from `AI_AIM` in `config.js` (your aim calibration). The AI never changes them.
- **What the AI decides**, 32 times a second, with a small recurrent neural network (54 inputs → 24 → 17, `ai/brain.js`):
  - sideways: left, right, let go, or stop (counter-strafe); this and the forward choice are rolled from the network's odds, so it can be unpredictable on purpose;
  - forward: forward, back or nothing;
  - walk, crouch, jump;
  - where on the enemy to aim, as an X,Y point: sideways up to 20 units from its centre line, and a height that follows the body parts (0 feet, 0.2 shins, 0.4 pelvis, 0.55 stomach, 0.72 chest, 0.95 head, 1 top of the head), so a height means the same part standing or crouched. It sees where the enemy's feet, shins, pelvis, stomach, chest, head and both shoulders are on its screen relative to its crosshair, as it perceives them (late by its tracking delay). The aim motor then gets the crosshair there with its usual delay and error;
  - shoot. The hand still only fires once the crosshair is where the bot believes the target is.
  - 4 memory values, which it writes and reads back on its next decision.
- **What it sees:** the enemy as it perceives it (only after its reaction time, late by its tracking delay, including whether the enemy is accurate right now), its own movement and accuracy, crosshair error, recoil, health, damage dealt, recent shots and hits, time since its last shot, round time, a 0.6 s clock, its crouch speed (stamina), and where the enemy is aiming relative to it: sideways and up/down in degrees, and how fast that's changing. It also gets its own and the enemy's speed compared with the accurate-speed limit (1 = at the limit), so it can tell how close a counter-strafe is to done. The enemy-aim reading is late by the tracking delay and blurred by about 1°. Blinding a trained champion to it drops its win rate from 61% to 46%, so it relies on it.
- **Training** (`ai/evolve.js`, panel in the menu): evolution strategies.
  - The champion network is copied 48 times with small mirrored changes (±).
  - All copies play the same 28 rounds (same spawns and opponents), so luck mostly cancels out. The opponents are 3 scripted styles from `AI_SCRIPTED` (yardstick, stand-and-tap, wide strafer), the champion itself, and the hall of fame (a past champion every 5 generations, last 20 kept).
  - Score per round = damage dealt / 100 + 2 for a kill. A draw or just surviving earns nothing. Scores are turned into ranks.
  - The champion moves toward the changes that ranked well (Adam optimiser).
  - Rounds run in Web Workers (`ai/worker.js`, one per core minus two), at about 5,000–6,000 duels/s on 16 cores. A worker that fails or stops answering is replaced.
  - The chart shows the champion's win rate against the scripted yardstick. This is measured separately and is not part of the score.
  - Everything is saved in this browser, with export/import as JSON.
  - Results: before crouching took time, it reached ~66% against the yardstick, mostly by standing still and spamming crouch. With crouch stamina and the enemy-aim sense, a fresh run reaches ~61–62% after ~300 generations. It stands, crouches about once a second, taps, and doesn't strafe.
  - **Train against** (menu): *Mixed* (the scheme above) or *Only the simple ADAD bot*. That bot (`adad` in `AI_SCRIPTED`) strafes one way for 0.3 s, counter-strafes, takes one accurate shot, then strafes the other way, about 2 shots a second. In that mode every round is against it, and the chart measures against it. A fresh run reached ~65% after ~200 generations and ~67% at 410, against 56% for the scripted stand-and-tap bot. It wins by standing, crouching about twice a second and tapping. It doesn't time its shots for the ADAD bot's stops. Adding the speed-vs-accurate-limit inputs didn't change that: a fresh run reached ~65% at 430 generations, 36% of its shots landed during the ADAD bot's stops, which take up 38% of the fight, and it still never moves.
  - With the X,Y aim point, kill-based score and tagging (fresh run, only vs the ADAD bot, 451 generations): kills it in 70% of rounds, dies in 30%, never draws, 83 damage per round, 38% accuracy (the ADAD bot: 30%). It aims low, at about half body height: a quarter of its hits land in the legs, which slow the ADAD bot most. It still stands and crouches rather than strafing, and still doesn't time shots for the ADAD bot's stops.
  - With the full body-point inputs (fresh run, only vs the ADAD bot, 482 generations): kills it in 53% of rounds, dies in 46%, 75 damage per round, 23% accuracy. Slower to learn and weaker than the head-and-feet version at the same point (70%). It aims around the pelvis and half its hits land in the legs. Trained on to 1,000 generations, the chart stayed flat at ~55–59% from about generation 450. The final check: 61% kills, 38% deaths, 77 damage per round, 24% accuracy. It aims even lower (around the shins on average), with 41% of hits in the legs.
  - **Method** (menu): *Evolution strategies* (above) or *Arena*. In the arena, 50 brains duel every other one twice per generation (same spawn, sides swapped; 2,450 duels). Each also plays the same 24 rounds against the scripted bots (6 each of yardstick, stand-and-tap, wide strafer, ADAD), so it can't forget styles that aren't in the population. That's 3,650 duels per generation, about 1.2 s. Scores are the same as above, averaged over its rounds. The best 10 survive unchanged. The other 40 are children of two survivors (better-ranked parents picked more often): each hidden neuron comes whole from one parent, then every weight gets a small random change. The champion is the generation's best. The first arena generation is built from the current champion and changed copies of it. In the arena, "Train against" only picks the bot the chart measures against.
  - First arena run (300 generations from the ES champion at generation 1,000): the arena champion beats its starting champion head to head (55% kills vs 44% deaths). It got worse against the scripted bots, though: ADAD 55% kills (start: 60%), mixed yardstick 45% (start: 52%). The bots learn to beat each other, not bots they never meet.
  - Arena with scripted rounds vs pure arena (200 generations each, same start bot, kills/deaths %):

    | | ADAD | Yardstick | Stand-and-tap | Strafer | vs start bot |
    |---|---|---|---|---|---|
    | Start bot | 50/50 | 48/51 | 45/55 | 46/52 | |
    | Pure arena | 46/53 | 45/54 | 44/56 | 39/60 | 48/50 |
    | With scripted rounds | 50/49 | 44/55 | 46/54 | 45/54 | 53/44 |

    The scripted rounds stop the slide against the scripted bots, and that champion beats the start bot. Gains are small in 200 generations, and differences of a few points are within noise (300–600 rounds each).
  - **Hunter vs survivor** (Method menu): two populations of 50 brains with opposite jobs. The survivor can't shoot; it scores for the time it stays alive (1 for lasting the 8 s round) plus half the share of health it kept. The hunter scores 1 plus the share of the round left when it kills (so faster kills score up to 2), plus half its damage / 100. Each generation every hunter meets 20 survivors. In each population the best 10 survive and parent the other 40, as in the arena. The chart shows two lines, both against scripted bots they never train against: the best hunter's kill rate against the scripted wide strafer that doesn't shoot (blue), and the best survivor's survival rate against the scripted stand-and-tap bot (orange). In Spectate, the blue bot is the champion hunter, the orange bot the champion survivor, and the survivor wins by lasting the round.
  - First hunter-vs-survivor run (400 generations): hunters kill in 93–98% of rounds, in about 2.1 s. Kill time against the scripted dodger fell slightly, from 2.4 to 2.2 s. The survivor learned to move (55% of the time) and jump a lot (in the air 62% of the time). Against the champion hunter it lasts 2.16 s on average, against 2.10 s for the scripted strafer, 1.98 s for the ADAD bot and 1.76 s standing still. In this simulation dodging buys at most about 0.4 s: the bots' aim tracks a moving target well.
  - Strafing head start (`ai/imitate.js`, off by default: `HEAD_START` in `ai/evolve.js`): the network first learns to copy the scripted bots' fight choices (90% agreement), then evolves from there. It levelled off lower (56–59%) and drops most strafing. In this simulation strafing doesn't win: the scripted strafer and the stand-and-tap bot are 50/50 over 1,500 rounds, so evolution has no reason to keep it.
- **Tagging** (all players and bots, `MOVE.tag` in `config.js`, `Body.tag`): getting shot slows you. A hit multiplies your speed at once and caps your top speed the same way: × 0.75 for head, neck, chest or stomach, × 0.85 for arms, × 0.6 for legs. Running at 250, a chest hit drops you to 188 and you're back to 95% speed in about 0.3 s; a leg hit drops you to 150, back in about 0.4 s. (Softened from × 0.5 / 0.7 / 0.3; bots trained before that change trained with the stronger slowdown.) These are approximations, not values measured from CS2.
- **Crouch stamina** (all players and bots, `MOVE.duck*` in `config.js`, `Body.duckTick`): a full crouch or stand-up takes 0.2 s. Every press or release uses some of a hidden 0..1 stamina, which refills over time. Above 60% there's no slowdown, so crouching to dodge now and then is free (once a second stays at full speed forever). Below that, crouching and standing up get slower, down to a quarter of the speed. Hard spam (every 0.15 s) gets 4 quick crouches, then the head barely dips. Eye height and hitbox pose follow the crouch amount; hull, speed and accuracy count as crouched past half-way. The AI can feel its own crouch speed (one input). These are approximations, not values measured from CS2.
- **Watching:** the blue bot is the current champion, re-read every round. It plays one of the scripted styles, itself or the oldest champion ("Champion plays" in the menu). The HUD shows what each brain is deciding.

`src/three.js` re-exports three.js so workers (which can't use the page's import map) load the same copy as the page.

### Meta lab

The **Meta lab** in the menu runs hundreds of site rounds on the chosen map (Quarry or Basin) without drawing them (about 10 rounds per second). Both bots choose hold spots and attack plans from what they've learned so far (Thompson sampling over decayed win/loss counts, ×0.998 per round), so they keep exploring uncertain choices and exploit good ones; popular spots and routes also become what the other side expects. Results are saved in the browser (IndexedDB), and can be exported / imported as JSON or reset. Bots in spectate use the learned meta with probability **Uses the learned meta** (`metaKnowledge`).

## Adding things

- **Site rounds on a new map**: give it `areas` (named rectangles), `spawns: { attack, defend }` (no spawn may see the other side's; the map check warns) and `sites: { A: areaKey, B: areaKey }`, as in `quarry.js`. For a site out in the open, also list its chokepoints (`siteEntries`, with `side: 'T' | 'CT'`) and how far from the site defenders may hold (`holdMargin`), as in `basin.js`. Then add it to the Site map lists in `index.html`. The nav grid, sight lines, metrics and entries are computed on load.
- **New duel setup**: add an entry to `setups` in `maps.js` (or `quarry.js`; cells convert with `at(cx, cz)`) (player hold/cover spots, bot path from hidden home to peek spot). Check the console for `Setup problems` on load.
- **New weapon**: add to `WEAPONS` in `config.js`; the pattern is cumulative `[pitchUp, yawRight]` degrees per bullet.
- **New bot behaviour**: movement roles in `src/bot/movement.js` (pick the role in `Game.startRound`); aim / spray / head-or-body logic in their own modules under `src/bot/`.

Weapon stats (damage, armor, range, fire rate, speed, spread, inaccuracy, recovery, recoil parameters) are taken from CS2's `scripts/weapons.vdata_c`, and the accuracy / spread / recovery / decay rules follow CS2's `C_CSWeaponBase` pipeline (see *CS2 parity* above). AK-47 and M4A4 spray patterns are published per-bullet measurements from [SamGu-NRX/cs2-stats](https://github.com/SamGu-NRX/cs2-stats) (`app/src/stats/recoil.ts`, median over pro demos). The Desert Eagle pattern and the bot presets are still hand-tuned approximations. Tune everything in `config.js`.

## Agent skins

Bots (duel opponent, spectate bots, strafe dummies, online players, aim calibration shooter) are drawn with the two default CS2 agent models instead of the hitbox capsules: **SAS** for blue / CT-side bots (`ctm_sas`) and **Phoenix** for orange / T-side bots (`tm_phoenix`); other colours (online players) pick the closer one. Each bot gets its own skinned meshes, skeleton and gun (a box mounted on the animated weapon bone `wpn`), while hit detection still uses the same animation clips to place the 19 hitbox capsules, so what you see and what gets hit stay in sync. The first-person viewmodel is unchanged.

- **Meshes and textures:** third-person body + default gloves of each agent (mesh groups `thirdperson_default`, the default mesh group mask of the model) and its first-person arms / gloves / sleeves (`firstperson_*` embedded meshes, used by the first-person viewmodel), with materials and textures from the same install: color map, normal map (decoded from CS2's hemi-octahedron RG encoding), and packed ORM (R = AO, G = roughness from the anisotropic-gloss map or the normal map's B channel, B = metalness).
- **Animation:** the same world-model rifle clips that pose the hitbox capsules (`idle`, `walk_*`, `run_*`, `crouch_*`, `idle_crouch`, `jump_*`, `inair_*`, `inair_crouch_*`; 29 clips, 64 bones shared by both agents) are blended with the exact weights and cycle phase of `Animator` in `src/hitboxes.js`, then applied to the agent skeleton, plus the `AIM_PITCH` torso/head/arms bend from the bot's aim pitch.
- **Extraction:** `python tools/extract_agents.py` reads your CS2 install (default `K:\SteamLibrary\steamapps\common\Counter-Strike Global Offensive\game\csgo\pak01_dir.vpk`, or pass `--cs2 <path>`), decodes the embedded meshes (meshopt vertex/index streams), skeleton, materials, textures and clips, and rewrites `src/assets/agents/` (`anim.json` + `anim.bin`, `<agent>/model.json` + `model.bin`, `textures/*.jpg`). It needs Pillow and numpy (`pip install pillow numpy`); `zstandard` is only needed for the tiny zstd-compressed tool buffers, which the third-person meshes don't use. Agent ids can be passed as arguments (default `ctm_sas tm_phoenix`); the simulator loads the two in `AGENT_IDS` in `src/agents.js` and picks between them by bot colour/heuristic (`agentForColor`).
- **Without the assets:** if `src/assets/agents/` is missing or fails to load, `BotView` logs a warning and keeps drawing capsule bodies; nothing else changes.

## Weapon skins (AK-47, M4A4)

The default AK-47 and M4A4 skins from the same install replace the box rifles:

- **First-person viewmodel:** the player's (or spectated bot's) primary rifle is the real AK-47 / M4A4 model with its textures, held by the agent's first-person arms, hands and sleeves (SAS for the player / CT-side bots, Phoenix when looking out of a T-side bot). The arms are skinned on the same rifle clips + aim pitch as the hitbox rig, so they take the stance, run, crouch and jump poses, while the gun (on the `wpn` bone) is pinned to the viewmodel framing so it stays steady; the muzzle-flash marker sits at the extracted muzzle tip. The desert eagle stays the box gun.
- **Bots:** a bot holding `rifle` (AK-47: orange/T-side bots, the duel opponent) gets the AK-47 mesh, and `rifle2` (M4A4: blue/CT-side bots) gets the M4A4 mesh, hung on the animated `wpn` bone (meshes are extracted in the weapon-bone frame, barrel along +X). The box gun remains as the fallback when the weapon or agent assets are missing.
- **Extraction:** `python tools/extract_weapons.py` reads the default world models `weapons/models/ak47/weapon_rif_ak47.vmdl_c` and `weapons/models/m4a4/weapon_rif_m4a4.vmdl_c` (highest-detail body mesh, `body_hd`), decodes their meshes and textures (color and normal up to 2048 px, packed ORM up to 1024 px: R = AO, G = roughness from the rough texture's R channel, B = metalness from its G channel), and rewrites `src/assets/weapons/` (`index.json`, `<id>/model.json` + `model.bin`, `textures/*.jpg`). Same dependencies as `extract_agents.py` (Pillow, numpy). The M4A4 material is a KV3 v4 block, so the script picks its textures by role from the material's string table instead of parsing the KV3.

## Sounds

The simulator's sound kit comes from CS2's own sound events (extracted into `src/assets/sounds/`):

- **Gunshots:** AK-47 (3 samples), M4A4 (4, from `Weapon_M4A1.Single`) and Desert Eagle (2), picked at random per shot with slight pitch variation; bots' / other players' shots are positional (WebAudio HRTF panner) and switch to the matching distant sample beyond ~45 m (1800 u). First-person / spectated-POV shots play dry (no panner).
- **Hit feedback:** CS2's attacker feedback sounds — headshot with helmet (`headshot_armor_e1`), headshot without helmet, armoured body (`kevlar_*`) and flesh (`mud_impact_bullet*`), chosen from the victim's armour / helmet state; the bot POV hit marker uses the same sounds.
- **Footsteps:** 6 concrete footstep samples (`CT_Default.StepLeft` list) with random pitch, positional, for running bots.
- **Dry fire:** `clipempty_rifle` / `clipempty_pistol` when firing on an empty magazine.
- **UI tones:** kill ding, round-start beep and player-hurt beep are still tiny synthesized tones in `src/audio.js`.
- **Extraction:** `python tools/extract_sounds.py` reads the VPK sound resources named in the weapon / player / footsteps sound event files (`soundevents/game_sounds_*.vsndevts_c`), decodes the `.vsnd_c` files (v4 DATA header or v5 CTRL KV3; 16/8-bit PCM mixed to mono, trailing silence trimmed, short fades, peak normalised; MP3 streams would be passed through as-is) and writes mono 16-bit WAVs + `index.json`. No extra Python packages are needed.
- **Fallback:** if `src/assets/sounds/` is missing, `Sound` logs a warning and keeps the synthesized noise shots / beeps.

## Game data extraction (`tools/`)

Offline readers for your own CS2 install: `vpk.py` (VPK index), `kv3.py` (KV3 v5 binary + LZ4), `lz4b.py` (LZ4 block), `meshopt.py` (meshopt vertex/index decoders for MVTX/MIDX blocks), `vtex.py` (`.vtex_c` mip 0 → RGBA via Pillow's BCn decoders), `cs2res.py` (resource blocks / KV3 helper), `nmclip.py` (animation clip track decoding), `getclip.py` (extract + decode one rifle clip), `bake.py` / `bakeall.py` (pose the hitbox capsules per frame and write the data behind `src/poses.js`), `extract_agents.py` (agent skins + skeleton clips behind `src/assets/agents/`), `extract_weapons.py` (AK-47 and M4A4 skins behind `src/assets/weapons/`), `extract_sounds.py` (gunshots, hit feedback, footsteps, dry fire behind `src/assets/sounds/`). The bake scripts expect the decoded skeleton and hitbox set in `extract/`, as produced during the first extraction (not needed for `extract_agents.py` / `extract_weapons.py` / `extract_sounds.py`).

```
python tools/vpk.py "<CS2>/game/csgo/pak01_dir.vpk" get scripts/weapons.vdata_c weapons.vdata_c
python tools/extract_agents.py
python tools/extract_weapons.py
python tools/extract_sounds.py
```
Sources used: `scripts/weapons.vdata_c` (weapon stats), `agents/models/ctm_sas/ctm_sas.vmdl_c` (hitbox set; also the SAS skin) and `agents/models/tm_phoenix/tm_phoenix.vmdl_c` (Phoenix skin), their material `.vmat_c` and texture `.vtex_c` files, `animation/skeletons/characters/worldmodel.vnmskel_c` and `animation/anims/world/rifle/_default_rifle/` idle, walk, run, crouch, jump and in-air clips (poses and skeleton animation), `weapons/models/ak47/weapon_rif_ak47.vmdl_c` / `weapons/models/m4a4/weapon_rif_m4a4.vmdl_c` with their material and texture `.vtex_c` files (weapon skins), and `soundevents/game_sounds_weapons.vsndevts_c` / `game_sounds_player.vsndevts_c` / `game_sounds_footsteps.vsndevts_c` → the `sounds/weapons/...`, `sounds/player/...`, `sounds/physics/...` `.vsnd_c` files they list (sounds). Aim pitch is not data-driven in CS2 (code node `CNmAimCSNode`), so `AIM_PITCH` in `config.js` is an approximation. `src/assets/agents/`, `src/assets/weapons/` and `src/assets/sounds/` hold the extracted meshes, textures, clips and sounds from your own install (not bundled with the repository's Python tools).
