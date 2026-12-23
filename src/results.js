// Full drill feedback page (results.html): one run in detail, and your progress across runs.
// Runs come from this browser (localStorage 'fullHist', written by fulldrill.js) and from disk (GET /fullruns:
// research/demos/full/*.json), merged by date, so clearing the browser loses nothing.
const $ = (id) => document.getElementById(id);
const NAMES = { A: 'Stop at the gap', B: 'Shoot under fire', C: 'Headshot the dodger', D: 'Headshots on the beat', E: 'Peek duel', F: 'Burst control' };
const WHY = { m: 'moving', e: 'early', l: 'late', o: 'off the beat', n: 'no strafe', d: 'two on one click', '?': 'other' };
const css = (v) => getComputedStyle(document.body).getPropertyValue(v).trim();
const C = {}; // colours, read once from results.html's CSS variables
const fmtDate = (d, long) => new Date(d).toLocaleString([], long ? { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' } : { day: 'numeric', month: 'short' });
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const tip = (html) => ` data-tip="${esc(html)}"`;

// ---------------------------------------------------------------- data
async function loadRuns() {
  let local = []; try { local = JSON.parse(localStorage.getItem('fullHist') || '[]'); } catch { /* ignore */ }
  let disk = [], diskOk = false;
  try { const r = await fetch('/fullruns'); if (r.ok) { disk = await r.json(); diskOk = true; } } catch { /* opened without the server */ }
  const byDate = new Map();
  for (const r of [...disk, ...local]) if (r?.date && r.results) byDate.set(r.date, r); // same run in both: one copy
  return { runs: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)), nLocal: local.length, nDisk: disk.length, diskOk };
}

const pctOf = (a, b) => (b ? (100 * a) / b : null);
// the numbers followed over time: higher is better unless lower: true
const METRICS = [
  { id: 'score', step: 'All', name: 'Score a minute', unit: '', get: (r) => { const q = Object.values(r).filter((x) => x.score != null); return q.length ? q.reduce((a, x) => a + x.score, 0) / q.reduce((a, x) => a + x.mins, 0) : null; } },
  { id: 'Ahits', step: 'A', name: 'Hits a minute', unit: '', dec: 1, get: (r) => (r.A?.ring ? r.A.ring.hits / r.A.mins : null) },
  { id: 'Aclean', step: 'A', name: 'First try good', unit: '%', get: (r) => (r.A?.ring ? pctOf(r.A.ring.clean, r.A.ring.hits) : null) },
  { id: 'Bbest', step: 'B', name: 'Best life', unit: ' bullets', get: (r) => r.B?.best ?? null },
  { id: 'Bpts', step: 'B', name: 'Good bullets a minute', unit: '', dec: 1, get: (r) => (r.B?.points != null ? r.B.points / r.B.mins : null) },
  { id: 'Bavg', step: 'B', name: 'Average life', unit: ' s', dec: 1, get: (r) => r.B?.avgLife ?? null },
  { id: 'Ckill', step: 'C', name: 'Kills', unit: '%', get: (r) => r.C && pctOf(r.C.wins, r.C.reps) },
  { id: 'Dscore', step: 'D', name: 'Kills a minute (body = ½)', unit: '', dec: 1, get: (r) => r.D && (r.D.wins + 0.5 * (r.D.half || 0)) / r.D.mins },
  { id: 'Dgood', step: 'D', name: 'Good taps', unit: '%', get: (r) => r.D && pctOf(r.D.tempo.good, r.D.tempo.clicks) },
  { id: 'Ewon', step: 'E', name: 'Duels won', unit: '%', get: (r) => r.E && pctOf(r.E.wins, r.E.reps) },
  { id: 'Elevel', step: 'E', name: 'Bot level reached (50 = Hard, 100 = Pro)', unit: '%', get: (r) => (r.E?.peak != null ? 100 * r.E.peak : null) },
  { id: 'Fpass', step: 'F', name: 'Bursts passed', unit: '', get: (r) => r.F?.passed ?? null },
  { id: 'Fclean', step: 'F', name: 'Pass rate', unit: '%', get: (r) => (r.F?.passed != null ? pctOf(r.F.passed, r.F.tries) : null) },
];
const fmtV = (m, v) => (v == null ? '—' : `${v.toFixed(m.dec ?? 0)}${m.unit}`);
function deltaHtml(m, now, before, what) {
  if (now == null || before == null) return '';
  const d = now - before, better = m.lower ? d < 0 : d > 0, small = Math.abs(d) < (m.dec ? 0.05 : 0.5);
  const unit = m.unit === '%' ? ' pts' : m.unit;
  return `<span class="delta ${small ? 'same' : better ? 'up' : 'down'}">${small ? '=' : (d > 0 ? '▲ +' : '▼ ') + d.toFixed(m.dec ?? 0) + unit} ${what}</span>`;
}

