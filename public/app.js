// Morning check: front end. Plain JS, no build step.
// All names from the data go into the DOM through textContent (see el()).

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, ...children) {
  const node = tag.startsWith('svg:') ? document.createElementNS(SVG, tag.slice(4)) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') node.setAttribute('class', v);
    else if (k === 'style') Object.assign(node.style, v);
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  return node;
}

// ---------- formatting ----------
const compactFmt = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 });
const fmt = {
  pct: (x) => (x == null ? '–' : `${(x * 100).toFixed(2)}%`),
  ms: (x) => (x == null ? '–' : `${Math.round(x)} ms`),
  count: (x) => (x == null ? '–' : compactFmt.format(x)),
  usd: (x) => (x == null ? '–' : x >= 10000 ? `$${compactFmt.format(x)}` : `$${Math.round(x).toLocaleString('en-US')}`),
};
const day = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const span = ({ from, to }) => {
  if (from === to) return day(from);
  return from.slice(0, 7) === to.slice(0, 7) ? `${day(from)}–${Number(to.slice(8))}` : `${day(from)} – ${day(to)}`;
};
const addDays = (iso, n) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

const METRICS = {
  errorRate: { label: 'Error rate', title: 'Daily error rate', fmt: fmt.pct, direction: 'upIsBad', kpi: 'errorRate', why: 'Share of requests that failed' },
  p95: { label: 'p95 latency', title: 'Daily p95 latency', fmt: fmt.ms, direction: 'upIsBad', kpi: 'p95', why: 'How long the slowest 5% of requests waited (request-weighted)' },
  requests: { label: 'Requests', title: 'Daily requests', fmt: fmt.count, direction: 'neutral', kpi: 'requestsPerDay' },
  cost: { label: 'Spend', title: 'Daily spend', fmt: fmt.usd, direction: 'upIsBad', kpi: 'costPerDay' },
};

const SEVERITY = {
  critical: { icon: '■', label: 'Critical' },
  serious: { icon: '▲', label: 'Serious' },
  warning: { icon: '◆', label: 'Warning' },
  ok: { icon: '●', label: 'OK' },
};
const badge = (sev) => el('span', { class: `badge sev-${sev}` }, el('i', { 'aria-hidden': 'true' }, SEVERITY[sev].icon), SEVERITY[sev].label);

function delta(metricKey, cur, prev) {
  if (cur == null || prev == null || prev === 0) return { text: 'no earlier data', cls: 'flat' };
  const m = METRICS[metricKey];
  let text, change;
  if (metricKey === 'errorRate') {
    const pts = (cur - prev) * 100;
    change = Math.abs(pts) < 0.05 ? 0 : pts;
    text = `${Math.abs(pts).toFixed(2)} pts`;
  } else {
    const r = (cur - prev) / prev;
    change = Math.abs(r) < 0.02 ? 0 : r;
    text = `${Math.abs(r * 100).toFixed(0)}%`;
  }
  if (change === 0) return { text: 'flat', cls: 'flat' };
  const up = change > 0;
  const cls = m.direction === 'neutral' ? 'flat' : up ? 'bad' : 'good';
  return { text: `${up ? '▲' : '▼'} ${text}`, cls };
}

// ---------- state (mirrored in the URL so a view can be shared) ----------
let meta;
let summary;
const params = new URLSearchParams(location.search);
const state = {
  from: params.get('from') || '',
  to: params.get('to') || '',
  services: new Set((params.get('services') || '').split(',').filter(Boolean)),
  q: params.get('q') || '',
  metric: METRICS[params.get('metric')] ? params.get('metric') : 'errorRate',
};

function query() {
  const p = new URLSearchParams();
  if (state.from) p.set('from', state.from);
  if (state.to) p.set('to', state.to);
  if (state.services.size) p.set('services', [...state.services].join(','));
  if (state.q) p.set('q', state.q);
  return p;
}

