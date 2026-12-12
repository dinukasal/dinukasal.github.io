---
title: "Porting a Postgres-backed read API from Rust to C"
description: "Research: a byte-for-byte C port of a read-only Rust JSON API over Postgres, verified with a differential harness (42/42 identical responses) and benchmarked with oha: the C server handles 29-52% more requests per second on HTTP- and JSON-bound routes, while database-bound routes are a wash."
ogTitle: "Porting a Postgres-backed read API from Rust to C - Research"
ogDescription: "Differential fidelity testing, three real bugs found by byte-diffing responses, AddressSanitizer, and an oha throughput comparison of a Rust reference server against its C port sharing one Postgres database."
---
# Porting a Postgres-backed read API from Rust to C

**Byte-for-byte fidelity, three bugs found by diffing, and where the C port actually wins**

*Test date: 2026-12-12 · Apple-silicon Mac (arm64), macOS · Rust reference built with `cargo build --release` · C port built with `cc -std=c11 -O2` against libpq (PostgreSQL 16)*

---

## Abstract

A read-only JSON API over Postgres is a good candidate for a language port: the behaviour is fully observable (status code, headers, body bytes), the workload is I/O-bound, and the interesting question is not "can it be done" but "does it stay identical under every query combination, and is it actually faster".

I rewrote one such service — ~5,200 lines of C across 23 files, replacing a Rust reference built on `tiny_http`, `rust-postgres` and `base64` with raw POSIX sockets, `libpq` and a hand-written JSON emitter — and verified it with a differential harness that compares status and **raw body** against the reference for 42 requests. Headline results:

1. **Fidelity: 42/42 identical responses**, on the live production database and on a local subset copy. AddressSanitizer replay of every route is clean.
2. **Throughput: the C port is faster on HTTP- and JSON-bound routes** — `/` at **73,358 vs 56,652 req/s** (+29%), cached aggregates at **+18–22%**, and a 262 KB cached JSON document at **635 vs 418 req/s** (+52%).
3. **Database-bound routes are a wash** (within ±4%): when a query takes milliseconds, the server is not the bottleneck.
4. Three real bugs surfaced only because the harness diffs bytes: a query string left attached to the path, a cache hit returning `NULL` where a body was expected (a segfault for one route), and the v4 compatibility envelope putting two keys one level too high.

The honest summary: C buys real headroom on the request path, and buys nothing on a slow query.

---

## 1. The service

The API is read-only and serves a public catalogue from one Postgres database:

- an allow-list of seven resources, each with declared columns, filters, sorts, search fields and page-size limits;
- a Strapi-style query grammar (`filters[a][$eq]=…`, `sort=field:dir`, `page`/`pageSize` or `cursor`, `q=`, `withTotal=1`) translated into SQL;
- keyset (cursor) and offset pagination, with a maximum-offset guard;
- two response envelopes: a flat `{data, meta}` shape and a v4 compatibility shape `{data:[{id, attributes}], meta:{pagination}}`;
- TTL-cached aggregate endpoints (market/type lists, make/model trees, a grouped facet tree);
- bearer-token auth, CORS with an allow-list, and a fixed set of security headers;
- a `/health` endpoint that also reports replica status, latency and uptime to operator origins.

The Rust reference is a small, single-binary service: `tiny_http` for HTTP, one `postgres` client per endpoint behind a mutex, and `base64` for cursors.

## 2. Architecture of the C port

| module | role |
|---|---|
| `main.c` | HTTP/1.1 server: accept loop, thread per keep-alive connection, counting semaphore, `.env` loader, CORS allow-list expansion |
| `http.c` | routing (`/v1`, `/api`), auth, `/health`, security headers, 405/OPTIONS handling |
| `catalogue.c` | the resource table, generic list/detail |
| `curated.c` | the cached aggregate endpoints |
| `sql.c`, `params.c` | query parser and SQL builder (filters, search, sort, keyset/offset) |
| `shape.c`, `cursor.c`, `json.c` | envelopes, base64url cursors, JSON emission, timestamp and array rendering |
| `db.c`, `cache.c`, `util.c` | libpq pool + column-kind map, TTL cache, arena/buffer/vector helpers |

Three decisions shaped the port:

- **No JSON library.** JSON is emitted by hand in the exact key order the reference produces. Every selected SQL expression is cast `::text`, so values arrive in Postgres' own text form and are rendered per column kind: `int8` and `numeric` stay strings, `bool` becomes `true`/`false`, `date` keeps Postgres' text form, and `timestamp` is shifted to UTC ISO with millisecond precision the way Node's `Date` would.
- **libpq instead of rust-postgres.** It speaks the same wire protocol and returns TEXT results; the column-kind map is loaded once from `information_schema.columns`.
- **An arena allocator.** Every request allocates from a bump arena freed in one call when the response is done; the JSON renderer uses a thread-local scratch arena for per-value work. There is no `malloc`/`free` bookkeeping in handler code.

The concurrency model differs from the reference on purpose: the Rust service serialises all queries for an endpoint behind one mutex-guarded connection, while the C port keeps a small connection pool per endpoint and a semaphore capping in-flight requests. That difference is what the benchmark below mostly measures on DB-backed routes.

## 3. Fidelity testing

