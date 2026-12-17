import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanUsage, parseDate, parseNumber, normalizeService, recordLines } from '../lib/clean.js';

// Build an export in the same shape as service-usage.json: one record per line.
const rec = (date, service, requests = 1000, errors = 2, p95 = 100, cost = 10, region = 'ap-south-1') =>
  ({ date, service, region, requests, errors, p95_ms: p95, cost_usd: cost });
const file = (...records) => `[\n${records.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}\n]\n`;
const issue = (data, type) => data.report.find((r) => r.type === type);

// ---- each kind of problem, on a small hand-made file ----

test('inconsistent service names are matched to one service', () => {
  assert.equal(normalizeService('Payments-API'), 'payments-api');
  assert.equal(normalizeService(' auth_api '), 'auth-api');
  const data = cleanUsage(file(rec('2026-10-01', 'payments-api'), rec('2026-10-02', 'Payments-API')));
  assert.deepEqual(data.services, ['payments-api']);
  assert.equal(data.rows.length, 2);
  assert.match(issue(data, 'service_renamed').examples[0], /line 3: "Payments-API" → payments-api/);
});

test('an exact duplicate row is dropped', () => {
  const data = cleanUsage(file(rec('2026-10-12', 'payments-api'), rec('2026-10-12', 'payments-api')));
  assert.equal(data.rows.length, 1);
  assert.equal(issue(data, 'duplicate_exact').count, 1);
  assert.match(issue(data, 'duplicate_exact').examples[0], /line 3 repeats line 2/);
});

test('conflicting duplicates keep the row with the standard name, even when the other comes later', () => {
  const data = cleanUsage(file(
    rec('2026-10-19', 'payments-api', 95000),
    rec('2026-10-19', 'Payments-API', 588000),
  ));
  assert.equal(data.rows.length, 1);
  assert.equal(data.rows[0].requests, 95000);
  assert.equal(issue(data, 'duplicate_conflict').count, 1);
});

test('conflicting duplicates otherwise keep the more complete row', () => {
  const data = cleanUsage(file(rec('2026-10-01', 'a', 1000, 2, null), rec('2026-10-01', 'a', 1000, 2, 100)));
  assert.equal(data.rows[0].p95_latency_ms, 100);
  assert.equal(issue(data, 'value_missing'), undefined, 'the null in the discarded row is not reported');
});

test('a set-aside row that matches a service missing that day is called a likely mislabel', () => {
  const data = cleanUsage(file(
    rec('2026-10-18', 'payments-api', 90000, 300, 180), rec('2026-10-18', 'web-gateway', 580000, 600, 45),
    rec('2026-10-19', 'payments-api', 95000, 300, 180), rec('2026-10-19', 'Payments-API', 588000, 700, 46),
    rec('2026-10-20', 'payments-api', 92000, 300, 180), rec('2026-10-20', 'web-gateway', 583000, 600, 45),
  ));
  assert.match(issue(data, 'duplicate_conflict').examples[0], /look like web-gateway, which has no row that day/);
  assert.deepEqual(issue(data, 'day_missing').examples, ['web-gateway 2026-10-19']);
  assert.equal(data.rows.find((r) => r.service === 'payments-api' && r.date === '2026-10-19').requests, 95000);
});

test('missing service/day rows are reported and left as gaps, not filled', () => {
  const data = cleanUsage(file(rec('2026-10-01', 'a'), rec('2026-10-03', 'a'), rec('2026-10-02', 'b')));
  assert.equal(data.rows.length, 3);
  assert.deepEqual(issue(data, 'day_missing').examples, ['a 2026-10-02', 'b 2026-10-01', 'b 2026-10-03']);
});

test('null values become gaps, never zero', () => {
  const data = cleanUsage(file(rec('2026-10-05', 'media-resize', 56975, 584, null)));
  assert.equal(data.rows[0].p95_latency_ms, null);
  assert.equal(data.rows[0].requests, 56975);
  assert.equal(issue(data, 'value_missing').count, 1);
});

