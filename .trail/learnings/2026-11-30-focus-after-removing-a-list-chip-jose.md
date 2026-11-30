---
title: Focus after removing a list chip waits for the list to redraw
author: Jose
date: 2026-11-30
branch: fix/web-focus-after-removing
cost: { minutes: 70, tokens: 1189291 }
id: l-b09b8d66
scope: repo
status: active
src: agent
touches:
  - apps/web/src/place/Memberships.tsx
---

## Tried and ruled out
- Moving focus one animation frame after the removal. The list redraws only when the local database (Dexie live query) reports the change, which under load (CI) comes after that frame. Focus then went to the button of the chip being removed and fell to the page when it vanished. The test "a pending add can be cancelled" failed intermittently in CI and locally for days because of this.

## Decided
- Record the target index before calling the removal, then apply focus in an effect on the memberships list. It runs only once the list has redrawn.

## Watch out
- Don't wait for the removal's promise before recording the target: the redraw can happen before the promise settles.

In the code: apps/web/src/place/Memberships.tsx focusAfterRemoving / refocusAt; test "keeps the keyboard on a remaining chip even when the list redraws after the next frame" forces the slow case with a synchronous requestAnimationFrame.
