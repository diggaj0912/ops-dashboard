// Turns the raw usage export (a JSON array of daily records) into clean rows,
// plus a report of every problem found and what was done about it.
// Rule throughout: never invent a number. A value we can't trust becomes null
// (shown as a gap), not zero, and every change is counted in the report.

const METRICS = ['requests', 'errors', 'p95_latency_ms', 'cost_usd'];

// Field names seen in different exports, mapped to one canonical name.
const FIELD_ALIASES = {
  date: ['date', 'day', 'usage_date'],
  service: ['service', 'service_name', 'svc'],
  region: ['region'],
  requests: ['requests', 'request_count', 'calls'],
  errors: ['errors', 'error_count', 'failures'],
  p95_latency_ms: ['p95_latency_ms', 'p95_ms', 'latency_p95_ms', 'p95'],
  cost_usd: ['cost_usd', 'cost', 'spend'],
};

const MISSING_TOKENS = new Set(['', 'na', 'n/a', 'null', 'none', 'nan', '-']);

// type -> [severity, title, what we did]. 'warn' = some data couldn't be used.
const ISSUE_TEXT = {
  not_a_record: ['warn', 'Entries that aren’t records', 'Dropped.'],
  date_unparseable: ['warn', 'Rows with a missing or unreadable date', 'Dropped: a row without a day can’t be placed on the timeline.'],
  service_missing: ['warn', 'Rows with no service name', 'Dropped.'],
  service_renamed: ['info', 'Service names spelled differently', 'Matched to the standard name: trimmed, lower-cased, spaces and underscores turned into hyphens.'],
  date_reformatted: ['info', 'Dates not in YYYY-MM-DD', 'Converted. Slash dates are read as MM/DD/YYYY unless the first part is over 12.'],
  number_formatted: ['info', 'Numbers stored as text', 'Parsed as plain numbers.'],
  value_missing: ['warn', 'Null values', 'Kept as gaps (not zero), and left out of totals and rates.'],
  value_unreadable: ['warn', 'Values that aren’t numbers', 'Treated as gaps.'],
  value_negative: ['warn', 'Negative counts, latencies or costs', 'Treated as gaps: these can’t be negative. The rest of the row is kept.'],
  errors_exceed_requests: ['warn', 'More errors than requests on a day', 'Error count treated as a gap for that day; requests kept.'],
  duplicate_exact: ['info', 'Exact duplicate rows', 'Dropped the extra copy.'],
  duplicate_conflict: ['warn', 'Two different rows for the same service and day', 'Kept the row with the standard service name (then the more complete one, then the first). The other is set aside, not merged or moved.'],
  day_missing: ['warn', 'Service-days with no row at all', 'Shown as gaps. Rates use only the days that were reported.'],
  out_of_order: ['info', 'Rows out of date order', 'Sorted by date. No values changed.'],
};

export function normalizeService(raw) {
  return String(raw ?? '').trim().toLowerCase().replace(/[\s_]+/g, '-').replace(/-+/g, '-');
}

// Returns 'YYYY-MM-DD' or null.
export function parseDate(raw) {
  const s = String(raw ?? '').trim();
  let y, m, d;
  let match = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T ].*)?$/);
  if (match) [, y, m, d] = match.map(Number);
  else if ((match = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) {
    const [, a, b, year] = match.map(Number);
    y = year;
    [m, d] = a > 12 ? [b, a] : [a, b]; // US order unless that's impossible
  } else return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

// Accepts a JSON number or text. Returns { value, problem } where problem is an issue type or null.
export function parseNumber(raw) {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw)) return { value: null, problem: 'value_unreadable' };
    return raw < 0 ? { value: null, problem: 'value_negative' } : { value: raw, problem: null };
  }
  if (raw === null || raw === undefined) return { value: null, problem: 'value_missing' };
  const s = String(raw).trim();
  if (MISSING_TOKENS.has(s.toLowerCase())) return { value: null, problem: 'value_missing' };
  const stripped = s.replace(/[$,\s]/g, '');
  if (!/^-?\d+(\.\d+)?$/.test(stripped)) return { value: null, problem: 'value_unreadable' };
  const value = Number(stripped);
  if (value < 0) return { value: null, problem: 'value_negative' };
  return { value, problem: 'number_formatted' };
}