// ---------------------------------------------------------------- chart pieces (plain SVG)
let W = 560; const H = 190, M = { l: 42, r: 14, t: 12, b: 30 };
const lin = (d0, d1, r0, r1) => (v) => r0 + ((v - d0) / (d1 - d0 || 1)) * (r1 - r0);
function niceMax(v) { const p = 10 ** Math.floor(Math.log10(v || 1)), k = v / p; return (k <= 1 ? 1 : k <= 2 ? 2 : k <= 5 ? 5 : 10) * p; }
function yAxis(y, ticks, fmt, w = W) {
  return ticks.map((t) => `<line x1="${M.l}" x2="${w - M.r}" y1="${y(t)}" y2="${y(t)}" stroke="${C.grid}" stroke-width="1"/>
    <text x="${M.l - 6}" y="${y(t) + 4}" text-anchor="end">${fmt(t)}</text>`).join('');
}
function xAxisSecs(x, dur, h = H) {
  const step = dur > 150 ? 60 : 30, out = [];
  for (let t = 0; t <= dur + 0.01; t += step) out.push(`<line x1="${x(t)}" x2="${x(t)}" y1="${h - M.b}" y2="${h - M.b + 4}" stroke="${C.axis}"/><text x="${x(t)}" y="${h - M.b + 16}" text-anchor="middle">${t % 60 ? `${Math.floor(t / 60)}:30` : `${t / 60}:00`}</text>`);
  return out.join('') + `<line x1="${M.l}" x2="${W - M.r}" y1="${h - M.b}" y2="${h - M.b}" stroke="${C.axis}"/>`;
}
const cross = (cx, cy, r, col) => `<path d="M${cx - r} ${cy - r}L${cx + r} ${cy + r}M${cx - r} ${cy + r}L${cx + r} ${cy - r}" stroke="${col}" stroke-width="2" stroke-linecap="round"/>`;
const hit = (cx, cy, html) => `<circle cx="${cx}" cy="${cy}" r="9" fill="transparent"${tip(html)}/>`;