async function getJSON(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

const colorFor = (service) => `var(--s${(meta.services.indexOf(service) % 8) + 1})`;

// ---------- boot ----------
async function init() {
  try {
    meta = await getJSON('/api/meta');
  } catch (err) {
    showError(err.message);
    $('asof').textContent = 'Could not load the data.';
    return;
  }
  $('asof').textContent = `${meta.services.length} services · ${day(meta.minDate)} to ${day(meta.maxDate)}, ${meta.maxDate.slice(0, 4)}`;
  state.services = new Set([...state.services].filter((s) => meta.services.includes(s)));
  for (const id of ['from', 'to']) { $(id).min = meta.minDate; $(id).max = meta.maxDate; }
  renderDataNotes();
  buildChips();
  wireControls();
  await refresh();
}

function wireControls() {
  document.querySelectorAll('.presets button').forEach((b) => b.addEventListener('click', () => {
    const n = Number(b.dataset.days);
    state.to = meta.maxDate;
    state.from = addDays(meta.maxDate, -(n - 1)) < meta.minDate ? meta.minDate : addDays(meta.maxDate, -(n - 1));
    refresh();
  }));
  $('from').addEventListener('change', (e) => { state.from = e.target.value; if (state.to && state.from > state.to) state.to = state.from; refresh(); });
  $('to').addEventListener('change', (e) => { state.to = e.target.value; if (state.from && state.to < state.from) state.from = state.to; refresh(); });
  let t;
  $('q').value = state.q;
  $('q').addEventListener('input', (e) => { clearTimeout(t); t = setTimeout(() => { state.q = e.target.value.trim(); refresh(); }, 200); });
  document.querySelectorAll('#metric-toggle button').forEach((b) => b.addEventListener('click', () => { state.metric = b.dataset.metric; render(); syncUrl(); }));
  let r;
  window.addEventListener('resize', () => { clearTimeout(r); r = setTimeout(() => summary && renderChart(), 120); });
}

function buildChips() {
  const chips = $('chips');
  chips.replaceChildren(
    el('button', { type: 'button', 'data-service': '', onclick: () => { state.services.clear(); refresh(); } }, 'All services'),
    ...meta.services.map((s) => el('button', {
      type: 'button', 'data-service': s,
      onclick: () => { state.services.has(s) ? state.services.delete(s) : state.services.add(s); refresh(); },
    }, el('span', { class: 'swatch', style: { background: colorFor(s) }, 'aria-hidden': 'true' }), s)),
  );
}

function syncControls() {
  const from = summary?.range.from ?? state.from;
  const to = summary?.range.to ?? state.to;
  $('from').value = from; $('to').value = to;
  document.querySelectorAll('.presets button').forEach((b) => {
    const n = Number(b.dataset.days);
    const expected = addDays(meta.maxDate, -(n - 1)) < meta.minDate ? meta.minDate : addDays(meta.maxDate, -(n - 1));
    b.setAttribute('aria-pressed', String(to === meta.maxDate && from === expected));
  });
  document.querySelectorAll('#chips button').forEach((b) => {
    const s = b.dataset.service;
    b.setAttribute('aria-pressed', String(s ? state.services.has(s) : state.services.size === 0));
  });
  document.querySelectorAll('#metric-toggle button').forEach((b) => b.setAttribute('aria-checked', String(b.dataset.metric === state.metric)));
}

function syncUrl() {
  const p = query();
  if (state.metric !== 'errorRate') p.set('metric', state.metric);
  history.replaceState(null, '', p.toString() ? `?${p}` : location.pathname);
}

let inflight = 0;
async function refresh() {
  const ticket = ++inflight;
  $('main').classList.add('loading');
  syncControls();
  try {
    const data = await getJSON(`/api/summary?${query()}`);
    if (ticket !== inflight) return; // a newer request superseded this one
    summary = data;
    showError('');
    render();
    syncUrl();
  } catch (err) {
    if (ticket === inflight) showError(err.message);
  } finally {
    if (ticket === inflight) $('main').classList.remove('loading');
  }
}

function showError(msg) { $('error').hidden = !msg; $('error').textContent = msg; }

function render() {
  syncControls();
  renderAttention();
  renderTiles();
  renderChart();
  renderServices();
}

// ---------- needs a look ----------
function renderAttention() {
  const { attention, services, periods } = summary;
  const n = attention.length;
  $('attention-count').textContent = n;
  $('attention-label').textContent = n === 1 ? 'service needs a look' : 'services need a look';
  const scope = services.length === meta.services.length ? `all ${services.length} services` : `${services.length} of ${meta.services.length} services`;
  $('period-label').textContent = periods.comparable
    ? `Comparing ${span(periods.current)} with ${span(periods.previous)} · ${scope}`
    : `${span(periods.current)} · ${scope} · no earlier data to compare with, so only absolute thresholds apply`;

  if (!services.length) {
    $('cards').replaceChildren(el('li', { class: 'sub' }, 'No services match these filters.'));
    return;
  }
  if (!n) {
    $('cards').replaceChildren(el('li', { class: 'sub' }, 'Nothing crossed a threshold. Errors, latency, traffic and spend all look steady.'));
    return;
  }
  $('cards').replaceChildren(...attention.map((a) => el('li', { class: `card sev-${a.status}` },
    el('h3', {}, badge(a.status), el('button', { type: 'button', title: 'Show only this service', onclick: () => focusService(a.service) }, a.service)),
    el('ul', {}, a.flags.map((f) => el('li', {},
      el('div', { class: 'title' }, f.title, a.flags.length > 1 && f.severity !== a.status ? ' ' : '', a.flags.length > 1 && f.severity !== a.status ? badge(f.severity) : ''),
      el('div', { class: 'detail' }, f.detail)))),
  )));
}

function focusService(s) {
  const only = state.services.size === 1 && state.services.has(s);
  state.services = only ? new Set() : new Set([s]);
  state.q = ''; $('q').value = '';
  refresh();
  window.scrollTo({ top: 0, behavior: 'smooth' });
}

// ---------- tiles ----------
function renderTiles() {
  const { kpis, periods, daily } = summary;
  const vs = periods.comparable ? `vs ${span(periods.previous)}` : '';
  const tile = (key, valueText, d, ...why) => el('div', { class: 'tile' },
    el('div', { class: 'label' }, `${METRICS[key].label} · ${span(periods.current)}`),
    el('div', { class: 'value' }, valueText),
    el('div', {}, el('span', { class: `delta ${d.cls}` }, d.text), ' ', el('span', { class: 'sub' }, vs)),
    sparkline(daily.map((p) => p[key]), 220, 28, daily.map((p) => p.date >= periods.current.from)),
    ...why.map((line) => el('div', { class: 'why' }, line)));
  const c = kpis.current, p = kpis.previous;
  $('tiles').replaceChildren(
    tile('errorRate', fmt.pct(c.errorRate), delta('errorRate', c.errorRate, p.errorRate), METRICS.errorRate.why),
    tile('p95', fmt.ms(c.p95), delta('p95', c.p95, p.p95), METRICS.p95.why),
    spendTile(tile),
  );
}

// Spend is compared as like-for-like totals (see spendTotals in lib/analyze.js),
// and the card spells out the sum so it can be checked by hand.
function spendTile(tile) {
  const { current: cur, previous: prev, change } = summary.kpis.spend;
  if (!cur) return tile('cost', '–', { text: 'no cost data', cls: 'flat' });
  const d = change == null
    ? { text: 'no earlier data', cls: 'flat' }
    : { text: `${change >= 0 ? '▲' : '▼'} ${Math.abs(change * 100).toFixed(1)}%`, cls: Math.abs(change) < 0.02 ? 'flat' : change > 0 ? 'bad' : 'good' };

  const n = summary.services.length - cur.unknown.length;
  const lines = [`Totals for ${n} service${n === 1 ? '' : 's'} over ${cur.days} days each side.`];
  const explain = (period, t) => {
    if (!t?.filled.length) return;
    const fills = t.filled.map((f) => `${fmt.usd(f.amount)} for ${f.service} (${f.days} missing day${f.days === 1 ? '' : 's'} at its own ${fmt.usd(f.perDay)}/day)`).join(' + ');
    lines.push(`${span(period)}: ${fmt.usd(t.reported)} reported + ${fills} = ${fmt.usd(t.estimate)}.`);
  };
  explain(summary.periods.current, cur);
  if (change != null) explain(summary.periods.previous, prev);
  if (change != null && !cur.filled.length && !prev.filled.length) lines.push(`${fmt.usd(cur.reported)} vs ${fmt.usd(prev.reported)}, no gaps.`);
  if (cur.unknown.length) lines.push(`No cost data for ${cur.unknown.join(', ')}.`);
  lines.push(`About ${fmt.usd((cur.estimate / cur.days) * 30)} a month at this rate.`);
  return tile('cost', `${fmt.usd(cur.estimate)}${cur.filled.length ? ' est.' : ''}`, d, ...lines);
}

function sparkline(values, w, h, highlight = []) {
  const svg = el('svg:svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' });
  const nums = values.filter((v) => v != null);
  if (nums.length < 2) return svg;
  const max = Math.max(...nums), min = Math.min(...nums);
  const x = (i) => 2 + (i * (w - 4)) / (values.length - 1);
  const y = (v) => (max === min ? h / 2 : h - 3 - ((v - min) / (max - min)) * (h - 6));
  const path = (pred) => {
    let d = '', pen = false;
    values.forEach((v, i) => {
      if (v == null || !pred(i)) { pen = false; return; }
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true;
    });
    return d;
  };
  svg.append(el('svg:path', { d: path(() => true), fill: 'none', stroke: 'var(--muted-line)', 'stroke-width': 1.5 }));
  const firstHi = highlight.indexOf(true);
  if (firstHi >= 0) svg.append(el('svg:path', { d: path((i) => i >= Math.max(0, firstHi - 1)), fill: 'none', stroke: 'var(--accent)', 'stroke-width': 2, 'stroke-linecap': 'round' }));
  return svg;
}