The harness starts from a list of requests, fetches each from both servers, and compares **status code and raw response body** byte for byte (only `/health` is compared structurally, since latency and uptime differ by definition). The request list covers:

- the flat and v4 envelopes, with and without `format`;
- filters (`$eq`, `$gte`), sort aliases, search terms, page/offset and cursor pagination, including a cursor round-trip;
- every curated aggregate endpoint, cached and uncached;
- error paths: unknown resource, unknown route, invalid id, invalid sort, invalid direction, invalid cursor, offset beyond the guard;
- 405 on a write method, 404 on bare prefixes, and HEAD/OPTIONS.

**Result: 42/42 identical**, against both the live production database (over an ssh tunnel) and a local subset copy. The same harness caught three bugs:

1. **Query string attached to the path.** The URL splitter returned a slice up to the `?` but did not terminate the path there, so `/v1/prices?pageSize=1` was routed as the resource name `prices?pageSize=1` and returned `unknown resource`. Fix: NUL-terminate at `?` on an arena copy.
2. **A cache hit returned `NULL`.** The cached-query helper returned the cached rows but an empty body pointer; one route (the grouped facet tree) dereferenced it and segfaulted inside the error-reply path. Fix: return an empty string on a hit, and make the router produce an internal error when both body and error are `NULL` instead of passing `NULL` on.
3. **The v4 envelope had two keys one level too high.** `hasMore` and `nextCursor` belong *inside* `meta.pagination` after `pageCount`/`total`, not beside `meta`. Fix: moved them; the response became byte-identical.

Bug 3 is the argument for byte-diffing rather than field-checking: both envelopes were valid JSON with the same values, just in the wrong nesting and order.

After the fixes, an AddressSanitizer build replayed all 24 distinct routes with no errors and no crashes.

## 4. Performance

Both servers were driven by [oha](https://github.com/hatoo/oha) against **the same database** on the same machine, 10 seconds per cell. Two runs: 32 connections and 8 connections. The database for this run is a local subset copy (100k rows of the largest table, 20k of the next, 50k of a stats table, plus the small tables) so that network latency does not mask server overhead; against the remote production database the whole matrix is latency-bound (p50 0.5–9 s per request) and says nothing about the servers.

Requests per second, 32 connections:

| endpoint | Rust | C | Δ |
|---|---:|---:|---:|
| `/` (pure HTTP) | 56,652 | 73,358 | **+29%** |
| list, keyset, 20 rows | 9,057 | 9,917 | +9% |
| list, offset page 5, 20 rows | 8,463 | 9,044 | +7% |
| cached aggregate A (~1 KB) | 56,018 | 65,957 | **+18%** |
| cached aggregate B (~1.5 KB) | 54,281 | 66,501 | **+22%** |
| filtered list, 20 rows | 848 | 822 | −3% |
| grouped facets, 262 KB JSON, cached | 418 | 635 | **+52%** |
| latest-per-group query, 50 rows | 43 | 41 | −4% |

At 8 connections the shape is the same: `/` 47,270 vs 66,440 (+41%), cached aggregates 44,455–46,410 vs 61,620–61,975 (+33–39%), grouped facets 417 vs 633 (+52%), and the filtered list within 3%.

Reading the numbers:

- **Pure HTTP and JSON work is where C wins.** The 262 KB document is the clearest case: the port renders ~52% more of them per second, because the emitter is a tight loop over an arena-backed buffer with no intermediate string allocations.
- **Simple DB-backed lists are +7–9%.** The query itself is ~1 ms locally, so the server still matters a little.
- **Heavy queries are a tie.** The filtered list and the latest-per-group query spend 10–800 ms in Postgres; both servers just wait.
- **The pool-vs-mutex difference did not show up as much as expected.** At ~1 ms per query, even a single mutex-guarded connection saturates at thousands of requests per second; the pool matters only when queries are slow *and* concurrency is high, which is exactly the remote-database case this benchmark deliberately avoids.

## 5. Lessons

- **Byte-diff or it didn't happen.** All three fidelity bugs produced valid-looking JSON or plausible errors. Field-level assertions would have passed all of them.
- **`::text` everywhere is a feature.** Casting every selected expression to text and rendering per column kind keeps the output identical to the Node-derived reference for `int8`, `numeric`, `date`, `timestamp` and arrays, without a type mapper per query.
- **An arena makes the C code boring in a good way.** Handler code has no ownership decisions; the only deliberate exception is the TTL cache, which clones rows into the request arena on a hit.
- **ASAN after the differential harness, not instead of it.** The harness found the semantic bugs; ASAN confirmed the segfault's fix and found nothing else.
- **Benchmark against a local database, or you're measuring the network.** The first matrix, run against the remote database, had the Rust server at 0–6 req/s on several routes and told me nothing about either implementation.

## 6. Conclusion

A ~5,200-line C port reproduces a Rust read API byte for byte (42/42 responses, ASAN-clean) and is measurably faster where the server does the work: +29% on a pure HTTP route, +18–22% on cached aggregates, +52% on a 262 KB cached JSON document. Where Postgres does the work, the two are indistinguishable. If the goal is throughput on a cheap box, C pays; if the goal is a slow query, it does not care what language the server is written in.
