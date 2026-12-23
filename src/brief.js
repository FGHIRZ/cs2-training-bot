// The briefing window: what the next exercise is, how it works and what counts, with its room turning slowly behind.
// Nothing runs while it's up. Space (or Enter) starts a 3-2-1 countdown, back in your own eyes, then the exercise.
// Game.brief({ ... }) opens it; Game.tick doesn't run the exercise until it's gone. Headless games skip it.
import { ROOMS, roomGradient } from './rooms.js';

const COUNT = 3; // seconds
// title, goal (one line), rows: [label, text]
export const BRIEFS = {
  A: { title: 'Stop at the gap', goal: 'Learn to stop exactly where the shot is open.', rows: [
    ['Do', 'One strafe the way the arrow points, one stop, one bullet through the gap.'],
    ['Never', 'Shoot while moving, move again after your stop, or miss. You lose points and start that move again.'],
    ['Then', 'The gap moves, sometimes only a little, and gets narrower. Chain clean ones for the combo.']] },
  B: { title: 'Shoot under fire', goal: 'Stay alive, and still find the time to shoot.', rows: [
    ['Do', 'Dodge the bot\'s aim, then stop for an instant and shoot inside the circle around it.'],
    ['Counts', 'Every bullet fired while stopped scores. Dying ends your combo.'],
    ['Listen', 'The beeps speed up as its crosshair closes on your head.']] },
  C: { title: 'Headshot the dodger', goal: 'Hit a head that won\'t stay still.', rows: [
    ['Do', 'You can\'t move, only aim. One bullet and 4 seconds to headshot Connard.'],
    ['Counts', 'Headshots only, and quick ones score more. He dodges badly at first, then better and better.'],
    ['Tip', 'Wait for his mistake: he freezes, or reacts too late.']] },
  D: { title: 'Headshots on the beat', goal: 'Strafe, stop, headshot: every time, on time.', rows: [
    ['Do', 'Strafe, stop, and tap the bot\'s head on the big beat of the music, when the ring meets the circle.'],
    ['Counts', 'The closer to the beat, the more points. A perfect headshot is the jackpot. A bad strafe costs you.'],
    ['Then', 'The beat never stops and gets faster. Kill a bot and the next one is already there.']] },
  E: { title: 'Peek duel', goal: 'Win the peek against someone who shoots back.', rows: [
    ['Do', 'The bot comes out from behind a wall or a box. Keep moving, stop, headshot it within 4 seconds.'],
    ['Counts', 'Duels won, plus a little for body hits. One shot every 0.6 s: the tick says you\'re ready.'],
    ['Then', 'Each win makes it harder, each loss a bit easier.']] },
  F: { title: 'Burst control', goal: 'Control the bursts you really use in a match.', rows: [
    ['Do', 'Fire the number of bullets written above the target. Hold until the last one.'],
    ['Counts', 'Every bullet must land inside the lit ring. Longer bursts score more.'],
    ['Then', 'The target moves once you pass. Mostly 2 to 4 bullets, now and then more.']] },
  strafe: { title: 'Counter-strafe', goal: 'Stop before you shoot.', rows: [
    ['Do', 'Strafe between the yellow lines. When a target pops up, stop and tap it.'],
    ['Counts', 'Only your first shot: it must hit, and you must have stopped. Sets of 20.']] },
  peek: { title: 'Jiggle peek', goal: 'Beat someone who holds your corner.', rows: [
    ['Do', 'Show yourself for an instant so the bot shoots and misses. Then peek right after its shot and kill it.'],
    ['Counts', 'Kills. Its bullets do real damage. Sets of 10.']] },
  transfer: { title: 'Spray transfer', goal: 'Move one spray from enemy to enemy.', rows: [
    ['Do', 'Hold Mouse1 and kill all three targets without letting go.'],
    ['Counts', 'Triple kills in a single spray. Sets of 10.']] },
  evade: { title: 'Dodge bullets', goal: 'Make yourself hard to hit.', rows: [
    ['Do', 'You can\'t shoot. Strafe, change direction, crouch and jump until the time runs out.'],
    ['Counts', 'Rounds you survive. The results show which moves it hits.']] },
  check: { title: 'Aim check', goal: 'Find out where your tracking breaks.', rows: [
    ['Do', 'Keep your crosshair on the bot\'s head while it moves. No shooting, no moving.'],
    ['Time', 'About 3 minutes. Your report is in the menu at the end.']] },
  sens: { title: 'Sensitivity finder', goal: 'Find the sensitivity you track best with.', rows: [
    ['Do', 'Keep your crosshair on the bot\'s head. The sensitivity changes between trials, without telling you.'],
    ['Tip', 'Use the 2 seconds before it moves to get the feel. The first trial is a warm-up.'],
    ['Time', 'About 6 minutes.']] },
};
// alone, these two have their own limits
BRIEFS.dodge = { ...BRIEFS.C, rows: [['Do', 'You have one bullet for each bot. Headshot it before the time runs out.'], ['Counts', 'Headshots only. The results show where your misses went.'], ['Tip', 'Wait for its mistake: it freezes, or reacts too late.']] };
BRIEFS.duel = { ...BRIEFS.E, rows: [['Do', 'The bot comes out from behind a wall or a box. Keep moving, stop, headshot it before the time runs out.'], ['Counts', 'Duels won. Unlimited bullets, but one shot a second.']] };

