---
title: "Place search must not be limited to the map's area"
author: Jose
date: 2026-12-18
branch: fix/search-whole-country
cost: { minutes: 2, tokens: 13178 }
id: l-3a115e2e
scope: repo
status: active
src: agent
touches:
  - apps/api/src/search/routes.ts
  - apps/api/test/search.test.ts
---

## Decided
Search sends the map centre to Kakao only to rank nearby places first; it sets no radius. With radius=20000 a place outside the map's 20 km found nothing (tested 2026-12-18: from Jeju, '교보문고 광화문점' gave 0 results with the radius, 5 without). Without a radius, sort=accuracy with x,y still lists nearby branches first ('스타벅스' from Jeju gave the closest Jeju branches).

## Watch out
Don't add a radius back to keyword search to make results 'more local'; it hides every new place outside the view.

In the code: apps/api/src/search/routes.ts (/search/places), apps/api/test/search.test.ts
