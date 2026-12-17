# Morning check

The page an operations lead opens first: in under a minute it says **which services need a look today and why**, then gives the numbers behind that.

## Run it

```
npm start
```

Then open http://localhost:3000. Needs Node 20 or later. There are no dependencies, so there's nothing to install.

```
npm test     # 25 tests: data cleaning (including every issue in the real file), alert rules, spend method, API
```

Use `PORT=8080` to change the port, or `DATA_FILE=path/to/other.json` to point at another export in the same shape. The server re-reads the file whenever it changes, so a new export can be dropped in without a restart.

## The data

`data/service-usage.json` is the provided file: a JSON array of 241 daily records for 8 services, Oct 1–30 2026. Each record has `date, service, region, requests, errors, p95_ms, cost_usd`. After cleaning, 239 rows are used.

## What the page shows

1. **"N services need a look".** This is the one big number. Each flagged service gets a card with a plain-English reason, worst first:
   - **Errors:** error rate ≥ 1% and at least 1.5× the previous week (critical at 3%).
   - **Latency:** p95 up 25% and at least 25 ms.
   - **Traffic:** the last day is under half the usual volume (*possible outage*), or the week is down 40%.
   - **Spend:** up 30% per day, with the extra monthly cost at that rate.
   - **Stale data:** the latest day is missing for that service.

   If the number has climbed 3+ days in a row, the card says *"getting worse, not a one-off"*.
   **On this data it flags one service: search.** Its p95 went from 225 ms on Oct 20 to 1,389 ms on Oct 30, and its error rate from 0.6% to 3.6%. Every other service is within about 10% of the week before.
2. **Three numbers** (error rate, p95 latency, spend), each for the last 7 days of the range against the 7 before, with a sparkline. They answer *are users hurting?*, *are we slower?* and *is the bill moving?* Spend also shows a monthly projection.
3. **A daily chart** with a metric switch. With four or fewer services it shows one line per service, labelled at the end; with more, it shows a combined total. It has a hover crosshair (arrow keys work too) and a table view.
4. **A services table** with deltas, a trend and missing-day counts for every service. Click a name to see that service alone.
5. **Data notes.** Every data issue below, with counts and file line numbers, so nobody has to trust the numbers blindly.

**Filters:** service chips (multi-select), presets (7/14/30 days) plus a custom from/to, and a search that matches service names *and* alert text, so typing `latency` shows only services with a latency problem. Every filter applies to everything on the page, and the filter state is kept in the URL so a view can be shared.

## How the three numbers are calculated

All three compare **the last 7 days of the selected range** (current) with **the 7 days before** (previous), over the services currently filtered.

| Card | Value | Change shown |
|---|---|---|
| Error rate | Σ errors ÷ Σ requests, over rows where both are known | Difference in percentage points |
| p95 latency | Request-weighted average of daily p95, over rows where both are known | % change |
| Spend | Like-for-like total (below) | % change of the like-for-like totals, to 1 decimal |

Error rate and latency are ratios, so a missing row just drops out of both sides and doesn't skew them. **A total is different: a missing row makes a week look cheaper.** So spend is compared like this:

1. For each service, add up its reported `cost_usd` in the period.
2. If a service has days with no cost (no row, or a null or negative cost), fill each one with **that service's own average cost per day in the same period**.
3. Add the services together. A service with no cost data at all in a period is left out and named on the card.

The card prints the sum, so it can be checked by hand. For the default view (Oct 24–30 vs Oct 17–23):