test('negative values become gaps; the rest of the row is kept', () => {
  const data = cleanUsage(file(rec('2026-10-09', 'search', 273809, 1695, 248, -130.28)));
  assert.equal(data.rows[0].cost_usd, null);
  assert.equal(data.rows[0].requests, 273809);
  assert.equal(issue(data, 'value_negative').count, 1);
});

test('rows out of date order are sorted and reported', () => {
  const data = cleanUsage(file(rec('2026-10-26', 'a'), rec('2026-10-25', 'b'), rec('2026-10-25', 'a'), rec('2026-10-26', 'b')));
  assert.deepEqual(data.rows.map((r) => r.date), ['2026-10-25', '2026-10-25', '2026-10-26', '2026-10-26']);
  assert.equal(issue(data, 'out_of_order').count, 1);
  assert.match(issue(data, 'out_of_order').examples[0], /line 3: 2026-10-25 comes after a 2026-10-26 row/);
});

test('other bad input: unreadable dates, more errors than requests, text numbers, broken files', () => {
  const data = cleanUsage(file(
    rec('TBD', 'a'),
    rec('2026-10-01', 'a', 100, 999),
    rec('2026-10-02', 'a', '1,200', 3),
  ));
  assert.equal(issue(data, 'date_unparseable').count, 1);
  assert.equal(data.rows[0].errors, null);
  assert.equal(data.rows[1].requests, 1200);
  assert.throws(() => cleanUsage('{"not":"an array"}'), /JSON array/);
  assert.throws(() => cleanUsage('[{"date":'), /not valid JSON/);
});

test('helpers: dates, numbers and line numbers', () => {
  for (const raw of ['2026-10-02', '2026/10/02', '10/02/2026', '2026-10-02T00:00:00Z']) assert.equal(parseDate(raw), '2026-10-02', raw);
  assert.equal(parseDate('2026-02-30'), null);
  assert.deepEqual(parseNumber(42), { value: 42, problem: null });
  assert.deepEqual(parseNumber(null), { value: null, problem: 'value_missing' });
  assert.deepEqual(parseNumber(-1), { value: null, problem: 'value_negative' });
  assert.deepEqual(recordLines('[\n {"a":"}{"},\n {"b":[1,{"c":2}]}\n]'), [2, 3]);
});

// ---- the provided file: every issue found, at the exact lines ----

test('service-usage.json: each known issue is found at its exact line', () => {
  const data = cleanUsage(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const summary = Object.fromEntries(data.report.map((r) => [r.type, r.examples]));

  assert.equal(data.sourceRows, 241);
  assert.equal(data.rows.length, 239);
  assert.equal(data.services.length, 8);
  assert.deepEqual([data.minDate, data.maxDate], ['2026-10-01', '2026-10-30']);

  assert.deepEqual(summary.service_renamed, ['line 153: "Payments-API" → payments-api']);
  assert.deepEqual(summary.duplicate_exact, ['line 92 repeats line 91: payments-api 2026-10-12']);
  assert.match(summary.duplicate_conflict[0], /^payments-api 2026-10-19: kept line 148 .* set aside line 153 .* look like web-gateway/);
  assert.deepEqual(summary.day_missing, ['web-gateway 2026-10-19']);
  assert.deepEqual(summary.value_missing, [
    'line 39: media-resize 2026-10-05 p95_latency_ms = null',
    'line 115: auth-api 2026-10-15 p95_latency_ms = null',
  ]);
  assert.deepEqual(summary.value_negative, ['line 68: search 2026-10-09 cost_usd = -130.28']);
  assert.deepEqual(summary.out_of_order, ['line 205: 2026-10-25 comes after a 2026-10-26 row']);
  assert.deepEqual(Object.keys(summary).sort(), [
    'day_missing', 'duplicate_conflict', 'duplicate_exact', 'out_of_order', 'service_renamed', 'value_missing', 'value_negative',
  ]);

  const payments19 = data.rows.find((r) => r.service === 'payments-api' && r.date === '2026-10-19');
  assert.equal(payments19.requests, 95398, 'the mislabeled 588k row must not land on payments-api');
});
