---
title: "Extension requests carry the website's cookie, so the bearer must win"
author: Jose
date: 2026-11-29
branch: fix/extension-bearer-over-cookie
cost: { minutes: 2, tokens: 20938 }
id: l-a57226b3
scope: repo
status: active
src: agent
touches:
  - apps/api/src/auth/session.ts
  - apps/extension/src/magomapApi.ts
---

## Watch out
- The extension's background fetches to magomap (it has host access) carry the browser's magomap cookie, for whoever is signed in to the website in that browser, which may be the other invited Kakao account. With the cookie read first, every popup request after a successful extension sign-in got 409 account_mismatch, shown as "Can't reach magomap".

## Decided
- The server takes `Authorization: Bearer` before the cookie, and the extension sends `credentials: "omit"`.

In the code: apps/api/src/auth/session.ts sessionTokenOf; apps/extension/src/magomapApi.ts timed(). Found in Workers Logs: POST /api/auth/kakao/extension 200, then GET /api/places/kakao/:key 409.
