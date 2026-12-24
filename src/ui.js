import { ROOMS, roomFor, roomGradient } from './rooms.js';
import { showReport } from './aimcheck.js';
import { showSensReport } from './senscal.js';
import { showDodgeReport, showEvadeReport } from './drills.js';
import { showFullReport, STEPS } from './fulldrill.js';
import { showLadderReport } from './sprayladder.js';
import { BOT_PRESETS } from './config.js';
import { MAPS, DUEL_MAPS } from './maps.js';
import { cleanRoom } from './net/online.js';
import { importFiles } from './cfgimport.js';
import { loadProfile, saveProfile, clearProfile, profileHtml, onProfileChange } from './aimtest/profile.js';

const $ = (id) => document.getElementById(id);

// [param, label, min, max, step, unit]; groups start with a heading row ['#', title]
const BOT_SLIDERS = [
  ['#', 'Reaction'],
  ['reactionMs', 'Reaction time', 100, 800, 5, 'ms'],
  ['reactionJitterMs', 'Reaction jitter', 0, 200, 5, 'ms'],
  ['#', 'Head or body'],
  ['headPreference', 'Goes for the head', 0, 1, 0.05, '%'],
  ['complexityTolerance', 'Head even on tricky movement', 0, 1, 0.05, '%'],
  ['#', 'Aim'],
  ['trackDelayMs', 'Aim delay (tracking)', 20, 300, 5, 'ms'],
  ['anticipation', 'Predicts movement (leads movers)', 0, 1, 0.05, '%'],
  ['aimFreq', 'Speed when far (flick)', 1.5, 14, 0.1, ' Hz'],
  ['aimFreqNear', 'Speed when close (settle)', 1, 14, 0.1, ' Hz'],
  ['aimNearDeg', 'Close means within', 0.5, 10, 0.5, '°'],
  ['aimDamping', 'Aim damping (low = overshoot)', 0.3, 1.2, 0.05, ''],
  ['aimErrorPct', 'Aim error (share of the move)', 0, 0.3, 0.005, '%'],
  ['errorTau', 'Error correction time', 0.05, 0.6, 0.01, 's'],
  ['aimNoiseDeg', 'Hand jitter (always)', 0, 1.5, 0.05, '°'],
  ['preaimErrorDeg', 'Crosshair placement error', 0, 15, 0.5, '°'],
  ['#', 'Spray'],
  ['sprayShape', 'Knows the pattern shape', 0, 1, 0.05, '%'],
  ['sprayScaleErr', 'Over / under-pull', 0, 0.5, 0.01, '%'],
  ['sprayNoiseDeg', 'Spray hand noise', 0, 1.5, 0.05, '°'],
  ['sprayLag', 'Pull lag', 0, 2, 0.1, ' bullets'],
  ['#', 'Firing (far: tap · mid: burst · close: spray)'],
  ['tapTimingErr', 'Tap timing error', 0, 1, 0.01, '%'],
  ['burstMin', 'Mid-range burst min', 1, 10, 1, ''],
  ['burstMax', 'Mid-range burst max', 1, 30, 1, ''],
  ['#', 'Movement in a fight'],
  ['combatStrafe', 'Strafes (ADAD) in fights', 0, 1, 0.05, '%'],
  ['strafeMinMs', 'Shortest strafe', 40, 800, 10, 'ms'],
  ['strafeMaxMs', 'Longest strafe', 60, 1500, 10, 'ms'],
  ['strafeRange', 'Strafe distance from spot', 20, 300, 5, 'u'],
  ['#', 'Game sense'],
  ['doctrine', 'Plays the doctrine (fights, holds, peeks)', 0, 1, 0.05, '%'],
  ['#', 'Map play (site rounds)'],
  ['clearPace', 'Clearing pace (low = slow, careful)', 0, 1, 0.05, '%'],
  ['peekStyle', 'Wide swings at corners', 0, 1, 0.05, '%'],
  ['sweepDwell', 'Time on each angle when sweeping', 0.05, 1, 0.01, 's'],
  ['sweepTime', 'Longest sweep at a chokepoint', 0, 6, 0.1, 's'],
  ['fallbackHp', 'Falls back below', 0, 100, 5, ' HP'],
  ['metaKnowledge', 'Uses the learned meta', 0, 1, 0.05, '%'],
];
const SLIDERS = BOT_SLIDERS.filter(r => r[0] !== '#');