const esc = (s) => String(s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

export class Briefing {
  // o: { title, goal, rows, tag (top left), info (top right), step: [i, n] (the progress bar), done: { name, value,
  //   note, best } (the step you just finished), table: [[name, value, note, best]] (the last screen), go (what Space
  //   does), count: false (no countdown), onStart }
  constructor(game, o) {
    this.game = game; this.o = o; this.state = 'read';
    this.t0 = performance.now(); this.wasFrozen = game.briefing ? game.briefing.wasFrozen : game.frozen; game.frozen = true;
    this.yaw = game.player.yaw; this.pitch = game.player.pitch;
    const room = ROOMS[game.room], el = this.el = document.getElementById('brief');
    const bar = o.step ? `<div class="b-steps">${Array.from({ length: o.step[1] }, (_, i) => `<i class="${i < o.step[0] ? 'past' : i === o.step[0] ? 'now' : ''}"></i>`).join('')}</div>` : '';
    el.innerHTML = `<div class="b-card">
      <div class="b-top" style="background:${roomGradient(game.room)}"><span>${esc(o.tag || room.name)}</span><span>${esc(o.info || '')}</span></div>${bar}
      ${o.done ? `<div class="b-done"><span class="ok">✓</span><span>${esc(o.done.name)}</span><b>${esc(o.done.value)}</b><small class="${o.done.best ? 'best' : ''}">${esc(o.done.note || '')}</small></div>` : ''}
      <div class="b-body"><h2>${esc(o.title)}</h2><p>${esc(o.goal)}</p>
        ${o.rows ? `<dl>${o.rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>` : ''}
        ${o.table ? `<table>${o.table.map(([n, v, note, best]) => `<tr><td>${esc(n)}</td><td><b>${esc(v)}</b></td><td class="${best ? 'best' : ''}">${esc(note)}</td></tr>`).join('')}</table>` : ''}</div>
      <div class="b-foot"><span><kbd>Space</kbd> ${esc(o.go || 'Start')}</span><span class="k"><kbd>Esc</kbd> Menu</span></div></div>`;
    el.className = 'read'; document.body.classList.add('briefing');
  }
  key(code) {
    if (this.state !== 'read' || (code !== 'Space' && code !== 'Enter' && code !== 'NumpadEnter')) return;
    if (this.o.count === false) return this.close();
    const g = this.game, p = g.player;
    this.state = 'count'; this.until = g.now + COUNT; p.yaw = this.yaw; p.pitch = this.pitch; this.n = 0;
    this.el.className = 'count'; document.body.classList.remove('briefing'); this.show();
  }
  show() {
    const n = Math.ceil(this.until - this.game.now); if (n === this.n || n < 1) return;
    this.n = n; this.el.innerHTML = `<div class="b-count">${n}</div><div class="b-next">${esc(this.o.title)}</div>`;
    this.game.sound._beep(520, 0.07, 0.2, 'triangle');
  }
  tick() { if (this.state !== 'count') return; if (this.game.now >= this.until) { this.game.sound._beep(1040, 0.16, 0.25, 'triangle'); this.close(); } else this.show(); }
  close(cancel) {
    const g = this.game;
    this.el.innerHTML = ''; this.el.className = ''; document.body.classList.remove('briefing');
    if (g.briefing === this) g.briefing = null;
    g.frozen = this.wasFrozen; g.clickQueued = g.mouseDown = false;
    if (!cancel) this.o.onStart?.();
  }
  // while you read: a slow look around the room, from above
  camera(cam) {
    if (this.state !== 'read') return false;
    const a = 2.4 + (performance.now() - this.t0) / 1000 * 0.035;
    cam.position.set(Math.sin(a) * 1050, 300, Math.cos(a) * 1050); cam.rotation.set(-0.03, a, 0);
    return true;
  }
}
