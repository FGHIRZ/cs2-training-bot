// Import from CS2 files dropped on the menu (or picked in Settings): sensitivity, vertical / horizontal ratio,
// crosshair and stretched aspect ratio. Reads:
//   *.cfg (autoexec…)                    sensitivity, m_yaw, m_pitch, cl_crosshair…
//   cs2_user_convars_0_slot0.vcfg        the same, as "name" "value" lines
//   cs2_video.txt                        the resolution (a .cfg never holds it)
// Nothing leaves the browser. Binds, aliases and every other command are ignored.
import { YAW_DEG_PER_COUNT } from './config.js';

export const STRETCH = { '4:3': 4 / 3, '5:4': 5 / 4, '16:10': 16 / 10 };
export const DEFAULT_PITCH = 0.022;

// every `name value` in the text, last one wins. Quotes, // comments and ; between commands work as in the console
export function parseCfg(text) {
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    let words = [], m;
    const end = () => { if (words.length >= 2) out[words[0].toLowerCase()] = words[1]; words = []; };
    const re = /\/\/.*|"([^"]*)"?|;|[^\s;"]+/g;
    while ((m = re.exec(line))) {
      if (m[0].startsWith('//')) break;
      if (m[0] === ';') end(); else words.push(m[1] ?? m[0]);
    }
    end();
  }
  return out;
}

const PRESET_COLORS = [[250, 50, 50], [50, 250, 50], [250, 250, 50], [50, 50, 250], [50, 250, 250]]; // cl_crosshaircolor 0-4 (5 = custom)
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// What the files say, as our settings: { sens, pitchRatio, stretch, crosshair: {…} } with only what was found.
// screenH: the height the game is shown at here (CSS px); dpr: device pixels per CSS px
export function cfgToSettings(c, { screenH = 1080, dpr = 1 } = {}) {
  const num = (...names) => { for (const n of names) { const v = parseFloat(c[n]); if (Number.isFinite(v)) return v; } return undefined; };
  const bool = (...names) => { for (const n of names) if (n in c) return /^true$/i.test(c[n]) || parseFloat(c[n]) > 0; return undefined; };
  const out = {}, ch = {};

  // mouse: we keep one sensitivity (at m_yaw 0.022) and how much faster up/down is than sideways
  const sens = num('sensitivity'), yaw = num('m_yaw') || YAW_DEG_PER_COUNT, pitch = num('m_pitch');
  if (sens > 0) out.sens = clamp(+(sens * Math.abs(yaw) / YAW_DEG_PER_COUNT).toFixed(4), 0.01, 100);
  if (pitch || num('m_yaw')) out.pitchRatio = +((pitch || DEFAULT_PITCH) / Math.abs(yaw)).toFixed(4);

  // resolution
  const w = num('setting.defaultres'), h = num('setting.defaultresheight');
  if (w > 0 && h > 0) {
    out.res = [w, h];
    out.stretch = Object.keys(STRETCH).find((k) => Math.abs(w / h - STRETCH[k]) < 0.02) || '';
  }

  // Crosshair, in pixels. CS2's reworked crosshair (cl_crosshair_length / _gap / _thickness) is in pixels of the game's
  // own resolution, the gap measured from the centre. The older commands scale with the height (value x height / 480)
  // with a gap that starts 4 px out. A file with any of the new names is read as pixels throughout.
  const isNew = ['cl_crosshair_length', 'cl_crosshair_gap', 'cl_crosshair_thickness'].some((n) => n in c);
  const refH = num('cl_crosshair_screen_height') || h;
  const css = (px) => (refH ? px * screenH / refH : px / dpr);
  const set = (key, px, min) => { if (px !== undefined) ch[key] = Math.max(min, Math.round(css(px))) / 2; }; // ours: 1 = 2 px
  if (isNew) {
    set('size', num('cl_crosshair_length', 'cl_crosshairsize'), 0);
    set('thickness', num('cl_crosshair_thickness', 'cl_crosshairthickness'), 1);
    set('gap', num('cl_crosshair_gap'), -200);
  } else {
    const H = refH || screenH * dpr, y = (v) => (v === undefined ? undefined : v * H / 480);
    const size = num('cl_crosshairsize'), th = num('cl_crosshairthickness'), gap = num('cl_crosshairgap');
    set('size', y(size), 0);
    set('thickness', y(th), 1);
    if (gap !== undefined) set('gap', Math.trunc(gap + 4) + Math.floor(Math.max(1, y(th ?? 0.5)) / 2), -200);
  }
  const preset = PRESET_COLORS[num('cl_crosshaircolor')];
  const rgb = isNew || !preset ? ['r', 'g', 'b'].map((k) => num('cl_crosshaircolor_' + k)) : preset;
  if (rgb.every((v) => v !== undefined)) ch.color = '#' + rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('');
  const dot = bool('cl_crosshairdot', 'cl_crosshair_dot'), outline = bool('cl_crosshair_drawoutline');
  if (dot !== undefined) ch.dot = dot;
  if (outline !== undefined) ch.outline = outline;
  if (Object.keys(ch).length) out.crosshair = ch;
  return out;
}

// Reads the files, changes the settings and returns lines to show: [{ text, k: 'ok' | 'note' }]
export async function importFiles(files, s) {
  const c = {};
  for (const f of files) if (f.size < 2e6) Object.assign(c, parseCfg(await f.text()));
  const n = cfgToSettings(c, { screenH: screen.height, dpr: window.devicePixelRatio || 1 });
  const lines = [], ok = (text) => lines.push({ text, k: 'ok' }), note = (text) => lines.push({ text, k: 'note' });
  if (n.sens !== undefined) { ok(`Sensitivity: ${s.sens} → ${n.sens}`); s.sens = n.sens; }
  if (n.pitchRatio !== undefined) { ok(`Vertical sensitivity: ×${s.pitchRatio} → ×${n.pitchRatio}`); s.pitchRatio = n.pitchRatio; }
  if (n.crosshair) {
    Object.assign(s.crosshair, n.crosshair);
    const names = { size: 'size', gap: 'gap', thickness: 'thickness', color: 'colour', dot: 'dot', outline: 'outline' };
    ok(`Crosshair: ${Object.keys(n.crosshair).map((k) => names[k]).join(', ')}`);
  }
  if (n.res) { s.stretch = n.stretch; ok(`Aspect ratio: ${n.res.join('×')} → ${n.stretch ? n.stretch + ' stretched' : 'not stretched'}`); }
  if (!lines.length) note('Nothing to import in there: no sensitivity, crosshair or resolution found.');
  else if (!n.res) note(`No aspect ratio in there: CS2 keeps it in cs2_video.txt (Steam\\userdata\\<your id>\\730\\local\\cfg). Drop that file too, or pick it above.${Math.abs((n.pitchRatio || 1) - 4 / 3) < 0.02 && !s.stretch ? ' Your ×1.33 vertical suggests 4:3 stretched.' : ''}`);
  return lines;
}