// Simple view (aim calibration): only the five settings that shape aim, in plain words. "Aim speed" moves both
// spring speeds together (far and close keep their ratio). The rest stays reachable with "Show all settings".
const SIMPLE = {
  reactionMs: ['Reaction time', 'how long before it starts turning to a new target'],
  trackDelayMs: ['Aim delay', 'how late it sees the target move (it chases where the target was)'],
  aimFreq: ['Aim speed', 'how fast the crosshair travels'],
  aimErrorPct: ['Aim error', 'how far each flick lands off, as a share of its size'],
  aimNoiseDeg: ['Hand shake', 'small wobble that never goes away'],
};

export function applyCrosshair(ch) {
  const r = document.documentElement.style;
  r.setProperty('--ch-color', ch.color);
  r.setProperty('--ch-size', ch.size * 2 + 'px');
  r.setProperty('--ch-gap', ch.gap * 2 + 'px');
  r.setProperty('--ch-th', ch.thickness * 2 + 'px');
  r.setProperty('--ch-outline', ch.outline ? '1px' : '0px');
  $('crosshair').classList.toggle('dot', ch.dot);
  $('ch-demo')?.classList.toggle('dot', ch.dot);
}

const fmt = (v, unit, step) => unit === '%' ? Math.round(v * 100) + '%' : unit === 's' ? Math.round(v * 1000) + 'ms'
  : (+v).toFixed(step < 0.1 ? 2 : step < 1 ? 1 : 0) + unit;

// A preset dropdown + one slider per bot parameter (BOT_SLIDERS) + the counter-strafe checkbox, in `box`.
// state: { preset, custom } accessors into the settings. Moving a slider switches the preset to Custom, starting
// from the values of the preset that was selected. onChange runs after every change. Returns { refresh }.
export function mountBotTuner(box, presetSel, prefix, state, onChange) {
  const id = (k) => `${prefix}-${k}`;
  box.innerHTML = `<label class="tuner-all hidden"><input type="checkbox" id="${id('all')}"> Show all settings</label>` +
    BOT_SLIDERS.map(([k, label, min, max, step]) => k === '#' ? `<h4 class="bot-group">${label}</h4>` :
    `<div class="row" data-k="${k}"><label><span class="lbl">${label}</span><small class="hint hidden"></small></label><span class="ctl"><input type="range" id="${id(k)}" min="${min}" max="${max}" step="${step}"><output id="${id(k)}-o"></output></span></div>`).join('') +
    `<div class="row" data-k="counterStrafe"><label>Counter-strafes before shooting</label><input type="checkbox" id="${id('counterStrafe')}"></div>`;
  const params = () => state.preset === 'custom' ? state.custom : BOT_PRESETS[state.preset] || BOT_PRESETS.hard; // hardpro shows Hard
  const refresh = () => {
    const p = params();
    presetSel.value = state.preset;
    for (const [k, , , , step, unit] of SLIDERS) {
      $(id(k)).value = p[k];
      $(id(k) + '-o').textContent = fmt(p[k], unit, step);
    }
    $(id('counterStrafe')).checked = p.counterStrafe;
  };
  const toCustom = () => {
    if (state.preset !== 'custom') { state.custom = { ...(BOT_PRESETS[state.preset] || BOT_PRESETS.hard) }; state.preset = 'custom'; }
  };
  presetSel.addEventListener('input', () => {
    if (presetSel.value === 'custom') state.custom = { ...(BOT_PRESETS[state.preset] || state.custom) };
    state.preset = presetSel.value;
    refresh(); onChange();
  });
  for (const [k] of SLIDERS) {
    const el = $(id(k));
    el.addEventListener('input', () => {
      toCustom();
      const c = state.custom;
      if (k === 'aimFreq' && simple && c.aimFreqNear) c.aimFreqNear = +(c.aimFreqNear * parseFloat(el.value) / c.aimFreq).toFixed(2);
      c[k] = parseFloat(el.value);
      if (k === 'burstMin' && c.burstMax < c.burstMin) c.burstMax = c.burstMin;
      if (k === 'burstMax' && c.burstMin > c.burstMax) c.burstMin = c.burstMax;
      if (k === 'strafeMinMs' && c.strafeMaxMs < c.strafeMinMs) c.strafeMaxMs = c.strafeMinMs;
      if (k === 'strafeMaxMs' && c.strafeMinMs > c.strafeMaxMs) c.strafeMinMs = c.strafeMaxMs;
      refresh(); onChange();
    });
  }
  $(id('counterStrafe')).addEventListener('input', (e) => { toCustom(); state.custom.counterStrafe = e.target.checked; onChange(); });
  // simple view on / off: only the SIMPLE sliders with plain labels, unless "Show all settings" is ticked
  let simple = false;
  const layout = () => {
    const all = $(id('all')).checked, few = simple && !all;
    box.querySelector('.tuner-all').classList.toggle('hidden', !simple);
    for (const el of box.querySelectorAll('h4.bot-group')) el.classList.toggle('hidden', few);
    for (const row of box.querySelectorAll('.row[data-k]')) {
      const k = row.dataset.k, sk = SIMPLE[k], label = BOT_SLIDERS.find(r => r[0] === k)?.[1] ?? 'Counter-strafes before shooting';
      row.classList.toggle('hidden', few && !sk);
      const lbl = row.querySelector('.lbl'), hint = row.querySelector('.hint');
      if (lbl) lbl.textContent = few && sk ? sk[0] : label;
      if (hint) { hint.textContent = few && sk ? sk[1] : ''; hint.classList.toggle('hidden', !(few && sk)); }
    }
  };
  $(id('all')).addEventListener('input', layout);
  refresh();
  return { refresh, setSimple(v) { simple = v; layout(); } };
}

