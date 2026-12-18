# Tap a Place on the Kakao Map Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One tap on the Kakao map opens the nearest Kakao place under the finger (her page if saved, else the preview with "add to list").

**Architecture:** The Kakao adapter reports a plain map click as a tap. MapView asks the existing nearby route for places within about one icon of the tap (a new, bounded `radius` parameter) and opens the nearest one through the same helper the long-press menu uses.

**Tech Stack:** Hono on Cloudflare Workers (apps/api), React + wouter + Dexie (apps/web), Kakao Maps JS SDK, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-18-tap-map-place-design.md`

## Global Constraints

- Kakao map only; the Leaflet (OpenStreetMap) adapter never reports a tap.
- Nearby radius: optional, bounded on the server to 10–50 m; without it, 50 m (the menu is unchanged).
- Each lookup still charges six against the per-user `SEARCH_LIMITER`.
- Tap failures (offline, rate limit, Kakao down, nothing found) are silent: no message, no request when offline.
- Long-press, right-click and her marker taps behave exactly as today.
- Spacing stays in the app's pixel scale (no new CSS is expected; if any, follow `.trail/learnings/2026-12-01-the-web-app-s-spacing-stays-jose.md`).

## Review Focus

1. A tap on her own marker: must open only her place, never also look up the map (Task 3 test: markers are `clickable` overlays).
2. Two quick taps: the first tap's late answer must not open after the second (Task 4 test).
3. A long-press then lift: must not also fire a tap (existing `watchLongPress` cancels the click; Task 3 test pins that `click` alone is the tap source).
4. A radius like `abc`, `0` or `5000`: 400 for non-numbers, clamped otherwise (Task 1 tests).
5. Tapping while the long-press menu is open: the tap's answer must not navigate away under the menu (Task 4 test).

---

### Task 1: Nearby route takes a bounded radius

**Files:**
- Modify: `apps/api/src/search/nearby.ts`, `apps/api/src/search/routes.ts`
- Test: `apps/api/test/search.test.ts` (in `describe("nearby places")`)

**Interfaces:**
- Produces: `GET /api/search/nearby?lat&lng[&radius]`; `parseNearbyRadius(raw: string | undefined): number | null` (undefined → `NEARBY_RADIUS_M`; non-finite → null; else `Math.round` clamped to `[NEARBY_MIN_RADIUS_M, NEARBY_RADIUS_M]`); `NEARBY_MIN_RADIUS_M = 10`; `findNearby(apiKey, secret, point, now, radiusM = NEARBY_RADIUS_M)`.

- [ ] **Step 1: Write the failing tests**

```ts
it("asks Kakao with the radius given, kept within 10–50 m", async () => {
  // stub fetch as the other nearby tests do, collecting asked URLs
  await call("/api/search/nearby?lat=33.46&lng=126.31&radius=20", { headers: { cookie } });
  expect(asked.every((u) => u.searchParams.get("radius") === "20")).toBe(true);
  await call("/api/search/nearby?lat=33.46&lng=126.31&radius=3", { headers: { cookie } });   // → "10"
  await call("/api/search/nearby?lat=33.46&lng=126.31&radius=5000", { headers: { cookie } }); // → "50"
});
it("refuses a radius that isn't a number", async () => {
  const res = await call("/api/search/nearby?lat=33.46&lng=126.31&radius=abc", { headers: { cookie } });
  expect(res.status).toBe(400);
});
```
The existing test at line ~226 (`radius` is `"50"` without the parameter) must keep passing.

- [ ] **Step 2: Run and see them fail** — `cd apps/api && npx vitest run test/search.test.ts` → the two new tests fail.
- [ ] **Step 3: Implement** `parseNearbyRadius` and the `radiusM` parameter; the route returns `{ error: "invalid" }, 400` when it is null.
- [ ] **Step 4: Run** the same command → all pass; `npx tsc --noEmit -p apps/api` clean.
- [ ] **Step 5: Commit** — `feat(search): nearby lookup takes a radius of 10–50 m`

### Task 2: Shared "open a found place" and the tap radius

**Files:**
- Create: `apps/web/src/map/openFound.ts`, `apps/web/src/map/openFound.test.ts`
- Modify: `apps/web/src/map/nearby.ts`, `apps/web/src/map/MapContextMenu.tsx` (its `openPlace` calls the helper)

**Interfaces:**
- Produces:
  - `fetchNearby(point: LatLng, radiusM?: number): Promise<NearbyResult[]>` (adds `&radius=` only when given).
  - `tapRadiusM(lat: number, zoom: number): number` = 16 px × metres-per-pixel (`156543.03 × cos(lat) / 2^zoom`, Leaflet-style zoom), rounded, clamped to 10–50.
  - `openFoundPlace(row: NearbyResult, saved: boolean, navigate: (to: string, o?: { replace?: boolean }) => void, location: string): void` — not saved: `setPreview(row)` then `/places/preview`; saved: `/places/<encoded placeRowId>`; `replace: switchesPlace(location)`.

- [ ] **Step 1: Write the failing tests** in `openFound.test.ts`:
  - `tapRadiusM(37.5, 19)` → `10` (clamped up); `tapRadiusM(37.5, 16)` → `30`; `tapRadiusM(37.5, 12)` → `50` (clamped down).
  - `openFoundPlace` with `saved=false` stores the preview (`readPreview()` returns the row) and navigates to `/places/preview`; with `saved=true` navigates to `/places/${encodeURIComponent(placeRowId("kakao", "123"))}` and does not touch the preview; from `/places/x` it passes `replace: true`.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run src/map/openFound.test.ts` → fails (module missing).
