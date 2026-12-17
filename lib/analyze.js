import { addDays, dateRange } from './clean.js';

// Thresholds for the "needs a look" flags. Kept in one place so they're easy to argue with.
export const RULES = {
  errorRateFloor: 0.01,       // ignore error-rate rises while the rate is under 1%
  errorRateRise: 1.5,         // 1.5x the previous period
  errorRateCritical: 0.03,    // 3% or more is critical
  latencyRise: 1.25,          // p95 up 25%...
  latencyMinMs: 25,           // ...and by at least 25 ms
  trafficDropLastDay: 0.5,    // last day under half the usual daily volume
  trafficDropPeriod: 0.6,     // period average under 60% of the previous one
  costRise: 1.3,              // spend per day up 30%
};

const SEVERITY_RANK = { critical: 3, serious: 2, warning: 1, ok: 0 };

// Totals over a set of rows. Rates use only rows where both parts are known,
// so a missing day never drags a rate toward zero.
export function aggregate(rows) {
  let requests = 0, errors = 0, reqForErr = 0, latWeighted = 0, reqForLat = 0, cost = 0;
  let days = 0, reqDays = 0, costDays = 0;
  for (const r of rows) {
    days++;
    if (r.requests !== null) { requests += r.requests; reqDays++; }
    if (r.requests !== null && r.errors !== null) { errors += r.errors; reqForErr += r.requests; }
    if (r.requests !== null && r.p95_latency_ms !== null) { latWeighted += r.p95_latency_ms * r.requests; reqForLat += r.requests; }
    if (r.cost_usd !== null) { cost += r.cost_usd; costDays++; }
  }
  return {
    rows: days,
    requests,
    requestsPerDay: reqDays ? requests / reqDays : null,
    errorRate: reqForErr ? errors / reqForErr : null,
    p95: reqForLat ? latWeighted / reqForLat : null, // request-weighted mean of daily p95
    cost,
    costDays,
    // Per reported row. For one service that is "per day"; across services it is
    // NOT a per-day figure. Use spendTotals() to compare spend across services.
    costPerDay: costDays ? cost / costDays : null,
  };
}

/**
 * Like-for-like spend for one period across services. Each service's missing
 * cost days are filled with that service's own average for the same period,
 * so a missing row neither shrinks the total nor borrows another service's cost.
 * Only days inside the data's date span count as missing.
 */
export function spendTotals(perService, periodKey, days) {
  let reported = 0, estimate = 0, covered = 0;
  const filled = [];
  const unknown = [];
  for (const s of perService) {
    const p = s[periodKey];
    if (!p.costDays) { unknown.push(s.service); continue; }
    covered++;
    reported += p.cost;
    const missing = Math.max(0, days - p.costDays);
    const fill = missing * (p.cost / p.costDays);
    estimate += p.cost + fill;
    if (missing) filled.push({ service: s.service, days: missing, perDay: p.cost / p.costDays, amount: fill });
  }
  return covered ? { reported, estimate, days, filled, unknown } : null;
}

const ratio = (a, b) => (a === null || b === null || b === 0 ? null : a / b);
const pct = (x) => `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}%`;
const fmtDay = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

// Days in a row (ending on the last day) that a daily value went up.
function risingStreak(values) {
  let n = 0;
  for (let i = values.length - 1; i > 0; i--) {
    if (values[i] === null || values[i - 1] === null || values[i] <= values[i - 1]) break;
    n++;
  }
  return n;
}

export function flagService(name, cur, prev, daily, lastDay) {
  const flags = [];
  const add = (kind, severity, title, detail) => flags.push({ kind, severity, title, detail });

  const lastRow = daily[daily.length - 1];
  if (!lastRow || lastRow.date !== lastDay || lastRow.requests === null) {
    add('data', 'warning', `No data for ${fmtDay(lastDay)}`, 'The most recent day is missing, so the numbers below may be stale.');
  }

  if (cur.errorRate !== null && cur.errorRate >= RULES.errorRateFloor) {
    const r = ratio(cur.errorRate, prev.errorRate);
    if (r === null || r >= RULES.errorRateRise) {
      const streak = risingStreak(daily.map((d) => d.errorRate));
      const title = prev.errorRate === null
        ? `Error rate at ${pct(cur.errorRate)}`
        : `Error rate up to ${pct(cur.errorRate)} from ${pct(prev.errorRate)}`;
      add('errors', cur.errorRate >= RULES.errorRateCritical ? 'critical' : 'serious', title,
        streak >= 3 ? `Rising ${streak} days in a row: getting worse, not a one-off.` : 'Compared with the previous period.');
    }
  }

  const latR = ratio(cur.p95, prev.p95);
  if (latR !== null && latR >= RULES.latencyRise && cur.p95 - prev.p95 >= RULES.latencyMinMs) {
    add('latency', latR >= 2 ? 'critical' : 'serious',
      `p95 latency up ${Math.round((latR - 1) * 100)}% (${Math.round(prev.p95)} → ${Math.round(cur.p95)} ms)`,
      (() => {
        const streak = risingStreak(daily.map((d) => d.p95));
        return streak >= 3
          ? `Slower ${streak} days in a row: getting worse, not a one-off.`
          : 'Users of this service are waiting noticeably longer.';
      })());
  }

  const recent = daily.slice(0, -1).map((d) => d.requests).filter((v) => v !== null).sort((a, b) => a - b);
  const median = recent.length ? recent[Math.floor(recent.length / 2)] : null;
  if (lastRow?.requests != null && median && lastRow.requests < median * RULES.trafficDropLastDay) {
    add('traffic', 'critical', `Traffic fell to ${Math.round((lastRow.requests / median) * 100)}% of normal on ${fmtDay(lastRow.date)}`,
      'A sudden drop like this is often an outage or a routing problem upstream, not lower demand.');
  } else {
    const trafR = ratio(cur.requestsPerDay, prev.requestsPerDay);
    if (trafR !== null && trafR < RULES.trafficDropPeriod) {
      add('traffic', 'serious', `Traffic down ${Math.round((1 - trafR) * 100)}% on the previous period`, 'Check whether callers moved elsewhere or are failing before they reach it.');
    }
  }

  const costR = ratio(cur.costPerDay, prev.costPerDay);
  if (costR !== null && costR >= RULES.costRise) {
    const extra = (cur.costPerDay - prev.costPerDay) * 30;
    add('cost', costR >= 2 ? 'serious' : 'warning',
      `Spend up ${Math.round((costR - 1) * 100)}% per day`,
      `At this rate that’s about $${Math.round(extra).toLocaleString('en-US')} more a month.`);
  }

  flags.sort((a, b) => SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity]);
  return flags;
}