export function initMenu(game) {
  const s = game.settings;
  initLab(game);
  initOnline(game);
  initAimProfile(game);

  // menu tabs: Play / Settings / Stats / Meta lab / Controls
  const showTab = (t) => {
    for (const b of document.querySelectorAll('.tab-btn')) b.classList.toggle('on', b.dataset.tab === t);
    for (const p of document.querySelectorAll('#menu .tab')) p.classList.toggle('hidden', p.id !== 'tab-' + t);
    if (t === 'stats') game.renderMenuStats();
  };
  for (const b of document.querySelectorAll('.tab-btn, .go-tab'))
    b.addEventListener('click', (e) => { e.preventDefault(); showTab(b.dataset.tab); });

  for (const el of document.querySelectorAll('input[name=mode]')) {
    el.checked = el.value === s.mode;
    // the strip on each tile: the sky of the room it plays in (Full drill: all of them)
    const map = { duel: s.map, bomb: s.bombMap, spray: 'range', strafe: 'range', aimtest: 'aimrange', spec: s.specMap, online: 'yard' }[el.value];
    el.parentElement.style.setProperty('--sky', el.value === 'd-full'
      ? `linear-gradient(90deg, ${STEPS.map((x, i) => `${ROOMS[x.room].accent} ${(i / STEPS.length * 100).toFixed(1)}% ${((i + 1) / STEPS.length * 100).toFixed(1)}%`).join(', ')})`
      : roomGradient(roomFor(el.value, map)));
    el.addEventListener('change', () => { s.mode = el.value; game.saveSettings(); showForMode(); });
  }
  // only the settings that matter for the chosen mode (data-when: space-separated tags)
  const showForMode = () => {
    const tags = new Set([s.mode]);
    if (s.mode === 'spec') {
      tags.add({ site: 'spec-site', aim: 'spec-aim', lane: 'spec-lane' }[s.specRounds] || 'spec-duel');
      if (s.specRounds === 'site' && Object.keys(MAPS[s.specMap]?.sites || {}).length > 1) tags.add('spec-site-2');
    }
    for (const el of document.querySelectorAll('#menu [data-when]'))
      el.classList.toggle('hidden', !el.dataset.when.split(' ').some(t => tags.has(t)));
    const site = s.mode === 'spec' && s.specRounds === 'site';
    const aim = s.mode === 'spec' && s.specRounds === 'aim';
    if (s.mode === 'd-check') showReport();
    if (s.mode === 'd-sens') showSensReport();
    if (s.mode === 'd-dodge' || s.mode === 'd-duel') showDodgeReport(s.mode.slice(2));
    if (s.mode === 'd-evade') showEvadeReport();
    if (s.mode === 'd-full') showFullReport();
    if (s.mode === 'd-ladder') showLadderReport();
    $('specA-label').textContent = aim ? 'Shooter (AK-47)' : site ? 'CTs (blue, M4A4)' : 'Blue bot (M4A4)';
    $('specB-label').textContent = site ? 'Ts (orange, AK-47)' : 'Orange bot (AK-47)';
    $('mode-title').textContent = { duel: 'Duel', bomb: 'Bomb site', spray: 'Spray lab', strafe: 'Moving dummies', spec: 'Spectate', online: 'Online', aimtest: 'Aim test',
      'd-check': 'Aim check', 'd-sens': 'Sensitivity finder', 'd-strafe': 'Counter-strafe', 'd-peek': 'Jiggle peek', 'd-transfer': 'Spray transfer', 'd-ladder': 'Burst control', 'd-dodge': 'Headshot the dodger', 'd-duel': 'Peek duel', 'd-evade': 'Dodge bullets', 'd-full': 'Full drill' }[s.mode] || 'Duel';
  };

  const mapSel = $('map'), setupSel = $('setup');
  if (!DUEL_MAPS.includes(s.map)) s.map = DUEL_MAPS[0];
  mapSel.innerHTML = DUEL_MAPS.map(id => `<option value="${id}">${MAPS[id].name}</option>`).join('');
  const fillSetups = () => {
    setupSel.innerHTML = '<option value="random">Random</option>' +
      MAPS[s.map].setups.map(x => `<option value="${x.id}">${x.name}</option>`).join('');
    if (!MAPS[s.map].setups.some(x => x.id === s.setup)) s.setup = 'random';
    setupSel.value = s.setup;
  };
  fillSetups();
  mapSel.value = s.map;
  mapSel.addEventListener('input', () => { s.map = mapSel.value; s.setup = 'random'; fillSetups(); game.saveSettings(); });

  const shown = []; // puts the settings back in their controls (after an import)
  const bind = (id, key, obj = s, parse = v => v, prop = 'value', after) => {
    const el = $(id), show = () => { el[prop] = obj[key]; };
    show(); shown.push(show);
    el.addEventListener('input', () => { obj[key] = parse(el[prop]); game.saveSettings(); game.applySettings(); after?.(); });
  };
  bind('setup', 'setup');
  bind('botRole', 'botRole');
  bind('recordDemos', 'recordDemos', s, v => v, 'checked');
  bind('bombMap', 'bombMap');
  bind('bombSide', 'bombSide');
  bind('bombEnemies', 'bombEnemies', s, v => +v);
  bind('drillTime', 'drillTime', s, v => +v);
  bind('drillReps', 'drillReps', s, v => +v);
  bind('surviveTime', 'surviveTime', s, v => +v);
  bind('evadeReps', 'evadeReps', s, v => +v);
  bind('fullLen', 'fullLen');
  bind('fullStart', 'fullStart');
  bind('specA', 'specA');
  bind('specB', 'specB');
  bind('specRounds', 'specRounds', s, v => v, 'value', () => showForMode());
  bind('specSite', 'specSite');
  bind('specRange', 'specRange');
  bind('specTeam', 'specTeam', s, v => +v);
  bind('specMap', 'specMap', s, v => v, 'value', () => showForMode());
  showForMode();
  // the lab's site choice only matters on maps with two sites
  const labSite = () => $('lab-site-wrap').classList.toggle('hidden', Object.keys(MAPS[$('lab-map').value]?.sites || {}).length < 2);
  $('lab-map').addEventListener('input', labSite); labSite();
  bind('weapon', 'weapon');
  bind('sens', 'sens', s, v => Math.max(0.01, parseFloat(v) || 1));
  bind('pitchRatio', 'pitchRatio', s, v => parseFloat(v) || 1);
  bind('volume', 'volume', s, parseFloat);
  bind('showSpeed', 'showSpeed', s, v => v, 'checked');
  bind('keyLayout', 'keyLayout');
  bind('stretch', 'stretch', s, v => v, 'value', () => game.resize());
  bind('showTracers', 'showTracers', s, v => v, 'checked');
  bind('showPattern', 'showPattern', s, v => v, 'checked');
  bind('ch-size', 'size', s.crosshair, parseFloat);
  bind('ch-gap', 'gap', s.crosshair, parseFloat);
  bind('ch-thickness', 'thickness', s.crosshair, parseFloat);
  bind('ch-color', 'color', s.crosshair);
  bind('ch-dot', 'dot', s.crosshair, v => v, 'checked');
  bind('ch-outline', 'outline', s.crosshair, v => v, 'checked');

  // import CS2 files: drop them anywhere on the page, or pick them in Settings
  const runImport = async (files) => {
    if (!files.length) return;
    document.querySelector('[data-tab="settings"]')?.click();
    const lines = await importFiles([...files], s);
    game.saveSettings(); game.applySettings(); game.resize(); shown.forEach(f => f());
    $('cfg-result').replaceChildren(...lines.map(l => { const d = document.createElement('div'); d.className = l.k; d.textContent = (l.k === 'ok' ? '✓ ' : '') + l.text; return d; }));
  };
  $('cfg-pick').addEventListener('click', () => $('cfg-file').click());
  $('cfg-file').addEventListener('change', async (e) => { await runImport(e.target.files); e.target.value = ''; });
  const hasFiles = (e) => e.dataTransfer?.types.includes('Files'), over = (on) => $('cfg-drop').classList.toggle('over', on);
  window.addEventListener('dragover', (e) => { if (hasFiles(e)) { e.preventDefault(); over(true); } });
  window.addEventListener('dragleave', (e) => { if (!e.relatedTarget) over(false); });
  window.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); over(false); runImport(e.dataTransfer.files); });

  // duel bot skill sliders (menu)
  mountBotTuner($('bot-sliders'), $('botPreset'), 'bot', {
    get preset() { return s.botPreset; }, set preset(v) { s.botPreset = v; },
    get custom() { return s.bot; }, set custom(v) { s.bot = v; },
  }, () => { game.saveSettings(); game.applySettings(); });

  // spectate bots: preset in the menu, full sliders in the in-game tuning panel (B while spectating)
  game.specTuners = ['A', 'B'].map(id => mountBotTuner($('tun' + id), $('tun' + id + '-preset'), 'tun' + id, {
    get preset() { return s['spec' + id]; }, set preset(v) { s['spec' + id] = v; $('spec' + id).value = v; },
    get custom() { return s['specCustom' + id]; }, set custom(v) { s['specCustom' + id] = v; },
  }, () => { game.saveSettings(); game.applySettings(); }));
  for (const id of ['A', 'B']) $('spec' + id).addEventListener('input', () => game.specTuners.forEach(t => t.refresh()));
  $('tuner-close').addEventListener('click', () => game.closeTuner());

  $('play').addEventListener('click', () => game.play(false));
  $('restart').addEventListener('click', () => game.play(true));
  $('reset-stats').addEventListener('click', () => { game.resetStats(); game.renderMenuStats(); });
  applyCrosshair(s.crosshair);
}

