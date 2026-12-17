# Duel theory (v2)

How a CS2-style 1v1 is won, built on experiments. It covers how a duel works, positioning, crosshair placement, fighting, and adapting to an opponent. It ends with a complete game style, "the doctrine", and what the bots should change.

**Version 2.** Version 1 was a layered model written from the bot rules. This version was tested:

- **Offline models** of CS2's weapon code (`research/*.mjs`).
- About **140 000 simulated duels** between Hard bots in a controlled lab (`src/lab/duellab.js`).

Every number below comes from `research/RESULTS.md` (cited as **[R§n]**). Each claim is marked:

- **Measured:** shown by the experiments.
- **Derived:** follows from geometry or the weapon maths.
- **Hypothesis:** human-factors reasoning the simulation can't test yet.

---

## 0. The whole theory on one page

**The race.** A duel is a race to land lethal damage first. Your time is

**T = detect + react + correct + stop + deliver**

You win by making your T shorter, theirs longer, or by not racing at all. What v2 adds is *how much* each part weighs:

| Lever | Worth | |
|---|---|---|
| Crosshair exactly on the head when they appear, vs anywhere else | ~200 ms of reaction, about +40 points at 15 m | Measured |
| Holder aims where the peeker will be after its reaction (lead), not at the edge | peeker's win rate 31% → 10% | Measured |
| Holding an off-angle the peeker didn't pre-aim | peeker's win rate 49% → 29% (3° is enough) | Measured |
| Exposure lead (the one nearer the corner shows first) | 60–130 ms to the deeper player | Measured |
| Moving your head at the moment of contact (crouch / side step) | 50% → 88% at 8 m against a static opponent | Measured |
| 2–3-round bursts instead of full-reset taps | +17 to +34 points at 12–22 m | Measured |
| Never turning away mid-fight | +18 points (the bots' biggest flaw) | Measured |
| Bait on one side, appear on the other | +16 points | Measured |

**The seven laws.**

1. **Contact on your crosshair.** Placement is binary: on the head, or paying ~200 ms. Make every contact happen exactly where you aim, and deny the enemy the same.
2. **Far from the corner, fast past it.** Whoever is nearer the shared corner shows first. Hold deep, peek from deep, cross fast.
3. **Aim where they will be, not where they appear.** Lead your hold by the distance they move during your reaction.
4. **Desync.** Be accurate when the enemy's information about you is stale. Move your head the instant they commit, and stop when their aim is off you.
5. **Shoot in the rhythm your accuracy allows.** Spray close, 2–3-round bursts at mid range, quick single shots far. Never wait for a full accuracy reset. Head, except against erratic movers up close.
6. **Commit or leave before contact.** Escape is decided before the peek. Once the race has started, turning away loses more than fighting.
7. **Be unreadable.** Every approach has a counter. Mix them, move their crosshair with bait, and never appear twice where they expect you.

**The doctrine** (section 9) is these laws played together:
- **Holder:** off-angle, deep, crosshair on the stop point at head height.
- **Peeker:** knows the spot or baits it, peeks running from deep, side-steps / crouch-bursts on contact.
- **Both:** burst by range, always fight once committed.

Played in both roles it wins **68.5%** of its duels against the current bots (they win 28.5%). Against itself it's **50/50**: neither role is favoured when both sides play well **[R§9]**.

---

## 1. The race, measured

### 1.1 The terms

| Term | What it is | Typical size (Hard bot) | What shortens it |
|---|---|---|---|
| detect | from "visible" to "noticed" | 0 if the enemy appears on screen; the exposure lead moves it ±60–130 ms | being far from the corner (§3); looking where they appear |
| react | from noticed to acting | 250 ms (Pro 195, Medium 330) | expecting the moment: a primed reaction (§7) |
| correct | crosshair onto the head | **0 if already on it, otherwise ~200 ms** (§2.1), growing slowly with the angle | placement (§2), the lead (§2.3) |
| stop | becoming accurate | 0 if still; a counter-strafe ~100–120 ms | holding still; peeking so the stop comes where they don't aim |
| deliver | bullets until lethal | AK head 1 bullet; M4 head 2; body 4–5 | head aim, bursts, crouching at range (§5) |

v1 treated *acquire* as a smooth flick cost (115 ms for 2°, 265 ms for 60°). The experiments show a **step**. The step is the time to start, land and settle a correction. The angle only adds a little on top **[R§4]**.

### 1.2 What a millisecond is worth (Derived, from the weapon model)

Win chance for a head start, same shooters, AK **[`race.mjs`]**:

| head start | 25 ms | 50 ms | 100 ms | 200 ms |
|---|---|---|---|---|
| 20 m | 57% | 61% | 72% | 77% |
| 35 m | 53% | 53% | 56% | 60% |

**Two regimes:**

- **Close and mid range: a speed game.** Delivery is near-certain, so whoever starts first wins.
- **Long range: an accuracy game.** Every bullet is a coin flip (an AK's first bullet hits the head 56% of the time at 30 m, even with perfect aim), so a head start is diluted.

What helps at long range is what raises the per-bullet chance: being still, crouching (+20 points of first-bullet head chance), and the first two or three bullets of a burst.

---

## 2. Law 1: contact on your crosshair

### 2.1 Placement is binary (Measured)
Both bots see each other at once. One has its crosshair exactly on the enemy's head, the other e° off. The off-target bot's win rate **[R§4]**:

| e | 0° | 1° | 2° | 4° | 15° | 60° |
|---|---|---|---|---|---|---|
| 10 m, still | 55 | 24 | 2 | 0 | 4 | 1 |
| 25 m, still | 51 | 15 | 14 | 14 | 11 | 8 |

Being 2° off is about as bad as being 30° off. Being on target is worth about **200 ms of reaction**: a bot on target that reacts 200 ms slower still wins 55–72% **[R§4]**.

The same holds from the peeker's side. A peeker that pre-aimed the holder's exact spot wins 49%; 3° off, 29%; 20° off, 23% **[R§7.2]**.

**Consequence:** "roughly right" placement buys almost nothing. The goal is the exact point. The skill is knowing *which* point.

### 2.2 The three coordinates of a placement (Derived)
At a corner, the yaw at which the enemy appears is fixed by geometry: the line from your eye past the edge. So only three things can be wrong:

1. **Which edge** (when there are several).
2. **Height:** head height for a standing player, lower for a crouched one, different from a box or a ledge.
3. **Lead:** where they'll be when you can shoot (§2.3).

Getting the edge right is half the job and the easy half. Height and lead are where placements fail.

### 2.3 The lead: aim where they will be (Measured)
A peeker keeps moving during your reaction. In 250 ms it covers:

| | 5 m | 10 m | 20 m | 30 m |
|---|---|---|---|---|
| walking (112 u/s) | 8.1° | 4.1° | 2.0° | 1.4° |
| running (215 u/s) | 15.3° | 7.8° | 3.9° | 2.6° |

For comparison, the head's angular radius is 1.25° at 5 m and 0.31° at 20 m. So a holder whose crosshair is on the edge is never on target when it can shoot: it always has to correct.

Holding **40 u past the edge**, where a tight peek stops, cuts the peeker's win rate from **31% to 10%** **[R§7.3]**. Overshooting (90–160 u) loses the gain.

**Rule:** aim at the peeker's *stop point*: about one body width past the edge for a tight peek. Against wide swings aim at the edge plus about 40 u; you won't be on them, but you'll be closest.

### 2.4 Commit to one angle (Measured, weak)
With two edges, committing the crosshair to one (with the lead) beat splitting the middle against running peeks: peeker 25% vs 31%. It was even against walking peeks **[R§7.5]**.

A split placement is a correction on *every* contact. A committed one is free half the time.

**Rule:** don't split the difference; commit, and change edge on information (sound, a glimpse, timing).

### 2.5 For the peeker: slicing turns uncertainty into single angles (Derived)
A peeker doesn't know which of several spots the holder uses, so it can't be exactly on all of them.

**Slicing** (exposing one new spot at a time) turns "somewhere in this area" into a sequence of single points. Each one comes into view on its own, so the crosshair can be exactly on it.

That's why "one angle at a time" works, and why **off-angles** beat it. A holder outside the list of common spots appears off every slice's placement: 3° is enough to cost the peeker 20 points.

### 2.6 Information is placement (Measured)
Knowing the exact spot is worth ~20 points to a peeker **[R§7.2]**. The reverse also works: making the holder's placement wrong is worth as much.

- A **jiggle** on one side drags the holder's crosshair there. Appearing at the other edge afterwards gives **+16 points** (31% → 47%) **[R§7.6]**.
- A re-peek at the same spot gains nothing.

**Rule:** information isn't a separate skill; it is how you place the crosshair, yours or theirs.

---

## 3. Law 2: far from the corner, fast past it

### 3.1 The exposure lead (Derived, then Measured)
Bodies stick out ahead of the eye: shoulder, arm, gun. When the sight line pivots around a corner, the player nearer the corner shows before seeing. The mover's lead is about **w / v**; the still player's about **w·r / (R·v)**. Here w is how far the body sticks out, v the mover's speed, R the holder's distance to the corner and r the peeker's.

With exposure lead counted in perception (any hitbox visible) **[R§7.1]**:

- **Walking peek:** the holder sees it **110–127 ms** first.
- **Running peek:** **60–80 ms** first. The ratio matches 1/v.
- **Holder closer to the corner than the peeker** (R 200, r 300): the **peeker** sees first.
- **Holder depth:** the peeker wins 47–67% against a close holder, 44–50% against a deep one.

**Rules:**
- **Hold deep**, with the wall behind you rather than beside the corner.
- **Peek from deep** (start well back from the corner, not hugging it, unless you'll swing wide).
- **Cross fast.** The worst peek is a slow one from close: it shows a shoulder for the longest time before you see anything.

*Today the bots count a player as seen only when its head or chest centre is visible, which removes this effect and favours peekers by up to 30 points.*

### 3.2 Angular speed decides whether a wide swing works (Derived, then Measured)
A swing works when it outruns the holder's tracking. On the holder's screen, a running peeker crosses 63°/s at 5 m but only 16°/s at 20 m. A 300 u swing ends 57° from the edge at 5 m, 21° at 20 m.

- **At 15 m:** wide swings lost (peeker 16–24%) to a holder tracking a slow-moving target **[R§7.4]**.
- **At 5 m:** they're even (50–60%).

**Rule:** swing wide only against a close holder, under about 7 m. Further out, a wide swing is just a longer exposure.

### 3.3 What a position is worth
**value = sight − exposure + escape**, as in v1, with numbers now:

| Term | What it means |
|---|---|
| sight | which entries you watch; the lead you can hold (§2.3); depth, which buys 60–130 ms (§3.1) |
| exposure | each extra angle that sees you is a correction you will pay on contact (§2.1) |
| escape | whether one step breaks line of sight (§6) |

Plus **surprise**: being off the enemy's expected list is worth ~20 points (§2.5).

---

## 4. Law 3: desync

### 4.1 Why moving works
An aimer shoots at where it *saw* you, a tracking delay ago (about 110 ms for Hard, plus about 50 ms of hand lag). Moving doesn't make you harder to hit by itself. What works is **changing what you're doing after they committed**: their correction is aimed at a head that has left.

### 4.2 Crouch at contact, not before (Measured)

| vs a standing, still opponent | 8 m | 20 m |
|---|---|---|
| already crouched | 55% | 52% |
| crouches at the moment of contact | **88%** | **70%** |

A pre-crouched holder gains nothing **[R§7.4]**.

The crouch drops the head about 18 u. At 8 m that's 3.3° under their aim, ten times the head's size. Further out the gain shrinks with the angle.

### 4.3 The equilibrium of fight movement (Measured)
Payoff matrices of 7 fight styles at 8, 20 and 35 m, solved for the mixed equilibrium **[R§6]**:

- **20 m and 35 m:** the "side step, stop, crouch-burst, then reverse" sequence (sideCrouch) is the best pure strategy. ADAD with a burst at each stop is within 1–2 points.
- **8 m:** a mix: side step / crouch-burst 58%, crouch-walk circle 31%, crouch on contact 11%.
- **Never in the mix:** standing still (at any range), and running and gunning beyond 10 m.

**Rule:** on contact, **step once, stop, crouch-burst, stand and reverse**. Repeat while it's alive. Close up, add crouch-circling.

### 4.4 Running and gunning
Inaccuracy barely matters up close. A peeker that doesn't stop to shoot gains +9 points at 5 m and nothing at 15 m **[R§7.4]**. **Rule:** under about 7–10 m, don't stop to shoot.

---

## 5. Law 4: shoot in the rhythm your accuracy allows

### 5.1 Bursts, not full-reset taps (Measured twice)
The idea that "at long range, tap and wait for accuracy" is wrong in a race:

- After a shot, the second and third bullets keep about **60% and 45%** of the first bullet's chance.
- The full reset costs 370 ms.
- Firing them now beats waiting.

Win rate of each mode against 2-round bursts **[R§3]**:

| | full-reset tap | single / 150 ms | 2 × / 250 ms | 3 × / 250 ms | spray |
|---|---|---|---|---|---|
| 12 m | 16 | 36 | 52 | 54 | **56** |
| 22 m | 33 | 49 | **54** | 48 | 47 |
| 32 m | 40 | **55** | 49 | 50 | 38 |
| 45 m | 45 | **57** | 52 | 48 | 29 |

**Rule (range card):**
- **Under 12 m:** spray.
- **12–28 m:** 2–3-round bursts, 250 ms apart.
- **Beyond 28 m:** single shots about 150 ms apart.

Crouch for long shots when you're not under fire (+20 points of first-bullet head chance).

### 5.2 Head or body (Measured)
Win rate of a body-aimer against a head-aimer **[R§5]**:

- **Against still targets:** 0–30% at every range. The head wins.
- **Against moving targets up close:** even with an AK, **65% with the M4** (two head hits needed).
- **Aiming at the head** still hits the body on a near miss, so the body is a fallback, not a plan.

**Rule:** head, always, except an M4 (or any two-headshot weapon) against an erratic target under 10 m.

---

## 6. Law 5: commit or leave before contact

"Refuse a race you'd lose" was a core idea in v1. The experiments sharpen it:

- **Once you've been seen and they've reacted, turning away loses.** The bots' hide decision mid-fight wins 8%; fighting it out wins 19% **[R§7.4]**.
- Removing the mid-fight hide alone is worth **+18 points** across randomized duels **[R§9]**.
- **Why:** a hidden player can't shoot back. The enemy's remaining kill time (a reaction already spent, a burst) is shorter than the time to reach cover. Even a losing shooter still wins whenever the enemy misses.

**Rules:**
- **Decide before the peek.** Don't peek what you'd lose (an exact pre-aim you can't avoid; a crossfire).
- **Build the exit into the peek:** shoulder peeks and jiggles where one strafe tap breaks line of sight. That's the only escape that's faster than their bullets.
- **After contact, fight.** Leave only when the step to cover takes less than their remaining kill time (a single strafe tap, about 0.1–0.2 s), or when they've lost sight of you.

---

## 7. Law 6: timing and readiness

- **The mover chooses the moment.** A peeker that expects contact reacts like a primed sprinter.
  - Primed peeker (reaction 60 ms), 3° off, against a holder on the standard spot: win rate **31% → 57%**.
  - The same priming against an off-angle holder with a lead: **no gain** (50/50).
  - **Off-angles plus the lead are the holder's answer to the peeker's timing.** (Measured **[R§7.4, R§10]**)
- **Hypothesis (human factors, not modelled):**
  - A holder's readiness **decays with waiting** (vigilance).
  - Reaction time **grows with the number of places to watch** (Hick–Hyman law: roughly +log₂ of the options).
  - So: hold one angle, not three. Shorten your waits with information. Re-set (reposition, re-check) instead of staring.
  - And as a peeker, vary your timing: an early or late peek finds a holder less ready.
- **Hypothesis (netcode):** online, the mover sees first by about the latency (the "peeker's advantage"). It works against the exposure lead (§3.1). The simulation has no latency; a configurable holder view delay would test it.

---

## 8. Law 7: be unreadable

- **Fight styles:** no pure strategy wins everywhere. The 8 m equilibrium is a mix (§4.3).
- **Approaches:** counters measured in the lab **[R§7]**:

| Approach | Beats | Loses to |
|---|---|---|
| Deep holder, on the stop point | tight and wide peeks (peeker 10–25%) | bait then the other edge; exact pre-aim plus a primed peek against a standard spot |
| Holder on the standard spot | slow peeks | a peeker that pre-aimed it (49%), primed (57%) |
| Off-angle holder | pre-aimed peeks (−20 points) | slicing, clearing it explicitly |
| Tight running peek from deep | close holders, holders on the edge | holders leading the stop point |
| Wide swing | holders under ~7 m | everyone beyond ~10 m |
| Jiggle, then the other edge | holders that follow the jiggle (+16) | holders that don't move their crosshair |

- **The doctrine against itself is 50/50.** Holding and peeking are balanced when both play well. In that balance, the edge goes to whoever reads the other: which spot, which edge, which timing.
- **Learning:** the right mix depends on the opponent. Keep win records per approach against this opponent, exploit, keep exploring, forget slowly. Site rounds already do this; duels should.

---

## 9. The doctrine: the game style

Played as a whole, this style wins **68.5%** against the current Hard bots **[R§9]**.

### Holding
1. **Pick an off-angle:** a spot the enemy won't pre-aim (not the common spot; wider, deeper, an odd height). Worth ~20 points.
2. **Deep, wall behind you:** far from the corner the enemy comes past. Worth 60–130 ms.
3. **Cover one step away,** so the jiggle and the fallback are a single strafe.
4. **Crosshair:** on the edge's line, at head height, **one body width past the edge** (the stop point). Commit to one edge; change on information.
5. **Hold, but don't stare:** after a contact or a sound, re-set. After you've shot, move to another spot.

### Peeking
1. **Know or find the spot.** Pre-aim it exactly, or bait it first: jiggle, then come out somewhere else (+16).
2. **Start deep, cross fast.** Never peek slowly from close to the corner.
3. **Choose the stop:** stop where their crosshair isn't. Swing wide only against a holder under ~7 m; further out, a short running peek.
4. **One new angle at a time** when clearing several spots, with the crosshair exactly on each as it opens.
5. **Decide before you peek.** Once you're out and seen, fight.
6. **Never re-peek the same way.**

### Fighting (contact)
1. **The instant you see them:** step, stop, crouch-burst. Then stand and reverse, and repeat. Under 10 m, mix in crouch-circling and don't stop to shoot.
2. **Fire by range:** spray under 12 m, 2–3-round bursts to 28 m, quick single shots beyond.
3. **Head,** always; body only with an M4 against an erratic target up close.
4. **Don't turn away** unless one step hides you.

### After contact
- **Won:** relocate. Your spot is known now.
- **Broke off:** don't come back the same way. Use the other edge, wider, later.
- **Hurt:** fewer bullets kill you, so take fewer even fights. Hold with an exit and play for information.

---

## 10. What the bots should change (by measured gain)

| # | Change | Gain |
|---|---|---|
| 1 | **Remove the mid-fight hide.** Leave only when one step breaks line of sight, or before contact | +18 points **[R§9]** |
| 2 | **Fight style from the equilibrium** (side step / crouch-burst at mid and long range; a mix close) instead of a random style | part of the fight doctrine's +21 |
| 3 | **Holders lead and take off-angles.** The crosshair goes on the stop point; spots come from a list the enemy doesn't pre-aim | +17 points as holder **[R§9]** |
| 4 | **Peekers start deep and run;** run and gun under 10 m; no slow peeks | +7 points |
| 5 | **Fire schedule:** spray < 12 m, 2–3-round bursts / 250 ms to 28 m, singles / 150 ms beyond. Drop the full-reset tap | +3 points overall, up to +30 at some ranges |
| 6 | **Exposure lead in perception** (any capsule visible). Makes depth and peek speed matter as they should | realism; −10 to −30 points for peekers |
| 7 | **Primed reaction for peekers, vigilance decay for holders.** Makes timing and off-angles matter | realism (§7) |
| 8 | **Bait and re-peek elsewhere** as a corridor approach; no "walk back to the same spot" | +16 points when used |
| 9 | **Learn the approach mix per opponent** | adaptation |

The lab (`src/lab/duellab.js`) can measure each of these before and after.

**Status (implemented as the `doctrine` skill setting, Easy 15% … Pro 100%):**

- **Done:** 1, 2, 5, 6 for every bot and mode.
- **Done in the corridor duel:** 3, 4 and 8. Holders lead the stop point, take off-angles and move after a contact. Peekers start deep and run, and bait then come out on the other side.
- **Partial in duel setups:** the holder already aims at the peeker's stop spot.
- **Not done:** 7 (priming, vigilance) and 9 (learning the mix per opponent in duels). Site-round holds don't lead their pre-aim yet.

Measured in the game: doctrine Hard bots beat old-style Hard bots **61%** in the corridor, and doctrine against doctrine is 50/50 **[R§11]**.

---

## 11. Limits of the evidence

- **Bots, not humans.** One aim model, one perception model. Same reaction for peeker and holder unless stated. No vigilance, no netcode. Humans differ, especially in reading the enemy and in priming.
- **One kind of corner** (a 240 u wall in an open corridor), single opponent, AK unless stated. Teams (trades, crossfires) aren't tested.
- **The offline models assume a still shooter and target.** Aim noise is a wandering jitter; recoil control is a fixed share.
- **Sample sizes:** margins are about ±4–5 points per cell. Differences under ~6 points are not significant.

## 12. Open questions

1. **Should the bots model priming and vigilance?** They decide whether peeking or holding is favoured.
2. **Peeker's advantage (netcode):** simulate a holder view delay, or keep the game latency-free?
3. **What fraction of holders should play off-angles?** If every holder does, the off-angle becomes the new standard spot. The answer is a mix: learning should find it.
4. **Teams:** trades and crossfires multiply the "one angle at a time" problem. Next layer to test.
5. **Movement against movement:** fight styles were tested from a simultaneous contact. Contact out of a peek, mid-stride, may shift the equilibrium.