| | Reported | Filled in | Like-for-like |
|---|---|---|---|
| Oct 24–30 | $3,974.71 (56 of 56 service-days) | – | $3,974.71 |
| Oct 17–23 | $3,776.71 (55 of 56: web-gateway has no Oct 19 row) | + $129.29 (web-gateway's own Oct 17–23 average) | $3,906.00 |
| **Change** | | | **+1.8%** |

Other ways to compute it give different answers, and here's why each is misleading:
- **Raw sums, +5.2%** ($3,975 vs $3,777): the previous week is missing a web-gateway day, so it looks about $129 cheaper than it was.
- **Average per row, +3.4%** ($70.98 vs $68.67): what the card showed before this change. It silently filled the missing web-gateway day with the all-services average ($69), when web-gateway actually costs about $129 a day.
- **If line 153 really is web-gateway's Oct 19 row** (see data issue #3), the previous week was $3,923.74 and the change is **+1.3%**. Filling in with the average lands within $18 of that.

When the current week has the gap instead (e.g. a range ending Oct 25), the card's value carries an **"est."** marker. The monthly projection is the like-for-like current total ÷ 7 × 30.

Elsewhere on the page: the services table compares each service's own spend per day, so its deltas are like-for-like too (its value column is the reported total). The daily chart shows reported totals, and its tooltip says when a day is missing services ("Only 7 of 8 services reported this day").

## Data issues in service-usage.json and how each is handled

One rule throughout: **never invent a number.** A value that can't be trusted becomes a gap, not a zero, and rates use only days where both parts are known. Line numbers are lines in the file.

| # | Issue | Exact rows | How it's handled |
|---|---|---|---|
| 1 | **Inconsistent service name** | Line 153: `"service":"Payments-API"` | Names are trimmed, lower-cased, and spaces/underscores become hyphens, so this becomes `payments-api`. See also #3. |
| 2 | **Exact duplicate row** | Lines 91 and 92: payments-api, Oct 12, identical values | The second copy is dropped. |
| 3 | **Conflicting duplicate** (same service and day, different numbers) | Line 148: payments-api, Oct 19, 95,398 requests, 183 ms, $96.98<br>Line 153: Payments-API, Oct 19, 588,035 requests, 46 ms, $147.03 | Keep the row with the standard name (line 148). Set line 153 aside: it isn't merged or moved, and the data notes say so. Line 153's numbers match **web-gateway** (Oct 20: 583,390 requests, 45 ms, $146.16), which has no row on Oct 19 (#4), so it's almost certainly web-gateway's row with the wrong label. The page says this, but doesn't reassign it, because that would be a guess. The old rule ("keep the later row") would have given payments-api a fake 6× spike; a test guards against that. |
| 4 | **Missing service/day row** | web-gateway has no row for Oct 19 (29 rows; the other services have 30) | Shown as a gap in charts and counted in the table's *Days missing* column. Totals and rates use the days that were reported. |
| 5 | **Null values** | Line 39: media-resize, Oct 5, `"p95_ms":null`<br>Line 115: auth-api, Oct 15, `"p95_ms":null` | Kept as gaps. The rest of each row (requests, errors, cost) is still used, and latency averages skip those days. |
| 6 | **Negative value** | Line 68: search, Oct 9, `"cost_usd":-130.28` | Cost can't be negative, so it becomes a gap (a refund or credit would belong in a separate field). Requests, errors and latency for that day are kept. |
| 7 | **Row out of date order** | Line 205: ledger, Oct 25, which comes after the Oct 26 rows (lines 202–204) | All rows are sorted by date after loading. No values change. |

The cleaner also handles problems this file doesn't have but similar exports often do: dates in other formats, numbers stored as text (`"1,200"`), more errors than requests, rows with no date or service, and broken JSON (which fails with a clear message). `test/clean.test.js` has a test for each issue, plus one that loads the real file and checks every issue is found at its exact line.

## API

| Endpoint | Returns |
|---|---|
| `GET /api/meta` | Services, date span, the data-quality report, alert thresholds |
| `GET /api/summary?services=a,b&from=YYYY-MM-DD&to=YYYY-MM-DD&q=text` | Everything the page shows for that filter: headline numbers, flags, daily series, per-service stats |
| `GET /api/usage?services=…&from=…&to=…` | The cleaned rows |

Bad parameters get a `400` with a readable message. Service names in the query are normalised the same way as the data (`Payments-API` works).

## Layout

```
server.js           HTTP server: API and static files (node:http, no framework)
lib/clean.js        JSON → clean rows + data-quality report
lib/analyze.js      Headline numbers, comparisons, alert rules (thresholds in RULES)
public/             The page: plain HTML/CSS/JS, hand-drawn SVG charts, light and dark mode
test/               node:test suites
data/               service-usage.json
```

## Assumptions worth knowing

- "p95 latency" across several days or services is a **request-weighted average of daily p95s**. A true p95 needs the raw latencies, which a daily export doesn't have. It's fine for spotting change, not for an SLO report.
- The comparison is always the **last 7 days of the selected range against the 7 before it**, even if those earlier days fall before the range start. Same weekdays on both sides, so weekend dips cancel out. If the range is shorter than 7 days, both windows shrink to match.
- "Today" is the last day in the file (Oct 30), not the calendar date.
- The `region` field is kept in the cleaned rows (`/api/usage`). Each service has exactly one region in this file, so the page doesn't use it yet.
- The thresholds are judgement calls, kept in one place (`RULES` in `lib/analyze.js`).

## One thing I'd change

**Replace the fixed thresholds with each service's own baseline.** At the moment "+25% latency" means the same for every service: over the month, reports' p95 ranged from 810 to 1,032 ms and ledger's from 136 to 171 ms, so the same percentage means very different things. Looking back through the data, the current rule first flags search on Oct 23, when its p95 was already 600 ms. With several weeks of history, I'd learn each service's normal daily range by weekday and flag the first day that falls outside it. That could catch a slide like search's a day or two sooner, and stop noisy services from tripping a single global threshold.