- [ ] **Step 3: Implement** both functions and the `fetchNearby` parameter; replace the body of the menu's `openPlace` with `openFoundPlace(row, saved, navigate, location); onClose();`.
- [ ] **Step 4: Run** the new test plus `src/map/MapContextMenu.test.tsx` → all pass.
- [ ] **Step 5: Commit** — `refactor(map): share opening a found place; add the tap radius`

### Task 3: The Kakao adapter reports taps

**Files:**
- Modify: `apps/web/src/map/MapAdapter.ts`, `apps/web/src/map/kakaoAdapter.ts`, `apps/web/src/map/leafletAdapter.ts`
- Test: `apps/web/src/map/kakaoAdapter.test.ts`, `apps/web/src/map/leafletAdapter.test.ts`

**Interfaces:**
- Produces: on `MapAdapter`, `onTap(cb: (point: LatLng) => void): void` — "A plain click or tap on the map itself (not a marker, a pan, a pinch or a long-press). The Leaflet map never calls it."

- [ ] **Step 1: Write the failing tests**
  - Kakao: following "reports Kakao's right-click…", a `click` listener exists after mount; calling it with `{ latLng: new LatLng(37.4, 127.1), point: new Point(30, 40) }` gives `[{ lat: 37.4, lng: 127.1 }]` to `onTap`.
  - Kakao: every `CustomOverlay` built by `setMarkers` is passed `clickable: true` (so a marker click never reaches the map's `click`).
  - Leaflet: `onTap` is accepted and a map click calls nothing.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run src/map/kakaoAdapter.test.ts src/map/leafletAdapter.test.ts` → fail.
- [ ] **Step 3: Implement** — Kakao: `k.event.addListener(map, "click", …)` (extend the SDK typing's `addListener` overload to `"click"`), `clickable: true` on marker overlays; Leaflet: a no-op `onTap`.
- [ ] **Step 4: Run** the same → pass; `npx tsc --noEmit -p apps/web` clean (any other `MapAdapter` stubs in tests get `onTap() {}`).
- [ ] **Step 5: Commit** — `feat(map): the Kakao map reports a plain tap`

### Task 4: A tap opens the nearest place

**Files:**
- Create: `apps/web/src/map/useTapToOpen.ts`, `apps/web/src/map/useTapToOpen.test.tsx`
- Modify: `apps/web/src/map/MapView.tsx` (one call: `useTapToOpen(adapter, press !== null)`)

**Interfaces:**
- Consumes: `onTap` (Task 3), `fetchNearby`, `tapRadiusM`, `openFoundPlace` (Task 2), `placeStatesOf` (`data/placeState.ts`), `placeRowId`.
- Produces: `useTapToOpen(adapter: MapAdapter | null, menuOpen: boolean): void`.

- [ ] **Step 1: Write the failing tests** (render a tiny component using the hook with a fake adapter whose `onTap` stores the callback; mock `./nearby`, `../data/placeState`, wouter's `useLocation`):
  - A tap at `{lat: 33.46, lng: 126.31}` with `getZoom() = 16` calls `fetchNearby(point, tapRadiusM(33.46, 16))`; the first row unsaved → preview + `/places/preview`.
  - First row saved → `/places/<id>`.
  - No rows, or `fetchNearby` rejects → no navigation, nothing thrown.
  - `navigator.onLine = false` → `fetchNearby` not called.
  - Two taps, the first answer resolving after the second → only the second navigates.
  - A tap whose answer arrives while `menuOpen` is true → no navigation.
- [ ] **Step 2: Run** `cd apps/web && npx vitest run src/map/useTapToOpen.test.tsx` → fails.
- [ ] **Step 3: Implement** the hook: a sequence ref drops stale answers; `menuOpen` read through a ref at answer time; `adapter.provider === "kakao"` only.
- [ ] **Step 4: Run** the test and `pnpm --filter @magomap/web test` → pass; `pnpm typecheck` and `pnpm check` clean.
- [ ] **Step 5: Commit** — `feat(map): one tap on a Kakao place opens it`

### Task 5: Check it in the real app

- [ ] Run the API locally (`pnpm --filter @magomap/api exec wrangler dev --env d1`) with the web build served, Kakao key set; on the map, tap a café icon → its preview opens with "add to list"; tap her marker → her place only; long-press → the menu; pan/pinch → nothing opens. Screenshot phone and desktop layouts for the UI reviewer.
- [ ] Open the PR (`feat(map): tap a Kakao place to open it`), with the spec and plan linked.
