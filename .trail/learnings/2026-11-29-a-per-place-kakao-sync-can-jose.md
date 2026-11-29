---
title: "A per-place Kakao sync can't just call the import run's merge"
author: Jose
date: 2026-11-29
branch: feat/kakao-place-popup
cost: { minutes: 1, tokens: 1161 }
id: l-54afbc98
scope: repo
status: active
src: agent
touches:
  - packages/db/src/stores/importRuns.ts
  - docs/superpowers/specs/2026-11-29-kakao-place-popup-design.md
---

## Watch out
- The import merge is tied to a running import run. It reads the run row, writes its totals into the run, and only writes while the run is running. Anything that merges outside a full sync, like the popup's place sync, has to split it out first and keep the run path's behaviour unchanged.
- A sync that stops halfway stays "running" for 7 days, until the scheduled cleanup closes it. A check like "refuse while a sync is running" must also require recent activity, or it blocks for a week.
- Starting any import run supersedes every run of hers still running. A place sync that started a run during a full sync would kill the full sync, so it must refuse while a full sync is active.
## Decided
- The place sync is a partial import run (complete = 0, only the lists holding the place, only its items) plus one removal step, not a split of the merge. Cost: it moves those lists' snapshot forward.

## Watch out (cont.)
- Removals follow list snapshot times. A place sync that moved a list's snapshot forward would make a full sync whose read began earlier skip that whole list.
- Kakao Map has no known request for "which lists is this place in". Only whole-folder reads are known, so the popup reads every folder and looks the place up.

In the code: importRuns.ts decideChunk/runningRun/saveState, isNewer, finishImportList; ABANDONED_IMPORT_MS. Design: docs/superpowers/specs/2026-11-29-kakao-place-popup-design.md (#98).