// ---------------------------------------------------------------- Online panel
function initOnline(game) {
  const s = game.settings, name = $('on-name'), room = $('on-room'), map = $('on-map');
  map.innerHTML = DUEL_MAPS.map(id => `<option value="${id}">${MAPS[id].name}</option>`).join('');
  if (!DUEL_MAPS.includes(s.onlineMap)) s.onlineMap = DUEL_MAPS[0];
  name.value = s.onlineName; room.value = game.room; map.value = s.onlineMap;
  // where friends can reach this server: the public address, else the local network one (only told to the host's browser)
  const local = ['localhost', '127.0.0.1'].includes(location.hostname);
  let info = {};
  const show = () => {
    const base = local ? info.public || info.lan || location.origin : location.origin;
    $('on-link').textContent = `${base}/?room=${game.room}`;
    $('on-hint').textContent = !local || info.public ? 'Friends open the link and press Play.'
      : `This link only works for people on your own network. For friends elsewhere, start the server with: python serve.py --online`;
    const n = game.net;
    $('on-leave').classList.toggle('hidden', !n);
    $('on-status').textContent = !n ? game.netError : !n.connected ? n.status : `In room ${n.room}: ${n.rows().map(r => r.name).join(', ')}${n.members.size < 2 ? ' (waiting for friends)' : ''}`;
  };
  const refresh = async () => {
    if (local && s.mode === 'online' && !document.hidden) try { info = await (await fetch('/info')).json(); } catch { info = {}; }
    show();
  };
  name.addEventListener('input', () => { s.onlineName = name.value; game.saveSettings(); });
  room.addEventListener('input', () => { const c = cleanRoom(room.value); room.value = c; if (c.length >= 3) game.room = c; show(); });
  room.addEventListener('change', () => { room.value = game.room; });
  map.addEventListener('input', () => { s.onlineMap = map.value; game.saveSettings(); });
  $('on-copy').addEventListener('click', async () => {
    const b = $('on-copy');
    let ok = true;
    try { await navigator.clipboard.writeText($('on-link').textContent); }
    catch { // no clipboard access (plain http on the local network): select the link and copy the old way
      getSelection().selectAllChildren($('on-link')); ok = document.execCommand('copy');
    }
    b.textContent = ok ? 'Copied' : 'Press Ctrl+C';
    setTimeout(() => { b.textContent = 'Copy link'; }, 1500);
  });
  $('on-leave').addEventListener('click', () => { game.leaveRoom(); game.frozen = false; game.setCenter('', ''); });
  for (const el of document.querySelectorAll('input[name=mode]')) el.addEventListener('change', () => setTimeout(refresh));
  game.onNet = show;
  refresh();
  setInterval(refresh, 3000);
}