export function addDays(iso, n) {
  const dt = new Date(`${iso}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + n);
  return dt.toISOString().slice(0, 10);
}

export function dateRange(from, to) {
  const out = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

// Line number where each top-level record starts, so the report can point at the file.
export function recordLines(text) {
  const out = [];
  let line = 1, depth = 0, inString = false, escaped = false;
  for (const ch of text) {
    if (ch === '\n') line++;
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '[' || ch === '{') { depth++; if (depth === 2) out.push(line); }
    else if (ch === ']' || ch === '}') depth--;
  }
  return out;
}

function pick(record, canon) {
  for (const alias of FIELD_ALIASES[canon]) {
    const key = Object.keys(record).find((k) => k.trim().toLowerCase().replace(/[\s-]+/g, '_') === alias);
    if (key !== undefined) return record[key];
  }
  return undefined;
}

const filled = (r) => METRICS.filter((k) => r[k] !== null).length;
const sameNumbers = (a, b) => METRICS.every((k) => a[k] === b[k]);
const fmtNum = (n) => (n === null ? 'null' : n.toLocaleString('en-US'));
const median = (xs) => { const s = xs.filter((x) => x !== null).sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : null; };
const near = (a, b, tolerance) => a !== null && b !== null && b > 0 && Math.abs(a / b - 1) <= tolerance;

export function cleanUsage(text) {
  let records;
  try {
    records = JSON.parse(text.replace(/^﻿/, ''));
  } catch (err) {
    throw new Error(`Data file is not valid JSON: ${err.message}`);
  }
  if (!Array.isArray(records)) throw new Error('Data file must be a JSON array of records');
  const lines = recordLines(text);

  const issues = {};
  const note = (type, example) => {
    const it = (issues[type] ??= { count: 0, examples: [] });
    it.count++;
    if (it.examples.length < 5 && example) it.examples.push(example);
  };

  // 1. Read every record into a candidate row. Value problems are held on the
  //    candidate and only reported if that row is the one we keep.
  const candidates = [];
  let prevDate = null;
  records.forEach((rec, i) => {
    const line = lines[i] ?? null;
    const at = line ? `line ${line}` : `record ${i + 1}`;
    if (!rec || typeof rec !== 'object' || Array.isArray(rec)) return note('not_a_record', `${at}: ${JSON.stringify(rec)}`);

    const rawDate = pick(rec, 'date');
    const date = parseDate(rawDate);
    if (!date) return note('date_unparseable', `${at}: date ${JSON.stringify(rawDate ?? null)}`);
    if (String(rawDate).trim() !== date) note('date_reformatted', `${at}: "${rawDate}" → ${date}`);

    if (prevDate && date < prevDate) note('out_of_order', `${at}: ${date} comes after a ${prevDate} row`);
    prevDate = date;

    const rawService = pick(rec, 'service');
    const service = normalizeService(rawService);
    if (!service) return note('service_missing', `${at}: ${JSON.stringify(rec)}`);
    const canonicalName = rawService === service;
    if (!canonicalName) note('service_renamed', `${at}: "${rawService}" → ${service}`);

    const region = pick(rec, 'region');
    const row = { date, service, region: region == null ? null : String(region).trim() };
    const valueNotes = [];
    for (const k of METRICS) {
      const raw = pick(rec, k);
      const { value, problem } = parseNumber(raw);
      row[k] = value;
      if (problem) valueNotes.push([problem, `${at}: ${service} ${date} ${k} = ${JSON.stringify(raw ?? null)}`]);
    }
    if (row.errors !== null && row.requests !== null && row.errors > row.requests) {
      valueNotes.push(['errors_exceed_requests', `${at}: ${service} ${date}: ${row.errors} errors / ${row.requests} requests`]);
      row.errors = null;
    }
    candidates.push({ row, line, at, rawService, canonicalName, valueNotes });
  });

  // 2. One row per service and day.
  const byKey = new Map();
  for (const c of candidates) {
    const key = `${c.row.service}|${c.row.date}`;
    (byKey.get(key) ?? byKey.set(key, []).get(key)).push(c);
  }
  const kept = [];
  const setAside = [];
  for (const group of byKey.values()) {
    const best = group.reduce((a, b) => {
      if (a.canonicalName !== b.canonicalName) return a.canonicalName ? a : b;
      if (filled(a.row) !== filled(b.row)) return filled(a.row) > filled(b.row) ? a : b;
      return a; // first in the file
    });
    kept.push(best);
    for (const other of group) {
      if (other === best) continue;
      if (sameNumbers(other.row, best.row)) note('duplicate_exact', `${other.at} repeats line ${best.line}: ${best.row.service} ${best.row.date}`);
      else setAside.push({ other, best });
    }
  }
  for (const c of kept) for (const [type, example] of c.valueNotes) note(type, example);

  const rows = kept.map((c) => c.row).sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));
  if (!rows.length) throw new Error('No usable rows in data file');

  const services = [...new Set(rows.map((r) => r.service))].sort();
  const minDate = rows[0].date;
  const maxDate = rows[rows.length - 1].date;
  const present = new Set(rows.map((r) => `${r.service}|${r.date}`));
  const missing = [];
  for (const s of services) for (const d of dateRange(minDate, maxDate)) if (!present.has(`${s}|${d}`)) missing.push({ service: s, date: d });

  // 3. For each row set aside, say plainly if its numbers look like a service
  //    that has no row that day (a likely mislabel). We report it; we don't move it.
  const typical = Object.fromEntries(services.map((s) => {
    const own = rows.filter((r) => r.service === s);
    return [s, { requests: median(own.map((r) => r.requests)), p95: median(own.map((r) => r.p95_latency_ms)) }];
  }));
  for (const { other, best } of setAside) {
    const r = other.row;
    const lookalike = missing.find((m) => m.date === r.date && m.service !== r.service
      && near(r.requests, typical[m.service].requests, 0.35) && near(r.p95_latency_ms, typical[m.service].p95, 0.35));
    const hint = lookalike ? ` Its numbers look like ${lookalike.service}, which has no row that day: probably mislabeled.` : '';
    note('duplicate_conflict', `${r.service} ${r.date}: kept line ${best.line} (${fmtNum(best.row.requests)} requests), set aside ${other.at} ("${other.rawService}", ${fmtNum(r.requests)} requests).${hint}`);
  }
  for (const m of missing) note('day_missing', `${m.service} ${m.date}`);

  const report = Object.entries(issues).map(([type, it]) => {
    const [severity, title, action] = ISSUE_TEXT[type];
    return { type, severity, title, action, count: it.count, examples: it.examples };
  }).sort((a, b) => (a.severity === b.severity ? b.count - a.count : a.severity === 'warn' ? -1 : 1));

  return { rows, services, minDate, maxDate, report, sourceRows: records.length };
}
