// Head start for training: a brain that copies the scripted bots' fight decisions (strafing, counter-strafing,
// bursts), learned by plain supervised learning. Evolution then starts from it instead of from a random network
// that has to discover strafing on its own (which it doesn't: a random change almost never produces the whole
// strafe / stop / shoot / strafe sequence at once).
// 1. record: scripted bots play each other on the lane; every 1/32 s the brain's own inputs are read for the
//    scripted bot (as if it were an AI) and its choice is turned into the brain's action labels
// 2. fit: the network learns to predict those labels (softmax for left/right/coast/stop and forward/back/none,
//    yes/no for walk, crouch, jump, shoot, aim height as head or chest, aim X held at the centre). The memory outputs are left at zero for evolution to use.
import { Brain, N_IN, N_HID, N_OUT, N_W, N_MEM, DECIDE } from './brain.js';
import { DuelSim, setupLaneRound, laneSpawn, ROUND_MAX } from './duel.js';
import { DT } from '../config.js';

const N_LAB = 7; // lat, fwd, walk, crouch, jump, aim height (aimY), shoot
const BIN = [[7, 2], [8, 3], [9, 4], [11, 5], [12, 6]]; // [output, label] pairs learned as yes/no (aimY: soft target)

// the scripted bot's choice this tick, as brain action labels
function labels(bot, out, o) {
  const b = bot.body, f = bot.laneDir, sx = -f.z, sz = f.x, m = bot.lastMove || { wx: 0, wz: 0, speed: 0 };
  const on = m.speed > 0 && (m.wx || m.wz);
  const s = on ? m.wx * sx + m.wz * sz : 0, fw = on ? m.wx * f.x + m.wz * f.z : 0;
  const vs = b.vel.x * sx + b.vel.z * sz;
  // pushing against its sideways motion with no forward key = a counter-strafe ('stop')
  let lat = s > 0.3 ? 1 : s < -0.3 ? 0 : 2;
  if (lat < 2 && Math.abs(fw) < 0.3 && Math.sign(s) === -Math.sign(vs) && Math.abs(vs) > 20) lat = 3;
  out[o] = lat;
  out[o + 1] = fw > 0.3 ? 0 : fw < -0.3 ? 1 : 2;
  out[o + 2] = b.walking ? 1 : 0;
  out[o + 3] = b.duckWant || b.crouched ? 1 : 0;
  out[o + 4] = m.jump ? 1 : 0;
  out[o + 5] = bot.aimPart === 'head' ? 0.93 : 0.7; // head / chest as a height on the body
  out[o + 6] = bot.trigger ? 1 : 0;
}

// plays `rounds` scripted-vs-scripted rounds; returns { x: Float32Array(n * N_IN), y: Float32Array(n * N_LAB), n }
export function record(rounds, teachers = ['yard', 'yard', 'strafe', 'stand'], opps = ['yard', 'stand', 'strafe']) {
  const sim = new DuelSim(), g = sim.g, A = sim.A, B = sim.B;
  const obs = [new Brain(new Float32Array(N_W)), new Brain(new Float32Array(N_W))];
  const X = [], Y = [];
  const lab = new Float32Array(N_LAB);
  for (let r = 0; r < rounds; r++) {
    g.now += 20;
    const ta = teachers[r % teachers.length], tb = opps[Math.floor(Math.random() * opps.length)];
    setupLaneRound(A, B, ta, tb, laneSpawn(), g.now);
    obs.forEach(o => o.reset(g.now));
    let next = g.now;
    for (let i = 0; i < ROUND_MAX / DT && A.alive && B.alive; i++) {
      g.now += DT;
      if (i & 1) { A.tick(DT, g.now); B.tick(DT, g.now); } else { B.tick(DT, g.now); A.tick(DT, g.now); }
      if (g.now < next) continue;
      next = g.now + DECIDE;
      // both bots are teachers (B's style is scripted too); its own inputs, then its choice
      [[A, obs[0]], [B, obs[1]]].forEach(([bot, br]) => {
        br.observe(bot, g.now);
        X.push(Float32Array.from(br.x));
        labels(bot, lab, 0); Y.push(Float32Array.from(lab));
        // what the brain would remember of its own last decision (inputs x[23], x[24])
        br.act.lat = lab[0]; br.act.shoot = !!bot.lastShotAt && g.now - bot.lastShotAt < DECIDE;
      });
    }
  }
  const n = X.length, x = new Float32Array(n * N_IN), y = new Float32Array(n * N_LAB);
  for (let i = 0; i < n; i++) { x.set(X[i], i * N_IN); y.set(Y[i], i * N_LAB); }
  return { x, y, n };
}

