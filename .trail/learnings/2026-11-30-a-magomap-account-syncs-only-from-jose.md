---
title: A magomap account syncs only from the Kakao Map account it was first linked to
author: Jose
date: 2026-11-30
branch: fix/block-other-kakao-map
cost: { minutes: 51, tokens: 757458 }
id: l-dba61d3b
scope: repo
status: active
src: agent
touches:
  - apps/api/src/import/kakaoMapRoutes.ts
  - apps/web/src/screens/KakaoMapSyncSection.tsx
---

## Decided
- Once a magomap account is linked to a Kakao Map account, a sync from any other Kakao Map account is refused (409 kakao_account_mismatch), even with confirmAccount. Only the first link takes a confirmation. The website's mismatch dialog has no "switch" button any more.

## Tried and ruled out
- Allowing a confirmed switch. The owner's browser stayed signed in to his wife's magomap account for days. His Kakao Map was confirmed into her account (Nov 22), then her own Kakao Map switched it back (Nov 28). That left her default list with his places marked "Removed from Kakao", owned by his Kakao Map, so she only "followed" her own 기본 그룹.

## Watch out
- Kakao Map account ids (kakao_map_user_id) are not Kakao login ids, so the server can't compare them directly. The link made at first sync is the only tie.
- A wrong first link has no undo yet (there's no unlink): it needs a data fix.

In the code: apps/api/src/import/kakaoMapRoutes.ts checkAccount; apps/web/src/screens/KakaoMapSyncSection.tsx (mismatch dialog).
