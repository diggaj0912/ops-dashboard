import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { join, extname, normalize, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanUsage, normalizeService } from './lib/clean.js';
import { summarize, RULES } from './lib/analyze.js';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(ROOT, 'public');
const DATA_FILE = process.env.DATA_FILE || join(ROOT, 'data', 'service-usage.json');
const PORT = Number(process.env.PORT) || 3000;

// Re-read the data file only when it changes, so a new export can be dropped in without a restart.
let cache = { mtimeMs: -1, data: null };
async function getData() {
  const { mtimeMs } = await stat(DATA_FILE);
  if (mtimeMs !== cache.mtimeMs) cache = { mtimeMs, data: cleanUsage(await readFile(DATA_FILE, 'utf8')) };
  return cache.data;
}

class BadRequest extends Error {}

function readFilters(params) {
  const isoDate = (key) => {
    const v = params.get(key);
    if (!v) return undefined;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw new BadRequest(`"${key}" must be a date like 2026-12-01`);
    return v;
  };
  const services = (params.get('services') || '').split(',').map(normalizeService).filter(Boolean);
  const from = isoDate('from');
  const to = isoDate('to');
  if (from && to && from > to) throw new BadRequest('"from" must be on or before "to"');
  return { services, from, to, q: params.get('q') || '' };
}

const routes = {
  '/api/meta': async () => {
    const d = await getData();
    return { services: d.services, minDate: d.minDate, maxDate: d.maxDate, sourceRows: d.sourceRows, cleanRows: d.rows.length, dataQuality: d.report, rules: RULES };
  },
  '/api/summary': async (params) => summarize(await getData(), readFilters(params)),
  '/api/usage': async (params) => {
    const { services, from, to } = readFilters(params);
    const d = await getData();
    return d.rows.filter((r) => (!services.length || services.includes(r.service)) && (!from || r.date >= from) && (!to || r.date <= to));
  },
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

async function serveStatic(pathname, res) {
  const rel = normalize(pathname === '/' ? '/index.html' : pathname).replace(/^([/\\])+/, '');
  const file = join(PUBLIC, rel);
  if (!file.startsWith(PUBLIC)) return send(res, 404, { error: 'Not found' });
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    send(res, 404, { error: 'Not found' });
  }
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(body));
}

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const route = routes[url.pathname];
  if (!route) return serveStatic(url.pathname, res);
  if (req.method !== 'GET') return send(res, 405, { error: 'GET only' });
  try {
    send(res, 200, await route(url.searchParams));
  } catch (err) {
    if (err instanceof BadRequest || err instanceof RangeError) return send(res, 400, { error: err.message });
    console.error(err);
    send(res, 500, { error: err.code === 'ENOENT' ? `Data file not found: ${DATA_FILE}` : err.message });
  }
});

if (process.argv[1] && fileURLToPath(import.meta.url) === normalize(process.argv[1])) {
  server.listen(PORT, () => console.log(`Morning check running at http://localhost:${PORT}  (data: ${DATA_FILE})`));
}
