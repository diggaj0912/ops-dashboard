import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { server } from '../server.js';

let base;
before(async () => {
  await new Promise((resolve) => server.listen(0, resolve));
  base = `http://localhost:${server.address().port}`;
});
after(() => server.close());

const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: res.headers.get('content-type')?.includes('json') ? await res.json() : await res.text() };
};

test('GET /api/meta lists services and the data-quality report', async () => {
  const { status, body } = await get('/api/meta');
  assert.equal(status, 200);
  assert.equal(body.services.length, 8);
  assert.ok(body.dataQuality.length > 0);
});

test('GET /api/summary honours filters, and normalises service names in the query', async () => {
  const { body } = await get('/api/summary?services=Payments-API,%20SEARCH&from=2026-10-03');
  assert.deepEqual(body.services.map((s) => s.service), ['payments-api', 'search']);
  assert.equal(body.range.from, '2026-10-03');
});

test('bad input gets a 400 with a readable message', async () => {
  assert.equal((await get('/api/summary?from=yesterday')).status, 400);
  const r = await get('/api/summary?from=2026-10-20&to=2026-10-01');
  assert.equal(r.status, 400);
  assert.match(r.body.error, /before/);
});

test('the page is served and paths cannot escape the public folder', async () => {
  assert.match((await get('/')).body, /Morning check/);
  assert.equal((await get('/../server.js')).status, 404);
  assert.equal((await get('/%2e%2e/server.js')).status, 404);
});
