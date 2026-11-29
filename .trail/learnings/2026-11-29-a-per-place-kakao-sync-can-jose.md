---
title: "A per-place Kakao sync can't just call the import run's merge"
author: Jose
date: 2026-11-29
branch: feat/kakao-place-popup
cost: { minutes: 52, tokens: 419875 }
id: l-54afbc98
scope: repo
status: active
src: agent
touches:
  - packages/db/src/stores/importRuns.ts
  - docs/superpowers/specs/2026-11-29-kakao-place-popup-design.md
  - apps/extension/vite.config.ts
  - apps/extension/src/kakaoFolders.ts
  - apps/extension/src/popup.ts
---

## Watch out
- The import merge is tied to a running import run. It reads the run row, writes its totals into the run, and only writes while the run is running. Anything that merges outside a full sync, like the popup's place sync, has to split it out first and keep the run path's behaviour unchanged.
- A sync that stops halfway stays "running" for 7 days, until the scheduled cleanup closes it. A check like "refuse while a sync is running" must also require recent activity, or it blocks for a week.
- Starting any import run supersedes every run of hers still running. A place sync that started a run during a full sync would kill the full sync, so it must refuse while a full sync is active.
- The worker and the popup are built in one Vite build with two entries. If the popup imports a runtime module the worker also uses, the bundler can split it into a shared chunk, and the worker stops being one self-contained file (the build test checks for no imports). Keep popup imports type-only, or move values into build-time constants.
- Only the domain's id helpers (no zod) are safe to import in the worker.

In the code: apps/extension/src/kakaoFolders.ts (+ kakaoFolders.test.ts parity test), popup.ts COLORS copy (+ equality test), vite.config.ts `define: { __MAGOMAP_ORIGIN__ }`, dist.test.ts checks (no `import`, no `console.`).

## Decided
- The place sync is a partial import run (complete = 0, only the lists holding the place, only its items) plus one removal step, not a split of the merge. Cost: it moves those lists' snapshot forward.
- The worker uses a small copy of the sync's folder-ownership rule, with a parity test against the domain adapter, instead of importing the adapter.
- The popup gets magomap's origin from a build-time constant, not by importing origins.ts.

## Watch out (cont.)
- Removals follow list snapshot times. A place sync that moved a list's snapshot forward would make a full sync whose read began earlier skip that whole list.
- Kakao Map has no known request for "which lists is this place in". Only whole-folder reads are known, so the popup reads every folder and looks the place up.

In the code: importRuns.ts decideChunk/runningRun/saveState, isNewer, finishImportList; ABANDONED_IMPORT_MS. Design: docs/superpowers/specs/2026-11-29-kakao-place-popup-design.md (#98).

## Tried and ruled out
- Importing the domain's Kakao Map adapter (or anything that reaches the domain's sync module, including the Kakao helpers) into the extension. It bundles zod into the service worker. zod's code contains console calls, so the build test "the service worker is one self-contained file that never logs" fails, and the worker grows a lot.