// ---------- chart ----------
function chartSeries() {
  const { services, daily } = summary;
  if (services.length && services.length <= 4) {
    return services.map((s) => ({ name: s.service, color: colorFor(s.service), values: s.daily.map((p) => p[state.metric]) }));
  }
  return [{ name: `All ${services.length} services`, color: 'var(--s1)', daily, values: daily.map((p) => p[state.metric]), aggregate: true }];
}

function niceMax(v) {
  if (!v) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 1.2, 1.6, 2, 4, 6, 8, 10].map((m) => m * p).find((m) => m >= v * 1.05) ?? 10 * p;
}

function renderChart() {
  const m = METRICS[state.metric];
  const series = summary.services.length ? chartSeries() : [];
  const dates = summary.daily.map((d) => d.date);
  $('chart-title').textContent = series.length === 1 && !series[0].aggregate ? `${m.title} · ${series[0].name}` : m.title;
  $('legend').replaceChildren(...(series.length >= 2 ? series.map((s) => el('span', {}, el('i', { style: { background: s.color } }), s.name)) : []));
  $('chart-note').textContent = series[0]?.aggregate && summary.services.length > 4
    ? 'All selected services combined. Pick four or fewer to see them as separate lines. Gaps are days with no data.'
    : 'Gaps are days with no data, not zeros.';

  const box = $('chart');
  if (!series.length) { box.replaceChildren(el('p', { class: 'sub' }, 'No services match these filters.')); $('chart-table').replaceChildren(); return; }

  const W = Math.max(box.clientWidth, 320), H = 260;
  const labels = series.length >= 2;
  const M = { t: 16, r: labels ? 118 : 16, b: 28, l: 64 };
  const iw = W - M.l - M.r, ih = H - M.t - M.b;
  const all = series.flatMap((s) => s.values).filter((v) => v != null);
  const yMax = niceMax(Math.max(0, ...all));
  const n = dates.length;
  const x = (i) => M.l + (n === 1 ? iw / 2 : (i * iw) / (n - 1));
  const y = (v) => M.t + ih * (1 - v / yMax);
  const svg = el('svg:svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': `${m.title}, ${span(summary.range)}` });

  // compared-period band
  const ci = dates.indexOf(summary.periods.current.from);
  if (ci > 0) {
    const x0 = (x(ci - 1) + x(ci)) / 2;
    svg.append(el('svg:rect', { class: 'band', x: x0, y: M.t, width: W - M.r - x0, height: ih }),
      el('svg:text', { x: x0 + 6, y: M.t + 11 }, `${span(summary.periods.current)}`));
  }
  for (let k = 0; k <= 4; k++) {
    const v = (yMax * k) / 4, yy = y(v);
    svg.append(el('svg:line', { class: k === 0 ? 'base' : 'grid', x1: M.l, x2: W - M.r, y1: yy, y2: yy }),
      el('svg:text', { x: M.l - 8, y: yy + 4, 'text-anchor': 'end' }, state.metric === 'errorRate' ? `${(v * 100).toFixed(v * 100 < 1 && v ? 2 : 1)}%` : m.fmt(v)));
  }
  const every = Math.ceil(n / Math.max(2, Math.floor(iw / 70)));
  dates.forEach((d, i) => { if ((n - 1 - i) % every === 0) svg.append(el('svg:text', { x: x(i), y: H - 8, 'text-anchor': 'middle' }, day(d))); });

  for (const s of series) {
    let d = '', pen = false;
    s.values.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      const isolated = !pen && (s.values[i + 1] == null);
      if (isolated) svg.append(el('svg:circle', { cx: x(i), cy: y(v), r: 3, style: { fill: s.color } }));
      d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true;
    });
    svg.append(el('svg:path', { class: 'series', d, style: { stroke: s.color } }));
  }

  // direct labels at line ends, nudged apart so they don't collide
  if (labels) {
    const ends = series.map((s) => {
      const i = s.values.findLastIndex((v) => v != null);
      return i < 0 ? null : { name: s.name, y: y(s.values[i]), x: x(i) };
    }).filter(Boolean).sort((a, b) => a.y - b.y);
    for (let i = 1; i < ends.length; i++) ends[i].y = Math.max(ends[i].y, ends[i - 1].y + 14);
    const overflow = (ends.at(-1)?.y ?? 0) - (M.t + ih);
    if (overflow > 0) ends.forEach((e) => (e.y -= overflow));
    ends.forEach((e) => svg.append(el('svg:text', { class: 'label-end', x: W - M.r + 8, y: e.y + 4 }, e.name)));
  }

  // hover / keyboard layer
  const cross = el('svg:line', { class: 'cross', y1: M.t, y2: M.t + ih, visibility: 'hidden' });
  const dots = el('svg:g', {});
  const hit = el('svg:rect', { class: 'hit', x: M.l, y: M.t, width: iw, height: ih, fill: 'transparent', tabindex: 0, 'aria-label': 'Chart: use left and right arrows to read daily values' });
  svg.append(cross, dots, hit);
  let idx = -1;
  const show = (i, clientX, clientY) => {
    idx = Math.max(0, Math.min(n - 1, i));
    cross.setAttribute('x1', x(idx)); cross.setAttribute('x2', x(idx)); cross.setAttribute('visibility', 'visible');
    dots.replaceChildren(...series.filter((s) => s.values[idx] != null).map((s) =>
      el('svg:circle', { cx: x(idx), cy: y(s.values[idx]), r: 4, style: { fill: s.color, stroke: 'var(--surface)', strokeWidth: 2 } })));
    const tip = $('tooltip');
    const agg = series[0].aggregate ? summary.daily[idx] : null;
    tip.replaceChildren(
      el('div', { class: 'when' }, day(dates[idx])),
      ...series.map((s) => el('div', { class: 'row' }, el('i', { style: { background: s.color } }), el('strong', {}, s.values[idx] == null ? 'no data' : m.fmt(s.values[idx])), el('span', {}, s.name))),
      agg && agg.reported < summary.services.length ? el('div', { class: 'foot' }, `Only ${agg.reported} of ${summary.services.length} services reported this day`) : '',
    );
    tip.hidden = false;
    const r = svg.getBoundingClientRect();
    const px = clientX ?? r.left + (x(idx) / W) * r.width;
    const py = clientY ?? r.top + M.t;
    const tw = tip.offsetWidth;
    tip.style.left = `${px + 16 + tw > innerWidth ? px - tw - 16 : px + 16}px`;
    tip.style.top = `${Math.min(py, innerHeight - tip.offsetHeight - 8)}px`;
  };
  const hide = () => { cross.setAttribute('visibility', 'hidden'); dots.replaceChildren(); $('tooltip').hidden = true; };
  hit.addEventListener('pointermove', (e) => {
    const r = svg.getBoundingClientRect();
    const sx = ((e.clientX - r.left) / r.width) * W;
    show(Math.round(((sx - M.l) / iw) * (n - 1)), e.clientX, e.clientY);
  });
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('blur', hide);
  hit.addEventListener('focus', () => show(n - 1));
  hit.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') { show(idx - 1); e.preventDefault(); }
    if (e.key === 'ArrowRight') { show(idx + 1); e.preventDefault(); }
    if (e.key === 'Escape') hide();
  });
  box.replaceChildren(svg);

  // table view of the same numbers
  $('chart-table').replaceChildren(el('table', {},
    el('thead', {}, el('tr', {}, el('th', {}, 'Day'), ...series.map((s) => el('th', {}, s.name)))),
    el('tbody', {}, dates.map((d, i) => el('tr', {}, el('td', {}, day(d)), ...series.map((s) => el('td', { class: s.values[i] == null ? 'gap' : '' }, s.values[i] == null ? 'no data' : m.fmt(s.values[i]))))))));
}

