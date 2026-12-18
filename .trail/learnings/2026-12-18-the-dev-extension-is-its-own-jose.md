---
title: "The dev extension is its own extension with its own id, so it never replaces the installed release"
author: Jose
date: 2026-12-18
branch: feat/extension-dev-id
cost: { minutes: 4, tokens: 43483 }
id: l-ff3f78d8
scope: repo
status: active
src: agent
touches:
  - apps/extension/src/extensionId.ts
  - apps/extension/vite.config.ts
  - apps/web/src/import/kakaoMap.ts
---

## Decided
build:dev writes a different public key (and the name 'magomap (dev)') into the manifest, so Chrome gives it its own id and it installs beside the release instead of over it. It builds into dist-dev/, not dist/, so rebuilding one never changes the files under the other. The web app picks the extension id by page origin: the dev id on the local dev servers, the release id elsewhere.

## Tried and ruled out
Both builds sharing one id (the earlier design): loading the dev build replaced the owner's everyday release extension.

## Watch out
The dev key has no private half (an unpacked load needs only the public key); a .crx of the dev build is not possible and not needed. Sign-in from the dev build needs its redirect in the Kakao app's Redirect URIs and in the local .dev.vars, never in production's KAKAO_EXTENSION_REDIRECT_URIS. The local-origin list in the web app duplicates the extension's DEV_ORIGINS: change both together.

In the code: apps/extension/src/extensionId.ts (DEV_EXTENSION_KEY, DEV_EXTENSION_ID = hfdbfjjkkldiepmhpbjdjnbljcgdplge), apps/extension/vite.config.ts, apps/web/src/import/kakaoMap.ts (extensionIdFor), apps/extension/src/origins.ts (DEV_ORIGINS)
