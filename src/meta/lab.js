// Meta lab: run many site rounds without watching them, so the learner (meta/learner.js) builds the map's meta.
// It drives the normal simulation (Game.tick with spectate site rounds) in slices of ~25 ms between frames, with
// sounds, tracers and messages off (game.headless). During a run both bots always pick from the learned meta
// (metaKnowledge = 1: Thompson sampling explores and exploits); your bot settings are restored afterwards.
import { DT } from '../config.js';

export class MetaLab {
  constructor(game) { this.game = game; this.running = false; }

  // opts: { rounds, site: 'A' | 'B' | 'random', preset }  onProgress({ done, total, rps, tWin, ctWin })
  async run(opts, onProgress = () => {}) {
    const g = this.game;
    if (this.running) return;
    this.running = true; this.stopFlag = false;
    const saved = { specRounds: g.settings.specRounds, specSite: g.settings.specSite, specA: g.settings.specA, specB: g.settings.specB, specMap: g.settings.specMap };
    const restore = () => { Object.assign(g.settings, saved); g.labOverride = null; g.headless = false; this.running = false; };
    try {
      Object.assign(g.settings, { specRounds: 'site', specSite: opts.site, specA: opts.preset, specB: opts.preset, specMap: opts.map || 'quarry' });
      g.labOverride = { metaKnowledge: 1 };
      g.headless = true;
      g.startMode('spec');
      while (!g.meta || !g.learner) { if (this.stopFlag) return restore(); await sleep(50); }
      const hist = g.spec.history, start = hist.length, t0 = performance.now();
      const total = opts.rounds;
      let last = 0;
      while (!this.stopFlag && hist.length - start < total) {
        const until = performance.now() + 25;
        while (performance.now() < until && hist.length - start < total) { g.now += DT; g.tick(); }
        const done = hist.length - start, now = performance.now();
        if (now - last > 150 || done >= total) {
          last = now;
          const rs = hist.slice(start);
          onProgress({ done, total, rps: done / ((now - t0) / 1000), tWin: rs.filter(r => r.winner === 'T').length / Math.max(1, done), planted: rs.filter(r => r.planted).length / Math.max(1, done) });
        }
        await sleep(0);
      }
      await g.learner.save();
    } finally {
      restore();
    }
  }
  stop() { this.stopFlag = true; }
}

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