// supervised fit (Adam, mini-batches); returns a genome. The memory outputs' weights stay 0 and the memory inputs
// are 0 in the data, so a fresh brain keeps its memory at 0 until evolution finds a use for it.
export function fit(data, { epochs = 12, lr = 0.003, batch = 64, onEpoch } = {}) {
  const { x, y, n } = data;
  const w = new Float32Array(N_W);
  const iH = 0, bH = N_IN * N_HID, iO = bH + N_HID, bO = iO + N_HID * N_OUT;
  for (let i = 0; i < bH; i++) w[iH + i] = (Math.random() * 2 - 1) / Math.sqrt(N_IN);
  for (let j = 0; j < N_OUT - N_MEM; j++) for (let i = 0; i < N_HID; i++) w[iO + j * N_HID + i] = (Math.random() * 2 - 1) / Math.sqrt(N_HID);
  const gr = new Float32Array(N_W), m = new Float32Array(N_W), v = new Float32Array(N_W);
  const h = new Float32Array(N_HID), o = new Float32Array(N_OUT), dO = new Float32Array(N_OUT), dH = new Float32Array(N_HID);
  const idx = Uint32Array.from({ length: n }, (_, i) => i);
  let step = 0, loss = 0;
  const softmax = (a, b, lab, o0) => { // CE gradient into dO for o[a..b)
    let mx = -Infinity; for (let j = a; j < b; j++) mx = Math.max(mx, o[j]);
    let s = 0; for (let j = a; j < b; j++) s += Math.exp(o[j] - mx);
    for (let j = a; j < b; j++) { const p = Math.exp(o[j] - mx) / s; dO[j] = p - (j - a === lab ? 1 : 0); if (j - a === lab) loss -= Math.log(p + 1e-9); }
  };
  for (let ep = 0; ep < epochs; ep++) {
    for (let i = n - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const t = idx[i]; idx[i] = idx[j]; idx[j] = t; }
    loss = 0;
    for (let s0 = 0; s0 < n; s0 += batch) {
      gr.fill(0);
      const s1 = Math.min(n, s0 + batch);
      for (let q = s0; q < s1; q++) {
        const xi = idx[q] * N_IN, yi = idx[q] * N_LAB;
        for (let j = 0; j < N_HID; j++) { let s = w[bH + j]; const r = iH + j * N_IN; for (let i = 0; i < N_IN; i++) s += w[r + i] * x[xi + i]; h[j] = Math.tanh(s); }
        for (let j = 0; j < N_OUT; j++) { let s = w[bO + j]; const r = iO + j * N_HID; for (let i = 0; i < N_HID; i++) s += w[r + i] * h[i]; o[j] = s; }
        dO.fill(0);
        softmax(0, 4, y[yi], 0); softmax(4, 7, y[yi + 1], 4);
        for (const [j, l] of BIN) { const p = 1 / (1 + Math.exp(-o[j])), t = y[yi + l]; dO[j] = p - t; loss -= t * Math.log(p + 1e-9) + (1 - t) * Math.log(1 - p + 1e-9); }
        { const t = Math.tanh(o[10]); dO[10] = t * (1 - t * t); loss += t * t; }
        dH.fill(0);
        for (let j = 0; j < N_OUT - N_MEM; j++) {
          const d = dO[j]; if (!d) continue;
          gr[bO + j] += d; const r = iO + j * N_HID;
          for (let i = 0; i < N_HID; i++) { gr[r + i] += d * h[i]; dH[i] += d * w[r + i]; }
        }
        for (let j = 0; j < N_HID; j++) {
          const d = dH[j] * (1 - h[j] * h[j]); gr[bH + j] += d; const r = iH + j * N_IN;
          for (let i = 0; i < N_IN; i++) gr[r + i] += d * x[xi + i];
        }
      }
      step++;
      const k = 1 / (s1 - s0), b1 = 0.9, b2 = 0.999;
      for (let i = 0; i < N_W; i++) {
        const gi = gr[i] * k; if (!gi && !m[i]) continue;
        m[i] = b1 * m[i] + (1 - b1) * gi; v[i] = b2 * v[i] + (1 - b2) * gi * gi;
        w[i] -= lr * (m[i] / (1 - b1 ** step)) / (Math.sqrt(v[i] / (1 - b2 ** step)) + 1e-8);
      }
    }
    onEpoch?.(ep, loss / n);
  }
  return w;
}

// how often the fitted brain picks the same action as the teacher, per output (for checking)
export function agreement(w, data) {
  const br = new Brain(w), { x, y, n } = data, hit = new Float64Array(N_LAB);
  for (let q = 0; q < n; q++) {
    br.x.set(x.subarray(q * N_IN, (q + 1) * N_IN)); br.forward();
    const o = br.o; let l = 0; for (let i = 1; i < 4; i++) if (o[i] > o[l]) l = i;
    let f = 4; for (let i = 5; i < 7; i++) if (o[i] > o[f]) f = i;
    const yi = q * N_LAB;
    hit[0] += l === y[yi]; hit[1] += f - 4 === y[yi + 1];
    BIN.forEach(([j, l]) => { hit[l] += (o[j] > (l === 5 ? 1.73 : 0)) === (y[yi + l] > 0.8); }); // aimY: head = above 85%
  }
  return ['lat', 'fwd', 'walk', 'crouch', 'jump', 'head', 'shoot'].reduce((a, k, i) => (a[k] = +(hit[i] / n).toFixed(3), a), {});
}