// D (and A in older runs): every tap, how far off the click (the green band is the window that counts)
function tapChart(r) {
  const dur = r.mins * 60, x = lin(0, dur, M.l, W - M.r), y = lin(-320, 320, H - M.b, M.t + 14), win = 250;
  let s = `<rect x="${M.l}" y="${y(win)}" width="${W - M.l - M.r}" height="${y(-win) - y(win)}" fill="${C.good}" opacity="0.08"/>`;
  s += yAxis(y, [-250, 0, 250], (t) => (t ? `${t > 0 ? '+' : ''}${t}` : '0'));
  s += `<text x="${M.l - 6}" y="${M.t + 6}" text-anchor="end">off</text><text x="${M.l + 4}" y="${y(-win) - 4}" opacity="0.8">early</text><text x="${M.l + 4}" y="${y(win) + 12}" opacity="0.8">late</text>`;
  s += xAxisSecs(x, dur);
  for (const t of r.skipped || []) s += `<line x1="${x(t)}" x2="${x(t)}" y1="${H - M.b - 7}" y2="${H - M.b}" stroke="${C.neutral}" stroke-width="2"${tip(`${t.toFixed(0)} s · a click with no tap`)}/>`;
  for (const [t, ok, dt, bpm, why] of r.taps || []) {
    const cx = x(t), cy = dt == null ? M.t + 2 : y(Math.max(-310, Math.min(310, dt)));
    const label = `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} · ${bpm} BPM · ${ok ? '<b style="color:' + C.good + '">good</b>' : '<b style="color:' + C.bad + '">' + (WHY[why] || 'bad') + '</b>'}${dt != null ? ` · ${dt > 0 ? '+' : ''}${dt} ms` : ''}`;
    s += ok ? `<circle cx="${cx}" cy="${cy}" r="4" fill="${C.good}" stroke="${C.surface}" stroke-width="1.5"/>` : cross(cx, cy, 3.5, C.bad);
    s += hit(cx, cy, label);
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Each tap's timing against the click">${s}</svg>
    <div class="legend"><span><i style="background:${C.good}"></i>good tap</span><span><b style="color:${C.bad}">×</b> bad tap</span><span><b style="color:${C.neutral}">|</b> click with no tap</span><span>green band: the ±250 ms window</span></div>`;
}
// A / D: what went wrong, by reason
function reasonBars(r) {
  const n = {}; for (const [, ok, , , why] of r.taps || []) if (!ok) n[why] = (n[why] || 0) + 1;
  if (r.skipped?.length) n.skip = r.skipped.length;
  const rows = Object.entries(n).sort((a, b) => b[1] - a[1]);
  if (!rows.length) return '<p class="note">No bad taps. Clean.</p>';
  return bars(rows.map(([k, v]) => [k === 'skip' ? 'no tap on a click' : WHY[k], v, k === 'skip' ? C.neutral : C.bad]));
}
// rows: [label, count, colour], biggest first
function bars(rows) {
  const max = rows[0][1], bw = 300, rh = 22, h = rows.length * rh + 4;
  const s = rows.map(([k, v, col], i) => `<text x="0" y="${i * rh + 15}">${k}</text>
    <rect x="130" y="${i * rh + 5}" width="${Math.max(3, (v / max) * bw)}" height="13" rx="3" fill="${col}"${tip(`${v} × ${k}`)}/>
    <text x="${136 + (v / max) * bw}" y="${i * rh + 15}" style="fill:${C.text}">${v}</text>`).join('');
  return `<svg viewBox="0 0 ${W} ${h}" role="img" aria-label="Bad taps by reason">${s}</svg>`;
}
// B: each life, in order
function livesChart(r) {
  const pts = r.lifePts, L = pts || r.lives || [], n = L.length, best = pts ? r.best : r.longest, mean = pts ? r.avgPts : r.avgLife, u = pts ? '' : ' s', dec = pts ? 0 : 1;
  if (!n) return '<p class="note">No lives recorded.</p>';
  const top = niceMax(Math.max(...L, 1)), y = lin(0, top, H - M.b, M.t), bw = Math.min(28, (W - M.l - M.r) / n - 2);
  let s = yAxis(y, [0, top / 2, top], (t) => `${t}${u}`);
  L.forEach((v, i) => {
    const x0 = M.l + (i + 0.5) * ((W - M.l - M.r) / n) - bw / 2, h = Math.max(2, (H - M.b) - y(v));
    s += `<rect x="${x0}" y="${(H - M.b) - h}" width="${bw}" height="${h}" rx="${Math.min(4, bw / 2)}" fill="${v === best ? C.s1 : C.s1dim}"${tip(`life ${i + 1}: <b>${v.toFixed(dec)}${pts ? ' bullets' : ' s'}</b>${pts ? ` in ${r.lives[i].toFixed(1)} s` : ''}${i === n - 1 && n > r.deaths ? ' (still alive at the end)' : ''}`)}/>`;
  });
  if (mean != null) s += `<line x1="${M.l}" x2="${W - M.r}" y1="${y(mean)}" y2="${y(mean)}" stroke="${C.text}" stroke-dasharray="4 4" opacity="0.6"/><text x="${M.l + 4}" y="${y(mean) - 5}" style="fill:${C.text}">average ${mean.toFixed(1)}${u}</text>`;
  s += `<line x1="${M.l}" x2="${W - M.r}" y1="${H - M.b}" y2="${H - M.b}" stroke="${C.axis}"/><text x="${(W + M.l) / 2}" y="${H - M.b + 16}" text-anchor="middle">each life, in order →</text>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${pts ? 'Good bullets of each life' : 'Length of each life'}">${s}</svg>`;
}
// A: how long each gap took you, and what the bad shots were
function gapChart(r) {
  const G = r.gaps || [], dur = r.mins * 60;
  if (!G.length) return '<p class="note">No hit in this run.</p>';
  const top = niceMax(Math.max(...G.map((e) => e[1] / 1000), 1)), x = lin(0, dur, M.l, W - M.r), y = lin(0, top, H - M.b, M.t + 6);
  let s = yAxis(y, [0, top / 2, top], (t) => `${t} s`) + xAxisSecs(x, dur);
  for (const [t, ms, clean, tries, half, small] of G) {
    const cx = x(t), cy = y(ms / 1000), col = clean ? C.good : C.warn;
    s += `<line x1="${cx}" x2="${cx}" y1="${H - M.b}" y2="${cy}" stroke="${col}" stroke-width="2" opacity="0.45"/><circle cx="${cx}" cy="${cy}" r="4" fill="${col}" stroke="${C.surface}" stroke-width="1.5"/>`;
    s += hit(cx, cy, `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} · hit after <b>${(ms / 1000).toFixed(1)} s</b> · ${clean ? 'first try' : `${tries} tries`} · gap ${(2 * half).toFixed(0)} units wide${small ? ' · small move' : ''}`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Time to hit at each gap">${s}</svg>
    <div class="legend"><span><i style="background:${C.good}"></i>first try good</span><span><i style="background:${C.warn}"></i>needed more tries</span><span>height: how long that gap took you (it narrows from left to right)</span></div>`;
}
function gapWhy(r) {
  const q = r.ring, rows = [['moving', q.moving, C.bad], ['moved again', q.again, C.bad], ['no real strafe', q.lazy, C.bad], ['blocked by cylinder', q.blocked, C.bad], ['missed the sphere', q.out, C.bad]].filter((e) => e[1]).sort((a, b) => b[1] - a[1]);
  return rows.length ? bars(rows) : '<p class="note">No bad shots. Clean.</p>';
}
// D, no time limit: how long each bot took
function killTimeChart(r) {
  const ev = r.ev || [], dur = r.mins * 60;
  if (!ev.length) return '<p class="note">No bot hit in this run.</p>';
  const top = niceMax(Math.max(...ev.map((e) => (e[2] || 0) / 1000), 1)), x = lin(0, dur, M.l, W - M.r), y = lin(0, top, H - M.b, M.t + 6);
  let s = yAxis(y, [0, top / 2, top], (t) => `${t} s`) + xAxisSecs(x, dur);
  for (const [t, res, ms] of ev) {
    const cx = x(t), cy = y((ms || 0) / 1000), col = res === 1 ? C.good : C.warn, what = res === 1 ? 'headshot' : 'body shot on tempo (½)';
    s += `<line x1="${cx}" x2="${cx}" y1="${H - M.b}" y2="${cy}" stroke="${col}" stroke-width="2" opacity="0.45"/><circle cx="${cx}" cy="${cy}" r="4" fill="${col}" stroke="${C.surface}" stroke-width="1.5"/>`;
    s += hit(cx, cy, `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} · <b style="color:${col}">${what}</b> after ${((ms || 0) / 1000).toFixed(1)} s`);
  }
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Time to hit each bot">${s}</svg>
    <div class="legend"><span><i style="background:${C.good}"></i>headshot</span><span><i style="background:${C.warn}"></i>body on tempo (½)</span><span>height: how long that bot took you</span></div>`;
}
// C / D / E: each bot (top: killed, bottom: not) and the success rate over the last 8 bots
function repChart(r, id) {
  if (r.free) return killTimeChart(r);
  const ev = r.ev || [], dur = r.mins * 60;
  if (!ev.length) return '<p class="note">No per-bot detail for this run (recorded from the next run on).</p>';
  const x = lin(0, dur, M.l, W - M.r), y = lin(0, 100, H - M.b - 16, M.t + 16);
  let s = yAxis(y, [0, 50, 100], (t) => `${t}%`) + xAxisSecs(x, dur);
  const pts = ev.map((e, i) => { const w = ev.slice(Math.max(0, i - 7), i + 1); return [x(e[0]), y((100 * w.reduce((a, q) => a + Math.max(0, q[1]), 0)) / w.length)]; });
  s += `<path d="${pts.map((p, i) => (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('')}" fill="none" stroke="${C.s1}" stroke-width="2" stroke-linejoin="round"/>`;
  for (const [t, res, ms, k] of ev) {
    const cx = x(t), topRow = res > 0, cy = topRow ? M.t + 4 : H - M.b - 6;
    const what = res === 1 ? (id === 'E' ? 'won' : 'headshot') : res === 0.5 ? 'body shot on tempo (½)' : res === -1 ? 'it killed you' : id === 'E' ? 'lost (time up)' : 'missed / time up';
    const col = res === 1 ? C.good : res === 0.5 ? C.warn : res === -1 ? C.bad : C.neutral;
    s += res === -1 ? cross(cx, cy, 3.5, col) : `<circle cx="${cx}" cy="${cy}" r="4" fill="${col}" stroke="${C.surface}" stroke-width="1.5"/>`;
    s += hit(cx, cy, `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')} · <b style="color:${col}">${what}</b>${ms != null ? ` in ${ms} ms` : ''} · bot difficulty ${Math.round(k * 100)}%`);
  }
  const keys = [[C.good, id === 'E' ? 'won' : 'headshot'], ...(id === 'D' ? [[C.warn, 'body on tempo (½)']] : []), [C.neutral, id === 'E' ? 'time up' : 'missed / time up'], ...(id === 'E' ? [[C.bad, 'it killed you', true]] : [])];
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Each bot and the success rate over time">${s}</svg>
    <div class="legend">${keys.map(([c, l, x]) => (x ? `<span><b style="color:${c}">×</b> ${l}</span>` : `<span><i style="background:${c}"></i>${l}</span>`)).join('')}<span><i style="background:${C.s1};border-radius:1px;height:2px;width:14px;vertical-align:3px"></i>success over the last 8 bots</span></div>
    ${id !== 'D' ? `<p class="note">${r.peak != null ? 'The bot gets harder each time you win, a bit easier each time you lose.' : 'The bot gets harder from left to right.'}</p>` : ''}`;
}
// F: how often you passed, by the number of bullets in the spray
function ladderChart(r) {
  const by = Object.entries(r.by || {}); if (!by.length) return '<p class="note">No detail by length for this run.</p>';
  const y = lin(0, 100, H - M.b, M.t + 14), slot = (W - M.l - M.r) / Math.max(6, by.length), bw = Math.min(46, slot - 10);
  let s = yAxis(y, [0, 50, 100], (t) => `${t}%`);
  by.forEach(([n, [ok, all]], i) => {
    const v = (100 * ok) / all, cx = M.l + (i + 0.5) * slot, h = Math.max(2, H - M.b - y(v));
    s += `<rect x="${cx - bw / 2}" y="${H - M.b - h}" width="${bw}" height="${h}" rx="4" fill="${C.s1}"${tip(`${n} bullet${n === '1' ? '' : 's'}: <b>${Math.round(v)}%</b> · ${ok} passed of ${all} tries`)}/>
      <text x="${cx}" y="${H - M.b - h - 5}" text-anchor="middle" style="fill:${C.text}">${ok}/${all}</text><text x="${cx}" y="${H - M.b + 16}" text-anchor="middle">${n}</text>`;
  });
  s += `<line x1="${M.l}" x2="${W - M.r}" y1="${H - M.b}" y2="${H - M.b}" stroke="${C.axis}"/>`;
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Pass rate by bullets in the burst">${s}</svg><p class="note">Pass rate by bullets in the burst (passed / tries).</p>`;
}
// progress: one metric across runs (the selected run is the big dot)
function trendChart(m, runs, sel) {
  const pts = runs.map((r, i) => ({ i, v: m.get(r.results), r })).filter((p) => p.v != null);
  if (!pts.length) return '<p class="note">Not played yet.</p>';
  const vals = pts.map((p) => p.v), w = W, h = 160;
  let lo = m.unit === '%' ? 0 : 0, hi = m.unit === '%' ? 100 : niceMax(Math.max(...vals) * 1.1);
  const n = runs.length, T = runs.map((r) => Date.parse(r.date)), x0 = n > 1 ? lin(T[0], T[n - 1], M.l + 6, w - M.r - 6) : () => (M.l + w - M.r) / 2;
  const x = (i) => x0(T[i]), y = lin(lo, hi, h - M.b, M.t); // x: the run's date, so a week off shows as a gap
  let s = yAxis(y, [lo, (lo + hi) / 2, hi], (t) => `${+t.toFixed(1)}${m.unit === '%' ? '%' : ''}`, w);
  const lab = [0, n - 1].filter((v, i, a) => a.indexOf(v) === i && v >= 0);
  for (const i of lab) s += `<text x="${x(i)}" y="${h - M.b + 16}" text-anchor="middle">${fmtDate(runs[i].date)}</text>`;
  s += `<line x1="${M.l}" x2="${w - M.r}" y1="${h - M.b}" y2="${h - M.b}" stroke="${C.axis}"/>`;
  if (pts.length > 1) s += `<path d="${pts.map((p, k) => (k ? 'L' : 'M') + x(p.i).toFixed(1) + ' ' + y(p.v).toFixed(1)).join('')}" fill="none" stroke="${C.s1}" stroke-width="2" stroke-linejoin="round"/>`;
  for (const p of pts) {
    const big = p.i === sel;
    s += `<circle cx="${x(p.i)}" cy="${y(p.v)}" r="${big ? 6 : 4}" fill="${big ? C.text : C.s1}" stroke="${C.surface}" stroke-width="2"/>`;
    s += hit(x(p.i), y(p.v), `${fmtDate(p.r.date, true)} · <b>${fmtV(m, p.v)}</b>${p.r.partial ? ' (stopped early)' : ''} · sens ${(+p.r.sens).toFixed(2)}`);
  }
  return `<svg viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(m.name)} over time">${s}</svg>`;
}

// ---------------------------------------------------------------- page
const pts0 = (r) => (r.best != null ? `<b>${r.points}</b> good bullets in all · your shots: ${r.my.good} good, ${r.my.moving} while moving${r.my.still ? `, ${r.my.still} without a strafe` : ''}, ${r.my.out} outside the circle<br>` : 'older version of the exercise (time looking inside the circle)<br>');
function stepCard(id, r, prev) {
  if (!r) return '';
  W = id === 'A' || id === 'D' ? 1100 : 560; // the wide cards get a wider chart, not bigger text
  let big = '', detail = '', chart = '';
  const ms = METRICS.filter((m) => m.step === id);
  const head = ms[0], v = head.get({ [id]: r }), pv = prev ? head.get(prev) : null;
  big = `<div class="big">${fmtV(head, v)}</div><div class="k">${head.name.toLowerCase()} ${deltaHtml(head, v, pv, 'vs your previous run')}</div>`;
  if (r.ring) {
    const q = r.ring;
    detail = `${q.hits} hits in ${q.shots} tries · ${q.time != null ? q.time.toFixed(1) : '—'} s per gap · first try good on <b>${q.clean}</b> of ${q.hits} · best streak <b>${q.best}</b>`;
    chart = gapChart(r) + '<h3 style="margin-top:12px">Bad shots</h3>' + gapWhy(r);
  } else if (id === 'A' || id === 'D') {
    const t = r.tempo;
    detail = `${id === 'A' ? 'older version of the exercise (tapping to a tempo)<br>' : ''}${id === 'D' ? `headshots <b>${r.wins}</b> · body shots (½) <b>${r.half || 0}</b> ${r.free ? '' : ` · out of ${r.reps} bots`}<br>` : ''}good taps ${t.good} of ${t.clicks} clicks · best streak <b>${t.best}</b> · peak ${t.peakBpm} BPM · timing ±${t.timing != null ? Math.round(t.timing * 1000) : '—'} ms`;
    chart = (r.taps ? tapChart(r) + '<h3 style="margin-top:12px">What went wrong</h3>' + reasonBars(r) : '<p class="note">No per-tap detail for this run (recorded from the next run on).</p>') + (id === 'D' ? '<h3 style="margin-top:12px">Bots</h3>' + repChart(r, id) : '');
  } else if (id === 'B') {
    detail = `${pts0(r)}${r.deaths} deaths · average life ${r.avgLife?.toFixed(1) ?? '—'} s${r.look != null ? ` · looking inside the circle <b>${r.look}%</b> of the time (only that time counts)` : ''} · its hit rate ${r.shots ? Math.round((100 * r.hits) / r.shots) : '—'}%`;
    chart = livesChart(r);
  } else if (id === 'F') {
    detail = `${r.weapon === 'rifle2' ? 'M4A4' : 'AK-47'} · ${r.tries} bursts, ${r.fails} failed · longest <b>${r.reached} bullets</b>${r.passed == null ? ' · older version of the exercise' : ''}`;
    chart = ladderChart(r);
  } else {
    detail = `${r.wins} of ${r.reps} ${id === 'E' ? 'won' : 'killed'} · first half ${r.firstHalf[0]}/${r.firstHalf[1]}, second half${r.peak != null ? '' : ' (harder)'} ${r.secondHalf[0]}/${r.secondHalf[1]}${r.time != null ? ` · ${Math.round(r.time * 1000)} ms to the headshot` : ''}${r.mistakes ? ` · shots during its mistakes ${r.caught}/${r.mistakes}` : ''}${id === 'E' ? ` · it killed you ${r.deaths}×` : ''}`;
    chart = repChart(r, id);
  }
  W = 560;
  return `<section class="card${id === 'A' || id === 'D' ? ' wide' : ''}"><div class="head"><h3>${id} · ${NAMES[id]} <span class="pill">${r.mins} min</span>${r.score != null ? ` <span class="pill">${r.score.toLocaleString()} points</span>` : ''}</h3></div>
    <div class="head" style="margin-top:6px"><div>${big}</div></div><p class="note">${detail}</p>${chart}</section>`;
}

function progress(runs, sel) {
  if (runs.length < 2) return `<h2>Progress over time</h2><p class="sub">Your progress shows up here from your second run: each chart follows one number across runs.</p>`;
  const first = runs[0].results, prev = sel > 0 ? runs[sel - 1].results : null, cur = runs[sel].results;
  const cards = METRICS.map((m) => {
    const v = m.get(cur);
    return `<section class="card"><div class="head"><h3>${m.step} · ${m.name}</h3><span class="k">${m.lower ? 'lower is better' : ''}</span></div>
      <div class="head" style="margin:4px 0 2px"><div class="big" style="font-size:20px">${fmtV(m, v)}</div><div style="text-align:right">${deltaHtml(m, v, prev ? m.get(prev) : null, 'vs previous')}<br>${sel > 0 ? deltaHtml(m, v, m.get(first), 'vs your first run') : ''}</div></div>
      ${trendChart(m, runs, sel)}</section>`;
  }).join('');
  const rows = runs.map((r, i) => `<tr${i === sel ? ' style="background:var(--surface-2)"' : ''}><td>${fmtDate(r.date, true)}${r.partial ? ' <span class="pill">stopped early</span>' : ''}</td><td class="n">${(+r.sens).toFixed(2)}</td>${METRICS.map((m) => `<td class="n">${fmtV(m, m.get(r.results))}</td>`).join('')}</tr>`).reverse().join('');
  return `<h2>Progress over time</h2><p class="sub">${runs.length} runs, from ${fmtDate(runs[0].date, true)} to ${fmtDate(runs.at(-1).date, true)}. The big dot is the run picked above.</p>
    <div class="grid">${cards}</div>
    <h2>All runs</h2><div class="card" style="overflow-x:auto"><table><tr><th>Run</th><th>Sens</th>${METRICS.map((m) => `<th>${m.step} ${m.name}</th>`).join('')}</tr>${rows}</table></div>`;
}

function render(state) {
  const { runs } = state, app = $('app');
  if (!runs.length) { app.innerHTML = '<div class="empty">No Full drill runs yet. Play one (Exercises → Full drill) and come back.</div>'; return; }
  const sel = state.sel ?? runs.length - 1, run = runs[sel], prev = sel > 0 ? runs[sel - 1].results : null;
  const opts = runs.map((r, i) => `<option value="${i}"${i === sel ? ' selected' : ''}>${fmtDate(r.date, true)}${r.partial ? ' (stopped early)' : ''}</option>`).reverse().join('');
  app.innerHTML = `<div class="bar"><label class="k">Run</label><select id="pick">${opts}</select>
      <span class="k">sensitivity ${(+run.sens).toFixed(2)} · ${run.len}${run.score != null ? ` · <b>${run.score.toLocaleString()} points</b>` : ''}${run.partial ? ' · stopped early' : ''}</span></div>
    <h2>This run</h2><p class="sub">Hover the charts for details.</p>
    <div class="grid">${['A', 'B', 'C', 'D', 'E', 'F'].map((id) => stepCard(id, run.results[id], prev)).join('')}</div>
    ${progress(runs, sel)}`;
  $('pick').onchange = (e) => { state.sel = +e.target.value; render(state); };
}

function bindTips() {
  const t = $('tip');
  document.addEventListener('mousemove', (e) => {
    const el = e.target.closest?.('[data-tip]');
    if (!el) { t.style.display = 'none'; return; }
    t.innerHTML = el.getAttribute('data-tip'); t.style.display = 'block';
    const r = t.getBoundingClientRect(), x = Math.min(e.clientX + 14, innerWidth - r.width - 8), y = e.clientY + 16 + r.height > innerHeight ? e.clientY - r.height - 10 : e.clientY + 16;
    t.style.left = `${x}px`; t.style.top = `${y}px`;
  });
}

(async () => {
  Object.assign(C, { grid: css('--grid'), axis: css('--axis'), text: css('--text-primary'), surface: css('--surface-1'), s1: css('--series-1'), s1dim: '#2a5f99', good: css('--good'), bad: css('--bad'), warn: css('--warn'), neutral: css('--neutral') });
  bindTips();
  const state = await loadRuns();
  $('where').textContent = `${state.runs.length} run${state.runs.length === 1 ? '' : 's'} saved · ${state.diskOk ? `kept on disk in research/demos/full (${state.nDisk}) and in this browser (${state.nLocal})` : `in this browser only (${state.nLocal}): start the game with python serve.py to also read the copies on disk`}`;
  render(state);
})();
