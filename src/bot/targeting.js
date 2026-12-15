// Head or body?
//
// At first sight of an enemy the bot rolls its intent for this engagement: it goes for the head with probability
// headPreference, otherwise it plays safe on the chest.
// After that, the target's movement decides: if it gets too unpredictable (movement complexity above
// complexityTolerance: jumping, A-D jiggles, crouch spam) the bot drops to the chest; once the target settles it goes
// back to its intent. Skilled bots have a higher tolerance: they keep going for the head on harder movement.
// A small hysteresis band stops it from flip-flopping when the score sits right at the threshold.

const HYSTERESIS = 0.08;

export function rollIntent(P) {
  return Math.random() < P.headPreference ? 'head' : 'chest';
}

export function chooseAimPart(current, intent, complexity, P) {
  if (intent !== 'head') return 'chest';
  const tol = P.complexityTolerance;
  const tooComplex = current === 'head' ? complexity > tol + HYSTERESIS : complexity > tol - HYSTERESIS;
  return tooComplex ? 'chest' : 'head';
}
