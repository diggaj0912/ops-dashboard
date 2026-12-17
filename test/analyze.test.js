import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanUsage, addDays } from '../lib/clean.js';
import { summarize, aggregate } from '../lib/analyze.js';

// 14 days of one steady service, with an optional tweak per day (i = 0..13).
function build(tweak = () => ({})) {
  const records = [];
  for (let i = 0; i < 14; i++) {
    const r = { requests: 10000, errors: 20, p95_ms: 100, cost_usd: 10, ...tweak(i) };
    records.push({ date: addDays('2026-10-01', i), service: 'svc', ...r });
  }
  return cleanUsage(JSON.stringify(records));
}
const kinds = (s) => s.attention.flatMap((a) => a.flags.map((f) => f.kind));
const real = () => cleanUsage(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));

test('a steady service raises no flags', () => {
  assert.deepEqual(summarize(build()).attention, []);
});

test('rising errors are flagged, and a daily climb is called out as getting worse', () => {
  const s = summarize(build((i) => (i >= 7 ? { errors: 100 + (i - 7) * 80 } : {})));
  const flag = s.attention[0].flags.find((f) => f.kind === 'errors');
  assert.ok(flag, 'error flag present');
  assert.match(flag.detail, /days in a row/);
});

test('latency regression, traffic cliff and cost jump are each detected', () => {
  assert.deepEqual(kinds(summarize(build((i) => (i >= 7 ? { p95_ms: 180 } : {})))), ['latency']);
  assert.deepEqual(kinds(summarize(build((i) => (i === 13 ? { requests: 2000, errors: 4 } : {})))), ['traffic']);
  assert.deepEqual(kinds(summarize(build((i) => (i >= 7 ? { cost_usd: 25 } : {})))), ['cost']);
});

test('a missing last day is flagged instead of silently showing old numbers', () => {
  const data = build();
  data.rows = data.rows.filter((r) => r.date !== '2026-10-14');
  assert.deepEqual(kinds(summarize(data, { to: '2026-10-14' })), ['data']);
});

test('rates ignore days with missing parts instead of treating them as zero', () => {
  const a = aggregate([
    { requests: 1000, errors: 10, p95_latency_ms: 100, cost_usd: 1 },
    { requests: 1000, errors: null, p95_latency_ms: null, cost_usd: null },
  ]);
  assert.equal(a.errorRate, 0.01);
  assert.equal(a.p95, 100);
  assert.equal(a.costPerDay, 1);
});

test('on the provided data, search is the one service flagged, as getting worse', () => {
  const s = summarize(real());
  assert.deepEqual(s.attention.map((a) => a.service), ['search']);
  assert.deepEqual(s.attention[0].flags.map((f) => f.kind), ['latency', 'errors']);
  assert.match(s.attention[0].flags[0].detail, /days in a row/);
});

test('spend is compared like-for-like: a missing day is filled with that service’s own average', () => {
  const two = (days) => cleanUsage(JSON.stringify([...Array(days)].flatMap((_, i) => [
    { date: addDays('2026-10-01', i), service: 'big', cost_usd: 100, requests: 1, errors: 0, p95_ms: 1 },
    { date: addDays('2026-10-01', i), service: 'small', cost_usd: 10, requests: 1, errors: 0, p95_ms: 1 },
  ])));
  const data = two(14);
  data.rows = data.rows.filter((r) => !(r.service === 'big' && r.date === '2026-10-03')); // previous week loses one big day
  const { spend } = summarize(data).kpis;
  assert.equal(spend.previous.reported, 670);
  assert.equal(spend.previous.estimate, 770);
  assert.deepEqual(spend.previous.filled, [{ service: 'big', days: 1, perDay: 100, amount: 100 }]);
  assert.equal(spend.current.estimate, 770);
  assert.equal(spend.change, 0, 'no real change in spend: the gap must not read as growth');
});

test('on the provided data, spend for Oct 24–30 vs Oct 17–23 is +1.8% once web-gateway’s missing Oct 19 is filled', () => {
  const { spend } = summarize(real()).kpis;
  assert.equal(spend.current.reported.toFixed(2), '3974.71');
  assert.equal(spend.previous.reported.toFixed(2), '3776.71');
  assert.deepEqual(spend.previous.filled.map((f) => [f.service, f.days, f.perDay.toFixed(2)]), [['web-gateway', 1, '129.29']]);
  assert.equal(spend.previous.estimate.toFixed(2), '3906.00');
  assert.equal((spend.change * 100).toFixed(2), '1.76');
});

test('service filter, search and date range scope the result', () => {
  const data = real();
  assert.equal(summarize(data).services.length, 8);
  assert.deepEqual(summarize(data, { services: ['ledger', 'search'] }).services.map((s) => s.service), ['ledger', 'search']);
  assert.deepEqual(summarize(data, { q: 'latency' }).services.map((s) => s.service), ['search']);
  assert.deepEqual(summarize(data, { q: 'pay' }).services.map((s) => s.service), ['payments-api']);
  const week = summarize(data, { from: '2026-10-24', to: '2026-10-30' });
  assert.equal(week.daily.length, 7);
  assert.equal(week.periods.previous.from, '2026-10-17');
  assert.throws(() => summarize(data, { from: '2026-10-20', to: '2026-10-01' }), RangeError);
});
