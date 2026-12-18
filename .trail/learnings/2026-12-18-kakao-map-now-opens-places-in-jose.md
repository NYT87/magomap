---
title: "Kakao map now opens places in a side panel, not a tooltip"
author: Jose
date: 2026-12-18
branch: main
cost: { minutes: 1, tokens: 1025 }
id: l-5d2d539e
scope: repo
status: active
src: agent
touches:
  - apps/extension/src/selectedPlace.ts
  - apps/extension/src/background.ts
---

Kakao's PC map deploy of 2026-12-16 (app.js 20261216162530) dropped the place tooltip with an a.name link to place.map.kakao.com. A clicked place opens in #placePanel, an iframe #placePanel.frame navigated by contentWindow.location.replace (its src attribute stays empty), and the map's own URL becomes /place/<id> while it is open (body gets place-panel-hidden when minimised; close() resets the URL to /). The extension reads the id from location.pathname and the name from the panel frame's document.title (executeScript allFrames; host permission on place.map.kakao.com already covers it). How to check the next layout change: download the map page's app.js (its URL is in map.kakao.com's HTML) and grep the templates for head_tooltip, placePanel, DAUM_PLACE.