// ---------- services table ----------
function renderServices() {
  const m = METRICS[state.metric];
  const cell = (key, cur, prev, text) => {
    const d = delta(key, cur, prev);
    return el('td', {}, text, el('span', { class: `delta ${d.cls}` }, d.text === 'no earlier data' ? '' : d.text));
  };
  const rows = summary.services.map((s) => el('tr', {},
    el('td', {}, el('button', { type: 'button', class: 'svc', onclick: () => focusService(s.service) }, s.service)),
    el('td', { class: 'left' }, badge(s.status)),
    cell('requests', s.current.requestsPerDay, s.previous.requestsPerDay, fmt.count(s.current.requestsPerDay)),
    cell('errorRate', s.current.errorRate, s.previous.errorRate, fmt.pct(s.current.errorRate)),
    cell('p95', s.current.p95, s.previous.p95, fmt.ms(s.current.p95)),
    cell('cost', s.current.costPerDay, s.previous.costPerDay, fmt.usd(s.current.cost)),
    el('td', {}, sparkline(s.daily.map((p) => p[state.metric]), 110, 24, s.daily.map((p) => p.date >= summary.periods.current.from))),
    el('td', { class: s.missingDays ? '' : 'gap' }, s.missingDays ? String(s.missingDays) : '0'),
  ));
  $('services').replaceChildren(
    el('thead', {}, el('tr', {},
      el('th', {}, 'Service'), el('th', { class: 'left' }, 'Status'), el('th', {}, 'Requests / day'), el('th', {}, 'Error rate'),
      el('th', {}, 'p95 latency'), el('th', {}, 'Spend (7 days)'), el('th', {}, `Trend: ${m.label.toLowerCase()}`), el('th', {}, 'Days missing'))),
    el('tbody', {}, rows.length ? rows : el('tr', {}, el('td', { colspan: 8, class: 'gap' }, 'No services match these filters.'))),
  );
}

// ---------- data notes ----------
function renderDataNotes() {
  const dq = meta.dataQuality;
  const lost = dq.filter((d) => d.severity === 'warn').reduce((a, d) => a + d.count, 0);
  $('notes-link').hidden = !dq.length;
  $('notes-link').textContent = `${dq.length} kinds of data problem handled →`;
  $('dq-summary').textContent = `${meta.cleanRows} clean rows from ${meta.sourceRows} in the file. ${lost} values or rows couldn’t be trusted and are shown as gaps; everything else was repaired.`;
  $('dq').replaceChildren(...dq.map((d) => el('li', {},
    el('span', { class: 'n' }, d.count),
    el('div', {},
      el('div', {}, el('strong', {}, d.title), el('span', { class: 'tag' }, d.severity === 'warn' ? 'data lost' : 'fixed')),
      el('div', {}, d.action),
      d.examples.length ? el('div', { class: 'ex' }, d.examples.join(' · ')) : ''),
  )));
}

init();