function dailySeries(rowsByDate, dates) {
  return dates.map((date) => {
    const rows = rowsByDate.get(date) ?? [];
    if (!rows.length) return { date, requests: null, errors: null, errorRate: null, p95: null, cost: null, reported: 0 };
    const a = aggregate(rows);
    return { date, requests: a.requestsPerDay === null ? null : a.requests, errorRate: a.errorRate, p95: a.p95, cost: a.costPerDay === null ? null : a.cost, reported: rows.length };
  });
}

/**
 * Everything the page needs for one filter state.
 * opts: { services?: string[], from?: 'YYYY-MM-DD', to?: 'YYYY-MM-DD', q?: string }
 */
export function summarize(data, opts = {}) {
  const from = opts.from && opts.from > data.minDate ? opts.from : data.minDate;
  const to = opts.to && opts.to < data.maxDate ? opts.to : data.maxDate;
  if (from > to) throw new RangeError('"from" must be on or before "to"');
  const dates = dateRange(from, to);

  // Compare the last week of the range (or the whole range if shorter) with the same span just before it.
  const span = Math.min(7, dates.length);
  const cur = { from: addDays(to, -span + 1), to };
  const prev = { from: addDays(cur.from, -span), to: addDays(cur.from, -1) };
  const inPeriod = (r, p) => r.date >= p.from && r.date <= p.to;

  const wanted = opts.services?.length ? new Set(opts.services) : null;
  const q = (opts.q ?? '').trim().toLowerCase();

  const perService = [];
  for (const name of data.services) {
    if (wanted && !wanted.has(name)) continue;
    const rows = data.rows.filter((r) => r.service === name);
    const byDate = new Map(rows.map((r) => [r.date, [r]]));
    const daily = dailySeries(byDate, dates);
    const c = aggregate(rows.filter((r) => inPeriod(r, cur)));
    const p = aggregate(rows.filter((r) => inPeriod(r, prev)));
    const flags = flagService(name, c, p, daily, to);
    const missingDays = daily.filter((d) => d.reported === 0).length;
    const entry = {
      service: name,
      status: flags[0]?.severity ?? 'ok',
      current: c,
      previous: p,
      flags,
      missingDays,
      daily,
    };
    const haystack = [name, ...flags.flatMap((f) => [f.kind, f.title])].join(' ').toLowerCase();
    if (!q || haystack.includes(q)) perService.push(entry);
  }

  const names = new Set(perService.map((s) => s.service));
  const rows = data.rows.filter((r) => names.has(r.service));
  const byDate = new Map();
  for (const r of rows) if (r.date >= from && r.date <= to) (byDate.get(r.date) ?? byDate.set(r.date, []).get(r.date)).push(r);

  const attention = perService
    .filter((s) => s.flags.length)
    .sort((a, b) => SEVERITY_RANK[b.status] - SEVERITY_RANK[a.status] || b.flags.length - a.flags.length)
    .map((s) => ({ service: s.service, status: s.status, flags: s.flags }));

  const daysInData = (p) => dateRange(p.from, p.to).filter((d) => d >= data.minDate && d <= data.maxDate).length;
  const spendCur = spendTotals(perService, 'current', daysInData(cur));
  const spendPrev = spendTotals(perService, 'previous', daysInData(prev));

  return {
    range: { from, to, days: dates.length },
    periods: { current: cur, previous: prev, comparable: prev.from >= data.minDate },
    kpis: {
      current: aggregate(rows.filter((r) => inPeriod(r, cur))),
      previous: aggregate(rows.filter((r) => inPeriod(r, prev))),
      spend: {
        current: spendCur,
        previous: spendPrev,
        change: prev.from >= data.minDate && spendCur && spendPrev?.estimate ? spendCur.estimate / spendPrev.estimate - 1 : null,
      },
    },
    daily: dailySeries(byDate, dates),
    services: perService,
    attention,
  };
}