// ---------------------------------------------------------------- Meta lab panel
function initLab(game) {
  const run = $('lab-run'), prog = $('lab-prog'), status = $('lab-status');
  const report = () => { $('lab-report').innerHTML = labReport(game); };
  run.addEventListener('click', async () => {
    if (game.lab.running) { game.lab.stop(); return; }
    run.textContent = 'Stop';
    status.textContent = 'Preparing Quarry (sight lines)…';
    await game.lab.run({ rounds: +$('lab-rounds').value, site: $('lab-site').value, map: $('lab-map').value, preset: $('lab-preset').value }, (p) => {
      prog.value = p.done / p.total;
      status.textContent = `${p.done} / ${p.total} rounds · ${p.rps.toFixed(0)} rounds/s · attackers win ${(p.tWin * 100).toFixed(0)}% · planted ${(p.planted * 100).toFixed(0)}%`;
      if (p.done % 50 < 5) report();
    });
    run.textContent = 'Run';
    status.textContent += ' · done, saved';
    report();
  });
  $('lab-export').addEventListener('click', () => {
    if (!game.learner) { status.textContent = 'Nothing learned yet on this map (run the lab or watch site rounds first).'; return; }
    const blob = new Blob([JSON.stringify(game.learner.toJSON())], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `meta-${game.learner.mapId}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });
  $('lab-import').addEventListener('click', () => $('lab-file').click());
  $('lab-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const j = JSON.parse(await f.text());
      if (!game.learner) { status.textContent = 'Load Quarry first (run the lab once or start site rounds), then import.'; return; }
      if (!game.learner.fromJSON(j)) { status.textContent = 'That file is for another map or another version of this map.'; return; }
      await game.learner.save(); status.textContent = `Imported ${game.learner.rounds} rounds of meta.`; report();
    } catch { status.textContent = 'Could not read that file.'; }
    e.target.value = '';
  });
  $('lab-reset').addEventListener('click', () => {
    if (!game.learner) return;
    if (!confirm('Forget everything learned on this map?')) return;
    game.learner.reset(); status.textContent = 'Learned meta reset.'; report();
  });
  game.onMetaReady = report;
  report();
}

// top / bottom hold spots and attack plans per site
function labReport(game) {
  const L = game.learner;
  if (!L || !game.meta) return '<p class="note">No learned meta loaded (Quarry loads when you run the lab or start site rounds).</p>';
  const def = MAPS[L.mapId], vis = game.meta.vis;
  const pct = (v) => (v * 100).toFixed(0) + '%';
  const where = (k) => {
    const p = vis.pos(k);
    const area = Object.values(def.areas).find(a => a.rects.some(([x0, z0, x1, z1]) => p.x >= x0 && p.x < x1 && p.z >= z0 && p.z < z1));
    return `${area ? area.name : 'near site'} (${Math.floor(p.x / 64 + 32)}, ${Math.floor(p.z / 64 + 32)})${p.y > 8 ? ` · up ${Math.round(p.y)}` : ''}`;
  };
  let html = '';
  for (const key of Object.keys(def.sites)) {
    const t = L.table(game.meta.siteCtxFor(key));
    const rows = t.spots.filter(s => s.n >= 1);
    const show = rows.length > 8 ? [...rows.slice(0, 5), null, ...rows.slice(-3)] : rows;
    html += `<div><h4>${key} site · ${t.rounds.toFixed ? Math.round(t.rounds) : t.rounds} rounds</h4>
      <table><tr class="k"><td>Hold spot (defender win rate)</td><td></td><td class="n">n</td></tr>
      ${show.map(s => s === null ? '<tr><td>…</td><td></td><td></td></tr>' : `<tr class="${s.control ? 'bad' : ''}"><td>${where(s.k)}${s.control ? ' · control (sees no entry)' : ''}</td><td>${pct(s.mean)}</td><td class="n">${s.n.toFixed(0)}</td></tr>`).join('') || '<tr><td colspan=3 class="k">no rounds yet</td></tr>'}
      </table>
      <table style="margin-top:6px"><tr class="k"><td>Attack plan (attacker win rate)</td><td></td><td class="n">n</td></tr>
      ${t.plans.map(p => `<tr><td>${p.name} · ${p.style}</td><td>${pct(p.mean)}</td><td class="n">${p.n.toFixed(0)}</td></tr>`).join('')}
      </table></div>`;
  }
  return html;
}

// ---------------------------------------------------------------- Aim test: your measured profile
function initAimProfile(game) {
  const show = () => { $('aim-profile').innerHTML = profileHtml(loadProfile()); };
  onProfileChange(() => { show(); game.specTuners?.forEach(t => t.refresh()); });
  show();
  $('ap-export').addEventListener('click', () => {
    const p = loadProfile(); if (!p) return;
    const blob = new Blob([JSON.stringify(p)], { type: 'application/json' });
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'my-aim-profile.json'; a.click();
  });
  $('ap-import').addEventListener('click', () => $('ap-file').click());
  $('ap-file').addEventListener('change', async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (!f) return;
    try { const p = JSON.parse(await f.text()); if (!p?.params) throw 0; saveProfile(p); }
    catch { $('aim-profile').insertAdjacentHTML('afterbegin', '<p class="note" style="color:#ff8b8b">Not an aim profile file.</p>'); }
  });
  $('ap-delete').addEventListener('click', () => {
    if (!loadProfile() || !confirm('Delete your measured aim profile? The "You" bot level goes away.')) return;
    const s = game.settings;
    for (const k of ['botPreset', 'specA', 'specB']) if (s[k] === 'you') { s[k] = 'medium'; const el = $(k); if (el) el.value = 'medium'; }
    game.saveSettings(); clearProfile(); game.applySettings();
  });
}
