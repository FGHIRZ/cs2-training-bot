// Aim test, part 3: your measured aim, kept in this browser and offered as the "You" bot level.
// The bot level = the closest preset (for everything the test doesn't measure: movement, bursts, crosshair placement,
// site-round behaviour) with the measured aim settings on top.
import { BOT_PRESETS } from '../config.js';

const KEY = 'duelTrainer.aimProfile.v1';
// every bot level dropdown in the page
const SELECTS = ['botPreset', 'specA', 'specB', 'tunA-preset', 'tunB-preset', 'lab-preset'];

export function loadProfile() {
  try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
}

export function saveProfile(prof) {
  try { localStorage.setItem(KEY, JSON.stringify(prof)); }
  catch { // too big with the raw recording: keep the result
    try { localStorage.setItem(KEY, JSON.stringify({ ...prof, recording: null })); } catch { /* storage full */ }
  }
  installProfile(prof);
  return prof;
}

export function clearProfile() {
  try { localStorage.removeItem(KEY); } catch { /* private mode */ }
  delete BOT_PRESETS.you;
  for (const id of SELECTS) document.getElementById(id)?.querySelector('option[value=you]')?.remove();
  onChange?.();
}

// makes BOT_PRESETS.you and adds "You" to every level dropdown
export function installProfile(prof) {
  if (!prof?.params) return;
  BOT_PRESETS.you = { ...(BOT_PRESETS[prof.base] || BOT_PRESETS.medium), ...prof.params };
  for (const id of SELECTS) {
    const sel = document.getElementById(id);
    if (!sel || sel.querySelector('option[value=you]')) continue;
    const o = document.createElement('option'); o.value = 'you'; o.textContent = 'You (measured)';
    sel.insertBefore(o, sel.querySelector('option[value=custom]'));
  }
  onChange?.();
}

let onChange = null;
export function onProfileChange(f) { onChange = f; }

// the menu's report: your numbers next to the bot fitted to them
export function profileHtml(prof) {
  if (!prof) return '<p class="note">No measurement yet. Press Play to take the test (about 3 minutes).</p>';
  const m = prof.measured || {}, b = prof.bot || {};
  const v = (x, u) => x == null ? '—' : `${x}${u}`;
  const row = (name, a, c, u) => `<tr><td>${name}</td><td>${v(a, u)}</td><td>${v(c, u)}</td></tr>`;
  const sizes = ['small', 'medium', 'large'];
  const P = prof.params;
  return `<p class="note">Measured ${new Date(prof.date).toLocaleString()} · closest preset: <b>${prof.base}</b>. The bot level
      <b>You (measured)</b> is in every bot dropdown.</p>
    <table class="aimprof"><tr class="k"><td></td><td>You</td><td>Bot "You" (simulated)</td></tr>
      ${row('Reaction', m.reactionMs, P.reactionMs, ' ms')}
      ${sizes.map((s, i) => row(`Flick, ${s}: time to shot`, m.flickMs?.[i], b.flickMs?.[i], ' ms')).join('')}
      ${sizes.map((s, i) => row(`Flick, ${s}: first-shot error`, m.flickErr?.[i], b.flickErr?.[i], '°')).join('')}
      ${row('Tracking error', m.trackErr, b.trackErr, '°')}
      ${row('Tracking lag', m.trackLagMs, b.trackLagMs, ' ms')}
      ${row('Spray: average pull error', m.sprayErr, b.sprayErr, '°')}
      ${row('Head first (still / moving)', m.headStill == null ? null : `${Math.round(m.headStill * 100)}% / ${Math.round((m.headMoving ?? 0) * 100)}%`, null, '')}
    </table>`;
}
