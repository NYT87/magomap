---
title: "Kakao's own place icons can't be clicked through the map SDK, so a tap looks the place up nearby"
author: Jose
date: 2026-12-18
branch: feat/tap-map-place
cost: { minutes: 25, tokens: 116030 }
id: l-fdf0ae16
scope: repo
status: active
src: agent
touches:
  - apps/api/src/search/nearby.ts
  - apps/web/src/map/kakaoAdapter.ts
  - apps/web/src/map/useTapToOpen.ts
  - apps/web/src/map/MapContextMenu.tsx
---

## Decided
A tap on Kakao's place icons opens the nearest place found by the official Local category search around the tap (radius about one icon at the zoom, 10–50 m), not the exact icon.
A map tap is ignored while the long-press/right-click menu is open and for 400 ms after it closes; the menu opening also drops any lookup still in flight. Taps below zoom 16 (Kakao level > 4) send no lookup: one icon is then wider than the server's 50 m cap, so the nearest place could be one she can't see, and each lookup costs six against the per-user search limit.

## Tried and ruled out
- Reading which icon was tapped: the icons are drawn into Kakao's map images; the public Kakao Maps JS SDK has no event or API for them.
- Kakao's own site's internal services (map.kakao.com app.js, e.g. tilesrch.map.kakao.com): undocumented, likely outside the API terms, and they change without notice (the place panel changed on 2026-12-16).
- Drawing our own clickable markers for Kakao's places in view: many lookups per pan, and it duplicates icons already drawn.

## Watch out
The lookup covers six category groups only (FD6, CE7, MT1, CS2, AT4, AD5): hospital, bank or parking icons find nothing. Each lookup is six Kakao calls against the per-user search limit. Her marker overlays must be CustomOverlay clickable: true, or a marker tap also reaches the map's click.

In the code: apps/api/src/search/nearby.ts, apps/web/src/map/kakaoAdapter.ts, docs/superpowers/specs/2026-12-18-tap-map-place-design.md
On desktop the menu's popover closes on pointerdown (capture phase), so by the time Kakao's map click fires the menu state is already closed: a guard that only reads 'is the menu open' lets the closing click open a place. A click held longer than 400 ms before release still slips through.
A late lookup answer must be dropped when she navigated since the tap (compare the location at tap time), on unmount/adapter swap, and on a newer tap.

In the code: apps/web/src/map/useTapToOpen.ts (TAP_MIN_ZOOM, the 400 ms window), apps/web/src/map/MapContextMenu.tsx (Popover pointerdown close)
