---
title: "Row checks with zod load on the first write, never at startup, and never inside a transaction"
author: Jose
date: 2026-11-30
branch: perf/web-defer-sync-engine
cost: { minutes: 16, tokens: 1054631 }
id: l-d24969ba
scope: repo
status: active
src: agent
touches:
  - apps/web/src/data/writes.ts
  - apps/web/src/data/saveFromMap.ts
  - apps/web/scripts/check-bundle.mjs
---

## Decided
zod (about 25 kB gzip) stays out of the web app's first load. The local write path (data/writes.ts) imports the domain's row schemas lazily: tx() awaits loadRowSchemas() before opening its Dexie transaction. The build's bundle check fails if any first-load script contains `_zod`.

## Tried and ruled out
Awaiting the dynamic import inside upsert(), i.e. inside the transaction: awaiting a non-Dexie promise there commits the IndexedDB transaction early. Unit tests (fake-indexeddb) still passed; only the e2e save-from-map tests caught it.

## Watch out
Code that opens its own transaction around several writes (saveFromMap's savePlaceToList and undoSave) must call loadRowSchemas() before db.transaction. Web code importing a value from the "@magomap/domain" index pulls sync.ts and zod; for LIMITS, ids and Kakao constants use the subpaths (/limits, /ids, /providers/kakao). providers/kakao.ts takes isStorableText from text.ts, not sync.ts, for the same reason.

In the code: apps/web/src/data/writes.ts loadRowSchemas; apps/web/src/data/saveFromMap.ts; apps/web/scripts/check-bundle.mjs; packages/domain/src/text.ts
