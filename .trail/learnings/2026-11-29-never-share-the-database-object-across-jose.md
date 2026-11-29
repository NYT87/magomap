---
title: Never share the database object across Worker requests
author: Jose
date: 2026-11-29
branch: fix/db-per-request
cost: { minutes: 11, tokens: 18841 }
id: l-ff07e47d
scope: repo
status: active
src: agent
touches:
  - apps/api/src/db.ts
---

## Tried and ruled out
- Caching one Kysely D1 Db per Worker instance (a WeakMap keyed by the D1 binding), on the belief that D1 objects are safe to reuse across requests. Kysely puts each Db's single connection behind a lock. On 2026-11-29 at 08:25 a /api/sync/pull cancelled mid-query (a page reload) never released it. Every later request on that instance, /api/health included, failed in about 1 ms for about 80 s, until Cloudflare recycled the instance.

## Decided
- openDb creates a new Db for every request. It's cheap, and the D1 binding itself is shared by the runtime.

## Watch out
- Don't cache anything that holds promises or locks across requests in a Worker. In the logs the symptom is every request stuck at `ConnectionMutex.obtainLock`, right after one request's outcome is `canceled`.

In the code: apps/api/src/db.ts openDb; test apps/api/test/db.test.ts.
