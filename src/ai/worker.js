// Training worker: plays a batch of lane duels and sends the results back.
// in:  { id, genomes: { key: Float32Array }, matches: [{ a, b, spawn, bNoShoot }] } (bNoShoot: b can't shoot)
//      (a / b: genome key, or 's:name' = a scripted style from AI_SCRIPTED, or null = the scripted yardstick)
// out: { id, results: [{ score, killed, dealtA, dealtB, t }] } in the same order (t: round length, s)
import { DuelSim } from './duel.js';
import { record, fit } from './imitate.js';

const sim = new DuelSim();
onmessage = (e) => {
  // { id, pretrain: rounds }: the imitation head start (ai/imitate.js); answers { id, genome }
  if (e.data.pretrain) { const g = fit(record(e.data.pretrain), { epochs: 10 }); postMessage({ id: e.data.id, results: g }); return; }
  const { id, genomes, matches } = e.data;
  const results = matches.map(m => {
    const pick = (k) => k === null ? null : k.startsWith('s:') ? k.slice(2) : genomes[k];
    const r = sim.play(pick(m.a), pick(m.b), m.spawn, { bNoShoot: !!m.bNoShoot });
    return { score: r.score, killed: r.killed, dealtA: r.dealtA, dealtB: r.dealtB, t: r.t };
  });
  postMessage({ id, results });
};
