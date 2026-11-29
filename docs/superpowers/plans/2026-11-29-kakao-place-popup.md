# Kakao Place Popup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Every task follows `docs/superpowers/build-process.md` (builder → gate → reviewers → definition of done).

**Goal:** The magomap extension's toolbar popup shows the place selected on `map.kakao.com`: its Kakao lists and notes (editable in her own lists), its magomap links and diary notes (she can add more), and keeps magomap in step after every Kakao edit through a one-place sync.

**Architecture:** The extension signs in with Kakao Login (`chrome.identity`) and gets an ordinary magomap session as a bearer token. The popup asks the background worker for everything. The background reads all folders in the active Kakao tab (cached), runs Kakao edits as jobs that end in a place sync, and calls magomap's API. The place sync on the server is a small **partial import run** (only the lists holding the place, only its items) through the existing run code, plus one removal statement for lists that lost it.

**Tech Stack:** Chrome MV3 (`chrome.identity`, `chrome.storage`, `chrome.scripting`, `chrome.i18n`), TypeScript, Vite, Vitest (+ jsdom for the popup), Hono on Cloudflare Workers, Kysely (D1/SQLite and Postgres), zod.

**Spec:** `docs/superpowers/specs/2026-11-29-kakao-place-popup-design.md`

## Global Constraints

- Desktop Chrome/Brave only. The extension id stays `eccgkehfioodkgllihgbgkgfcifmghif`. Release and dev builds share it.
- Kakao is read first. A slow or failed magomap call never holds back the Kakao part.
- Kakao changed but magomap didn't → a **warning** ("Saved in Kakao Map. magomap isn't up to date yet." / "카카오맵에 저장했어요. magomap은 아직 반영되지 않았어요.") with "Sync this place" / "이 장소 동기화", never an error and never silent.
- Edits only in lists she owns. Ownership uses her bound account's id **or alias** (`map_user_id`), never Kakao's `subscribe` flag alone.
- The session token lives in `chrome.storage.local` and is used only by the background worker. It never goes to a Kakao tab, page script or log. Nothing read from Kakao is logged.
- Untrusted text (list names, notes, links, diary notes) is set with `textContent`. Link `href`s only for `http:`/`https:` URLs.
- Every popup string in `_locales/ko/messages.json` and `_locales/en/messages.json`. Both themes (`prefers-color-scheme`), the colours and type from `docs/brand-guidelines.md`.
- DB code works on SQLite/D1 and Postgres. Existing import-run tests stay green **unchanged**.
- Every API route the extension calls requires `requireUser` (`x-magomap-user` must match the session's user).
- Check official docs first (build-process.md) for `chrome.identity.launchWebAuthFlow`, `chrome.storage`, `chrome.action` popups, `chrome.i18n`, and Kakao Login REST. Put the URLs in the commit body.

## Review Focus

1. **A full sync running when a place sync arrives.** `startImportRun` supersedes every running run, so a place sync must never start while a full Kakao Map sync is active (last 10 minutes). Test in Task 2.
2. **The place in two of her lists plus a followed list, then removed from one.** Only that list's membership of that place is marked removed. Other places in the list, the followed list and pending adds (`kakao_adds`) are untouched. Test in Task 2.
3. **Two Kakao tabs, different accounts, or the active tab isn't Kakao Map.** The lookup, read and writes all use the popup's active tab id. A non-Kakao tab shows "No place selected" and reads nothing. Tests in Tasks 4 and 5.
4. **The popup closes mid-edit.** The job finishes in the background. A failed place sync leaves a pending mark and a badge, and the next popup open retries it. Tests in Task 4.
5. **The token expires or is revoked** ("Sign out everywhere"). magomap answers 401, the extension drops the token and shows "Sign in with Kakao". The Kakao part still works. Tests in Tasks 4 and 5.

---

### Task 0: Find the selected-place signal (owner + builder)

**Files:**
- Modify: `docs/kakao-map-access.md` (new section "8. The selected place")

- [ ] **Step 1:** With the owner on today's `map.kakao.com`, open a place from search, from a pin, and from a favourites list. Each time, record what identifies the open place: the URL (for example an `itemId` parameter), the place card's markup, and its link to `place.map.kakao.com/<key>`. Also record whether title, address and coordinates are readable.
- [ ] **Step 2:** Pick the signal that holds in all three cases. Write it down in section 8 with the exact selector or URL pattern and an example key (not her data).
- [ ] **Step 3:** **Gate:** if no signal holds in all three cases, stop and ask the owner before Task 4. Tasks 1–3 don't depend on this and may proceed.
- [ ] **Step 4:** Commit `docs: how Kakao Map shows the selected place`.

### Task 1: Bearer sessions and extension sign-in

**Files:**
- Modify: `apps/api/src/auth/session.ts`, `apps/api/src/auth/kakao.ts`, `apps/api/src/auth/routes.ts`, `apps/api/src/env.ts`, `apps/api/wrangler.toml`, `apps/api/.dev.vars.example`, `apps/api/test/env.d.ts` (and the test bindings in the vitest config)
- Test: `apps/api/test/extensionAuth.test.ts`

**Interfaces:**
- Produces:
  - `POST /api/auth/kakao/extension`, body `{ code: string (1..2000), redirectUri: string (1..500) }`, answers `200 { token: string, expiresAt: number, userId: string }`. Errors: `400 { error: "invalid" }` (bad body, or `redirectUri` not in the allowlist), `403 { error: "not_invited" }`, `502 { error: "kakao_unavailable" }`.
  - `Env.KAKAO_EXTENSION_REDIRECT_URIS: string` (comma-separated; test value `https://eccgkehfioodkgllihgbgkgfcifmghif.chromiumapp.org/kakao`).
  - `kakaoUserFromCode(env, code, redirectUri = env.KAKAO_REDIRECT_URI)`.
  - Session middleware: `Authorization: Bearer <token>` is accepted when no cookie is present. A slid expiry is sent back as response header `x-magomap-session-expires: <ms>`, never as a cookie, for bearer requests.
  - `POST /api/auth/logout` with a bearer deletes that session.
  - `GET /api/config` also returns `kakaoRestKey: string | null` (the public `client_id`, never the secret), so the extension can build Kakao's authorize URL. `PublicConfig` in `packages/domain` gains the field.

- [ ] **Step 1: Write the failing tests** in `extensionAuth.test.ts`, mocking Kakao as `auth.test.ts` does (`mockKakao`):
  - `signs in an allowlisted Kakao user and returns a session token`: post `{ code: "good-code", redirectUri: <test URI> }`. Expect 200, a non-empty `token`, `userId`, and **no** `set-cookie`. Assert that Kakao's token request received `redirect_uri` equal to the test URI.
  - `refuses a redirect URI not in the allowlist`: `redirectUri: "https://evil.example/cb"` → 400 `invalid`, and Kakao is never called.
  - `refuses someone not on the allowlist`: → 403 `not_invited`, and no user is created.
  - `the bearer token opens requireUser routes like the cookie`: `GET /api/sync/pull` with `authorization: Bearer <token>` and `x-magomap-user: <userId>` → 200. With a wrong `x-magomap-user` → 409 `account_mismatch`. With no token → 401.
  - `logout with a bearer ends that session`: after `POST /api/auth/logout` with the bearer, the same pull → 401.
  - `the extension's sign-in finds the same user as the web sign-in`: web callback sign-in, then extension sign-in with the same Kakao id → same `userId`.
  - `config exposes the REST key and not the secret`.
- [ ] **Step 2:** Run `pnpm --filter @magomap/api test extensionAuth`. Expected: FAIL (route 404).
- [ ] **Step 3: Implement.** Reuse `signIn`'s user lookup (split it into `sessionFor(c, kakaoUserId): Promise<{ token, expiresAt, userId }>`, used by both the callback and the new route). Add the `redirectUri` parameter to `kakaoUserFromCode`. In `session()`, read the cookie first, then the bearer. Logout reads either.
- [ ] **Step 4:** Run the API tests (all). Expected: PASS, with `auth.test.ts` unchanged.
- [ ] **Step 5:** Commit `feat(api): the extension signs in with Kakao and uses a bearer session`.

### Task 2: Place sync

**Files:**
- Modify: `packages/db/src/stores/importRuns.ts` (export `activeFullRun`, add `removePlaceFromLists`, `latestImportRun` skips partial `kakao_map` runs), `apps/api/src/import/kakaoMapRoutes.ts`
- Test: `packages/db/src/stores/placeSync.test.ts`, `apps/api/test/kakaoMapPlace.test.ts`

**Interfaces:**
- Produces:
  - `activeFullRun(db: Db, userId: string, now: number): Promise<boolean>`: true when a run of hers has `status = 'running'`, `complete = 1` and `started_at > now - FULL_RUN_ACTIVE_MS`, where `FULL_RUN_ACTIVE_MS = 10 * 60 * 1000`.
  - `removePlaceFromLists(db: Db, userId: string, o: { placeId: string; listIds: string[]; keepItemIds: string[]; snapshotAt: number }, now: number): Promise<number>`: marks `removed_at_provider = now`, `provider_snapshot_at = snapshotAt` and a new `seq` on `list_items` where `place_id = placeId`, `list_id IN listIds`, `id NOT IN keepItemIds`, `removed_at_provider IS NULL`, and `provider_snapshot_at IS NULL OR < snapshotAt`. Only lists where she holds the `owner` or `follower` role (`user_lists`, not removed). Returns how many were marked.
  - `POST /api/import/kakao-map/place`, body `{ key: string (/^[1-9]\d{0,14}$/), folders: unknown[] (≤2000), favorites: Record<string, unknown[]> (folder id → this place's raw favourites, ≤ 20 per folder), covered: number[] (folder ids read in full), readAgeMs?: number (0..3_600_000) }`. Answers `200 { placeId: string | null, removed: number }`. Errors: as `/import/kakao-map/runs` (`not_allowed`, `kakao_signed_out`, `kakao_account_unclear`, the account 409s; no confirmation is accepted here, so an unbound account gets `kakao_account_unconfirmed`), `409 { error: "busy" }` when `activeFullRun`, `400 invalid` when a favourite's `key` isn't `key` or its folder isn't in `folders`.

- [ ] **Step 1: Write the failing store tests** (`placeSync.test.ts`, both dialects as the other store tests do, seeded through `startImportRun`/`importListChunk`/`finishImportList`/`completeImportRun`):
  - `activeFullRun is true for a running complete run started 5 minutes ago, false at 11 minutes, false for a partial run`.
  - `removePlaceFromLists marks only that place's membership in the given lists`: seed lists A and B, each holding places P and Q. Remove P from A → A/P removed, A/Q, B/P and B/Q untouched, return 1.
  - `removePlaceFromLists leaves a newer membership and pending adds alone`: an A/P membership with `provider_snapshot_at` greater than `snapshotAt` stays. A `kakao_adds` row for P stays.
  - `latestImportRun ignores a partial kakao_map run`: complete full run, then a partial run → `latestImportRun` returns the full run.
- [ ] **Step 2:** Run `pnpm --filter @magomap/db test placeSync`. Expected: FAIL.
- [ ] **Step 3:** Implement the three store changes. `latestImportRun` adds `NOT (source = 'kakao_map' AND complete = 0)`.
- [ ] **Step 4: Write the failing route tests** (`kakaoMapPlace.test.ts`, reusing `kakaoMapImport.test.ts`'s folder/favourite builders and bound-account setup):
  - `imports a place magomap doesn't have`: favourites of key K in her own folder F1 → 200, `placeId = "p_kakao_K"`, the place, `list_items` row and `user_places` row exist.
  - `updates the note of a place already synced`: full sync with note "a", then place sync with memo "b" → the item's `provider_note = "b"`.
  - `removes the place from a covered list that no longer has it`: full sync with K in F1 and F2, place sync with K only in F1 and `covered: [F1, F2]` → F2's membership removed, F1 kept, F2's other places untouched, `removed: 1`.
  - `never removes from an uncovered list`: the same with `covered: [F1]` → F2 kept.
  - `refuses with busy while a full sync is running`: start a full run (no finish) → 409 `busy`, and the full run is still `running`.
  - `refuses an account that isn't bound` → 409 `kakao_account_unconfirmed`, and nothing is written.
  - `the full sync's last-run status is unchanged by a place sync`: `GET /api/import/runs/latest` still shows the full run.
- [ ] **Step 5:** Run them. Expected: FAIL (404).
- [ ] **Step 6: Implement the route.**
  1. `uploader`.
  2. Parse the body.
  3. `kakaoMapListsToImport({ folders, counts }, loginId)`, where `counts` is one entry per folder in `favorites` (`itemCount` = its length). Map signed-out and account-unclear errors as the start route does.
  4. `checkAccount(c, account, alias, undefined, now)`.
  5. Refuse 409 `busy` if `activeFullRun`.
  6. `startImportRun` with `complete: false`, `subscriptionKnown: true`, `importedAt = now - readAgeMs`, and `lists` = the read's lists whose folder is in `favorites` (with `ownerIdsOf` and `accessOnly` exactly as the start route).
  7. For each list: `importListChunk(…, 0, kakaoMapItemsToImport(folderId, 0, favs))` with the same `importItemsChunkSchema` check and duplicate-id check, then `finishImportList`. Then `completeImportRun`.
  8. `removePlaceFromLists` with `listIds` = the covered folders' list row ids, `keepItemIds` = the imported item ids, and `snapshotAt` = the run's snapshot.
  9. Answer the place id (`null` if no favourite had the key).
- [ ] **Step 7:** Run the db and api tests (all). Expected: PASS, with existing import tests unchanged.
- [ ] **Step 8:** Add to the spec's "Implementation notes": "The place sync is a partial import run (complete = 0) through the existing run code, plus `removePlaceFromLists`. Unlike the design's first draft, it does move the touched lists' snapshot forward (the run code always does). An older full sync whose read began before it then skips those lists' memberships until the next sync. Accepted, because it reuses the merge unchanged, and a full sync is refused-against for 10 minutes either way."
- [ ] **Step 9:** Commit `feat(api): sync one Kakao place to magomap`.

### Task 3: A place's links and diary notes

**Files:**
- Create: `apps/api/src/places/routes.ts`, `packages/db/src/stores/placeNotes.ts`
- Modify: `apps/api/src/index.ts`
- Test: `apps/api/test/placeRead.test.ts`

**Interfaces:**
- Produces: `GET /api/places/kakao/:key` → `200 { placeId: string | null, links: { id, url, title, createdAt }[], visitNotes: { id, body, visitedOn, createdAt }[] }`, newest first, her rows only, not deleted, notes with `origin = 'user'` only. Invalid key → 400. `placeNotesOf(db, userId, placeId)` in the store.

- [ ] **Step 1: Write the failing tests:** her link and her note come back. Another user's link and note on the same place don't. A deleted link doesn't. An imported note (`origin = 'import'`) doesn't. An unknown place gives `placeId: null` and empty arrays. A bad key (`"0"`, `"abc"`) gives 400. No session gives 401.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement with `placeId = "p_kakao_" + key` (the existing `placeRowId("kakao", key)`). The place exists when a `places` row exists.
- [ ] **Step 4:** Run the API tests. Expected: PASS.
- [ ] **Step 5:** Commit `feat(api): read a Kakao place's links and diary notes`.

### Task 4: Extension background — sign-in, tab-scoped read, edits, place sync

**Files:**
- Create: `apps/extension/src/magomapApi.ts`, `apps/extension/src/selectedPlace.ts` (the in-page function from Task 0), `apps/extension/src/popupJobs.ts`
- Modify: `apps/extension/src/background.ts`, `apps/extension/src/writeList.ts` (new `remove` op), `apps/extension/manifest.json`, `apps/extension/vite.config.ts`, `apps/extension/src/origins.ts`
- Test: `apps/extension/src/magomapApi.test.ts`, `apps/extension/src/popupJobs.test.ts`, `apps/extension/src/writeList.test.ts`, `apps/extension/src/background.test.ts`

**Interfaces:**
- Consumes: Task 1's sign-in route and bearer; Task 2's place route; Task 3's read route; Task 0's signal.
- Produces (internal messages: popup → background through `chrome.runtime.sendMessage`, answered only when `sender.id === chrome.runtime.id` and `sender.url` is the popup page):
  - `{ type: "popup.state", tabId }` → `{ signedIn: boolean, place: { key, title } | null, kakao: PlaceKakao | { error: ReadError } | null, pending: boolean }`, where `PlaceKakao = { readAt: number, lists: { folderId, name, color, own: boolean, seq, memo }[], candidates: { folderId, name }[] }` (`candidates` = her own lists that don't hold it; empty when the place is in none of her lists, because an add copies `display1`, `display2`, `x`, `y` from one of the place's existing favourites, and Kakao's own star saves a new one). `null` when the tab isn't Kakao Map or nothing is selected.
  - `{ type: "popup.magomap", key }` → `{ ok: true, placeId, links, visitNotes } | { ok: false, error: "signed_out" | "unavailable" }`.
  - `{ type: "popup.signIn" }` / `{ type: "popup.signOut" }` → `{ ok: true } | { ok: false, error: "not_invited" | "cancelled" | "unavailable" }`.
  - `{ type: "popup.edit", tabId, key, edit: { op: "note", folderId, seq, note, expected } | { op: "add", folderId } | { op: "remove", folderId, seq } }` → `{ ok: true, synced: boolean } | { ok: false, error: WriteError | "not_owner" | "invalid" | "busy" | "signed_out" | "kakao_account_mismatch" | "kakao_account_unconfirmed" }` (`synced: false` = the warning).
  - `{ type: "popup.syncPlace", tabId, key }` → `{ ok: true, synced: boolean }`.
  - `{ type: "popup.addLink", key, url, title? }`, `{ type: "popup.addNote", key, body, visitedOn? }` → `{ ok: true } | { ok: false, error: "signed_out" | "invalid" | "not_in_magomap" | "unavailable" }`.
  - Storage keys: `chrome.storage.local`: `session` (`{ token, expiresAt, userId }`), `pending` (`string[]` of keys). `chrome.storage.session`: `read:<tabId>` (`{ readAt, account, start, favorites }`), `draft:<key>:<field>`.
  - `WriteRequest` gains `{ op: "remove"; folderId: number; key: string; seq: number }`: `POST /favorite/remove { seqs: [seq] }` after checking that the favourite with that `seq` and key is in the folder, then reads back to verify it's gone. `not_found` if it isn't there.

- [ ] **Step 1: Write the failing tests**, using the existing `ExtensionApi` stub style:
  - `writeList.test.ts`: `remove sends the favourite's seq and verifies it is gone`; `remove refuses a seq whose key differs` (`not_found`, nothing sent).
  - `magomapApi.test.ts`:
    - `signs in through launchWebAuthFlow and stores the session`: the stubbed flow returns `<redirect>?code=c&state=<same>`, the API answers a token, and `session` is stored.
    - `refuses a returned state that differs` (`unavailable`, nothing stored).
    - `a 401 drops the stored session and answers signed_out`.
    - Requests carry `authorization: Bearer` and `x-magomap-user`.
    - A slid expiry header updates `expiresAt`.
  - `popupJobs.test.ts`:
    - `state reads the active tab only`: two Kakao tabs, and only the given `tabId` is injected.
    - `state on a non-Kakao tab is null and reads nothing`.
    - `own is decided by the bound account's id or alias, not subscribe`: a folder with `subscribe: 1` whose `map_user_id` is her alias counts as own.
    - `the read is cached per tab and reused`.
    - `note edit: pre-check, write, record, re-read, place sync, in that order`: assert the call order. When the item isn't in magomap (pre-check 404), place sync runs first.
    - `an edit on a followed list is refused not_owner before anything is sent`.
    - `every edit first checks the tab's account with POST /api/import/kakao-map/account (the cached folders); a 409 mismatch answers kakao_account_mismatch and nothing is written to Kakao`. Signed out of magomap → `signed_out`, nothing written (an edit needs magomap to follow).
    - `a failed place sync after a Kakao write answers synced:false, adds the key to pending and sets the badge`.
    - `the next state for a pending key retries the sync and clears pending on success`.
    - `the place sync payload has only this key's favourites and every folder the read covered`.
    - `addLink pushes a links mutation with a new uuid, the place id and clientUpdatedAt`. `addNote` does the same for `visit_notes` with `origin: "user"`, `editedByUser: false`.
    - `addNote for a place not in magomap but in one of her lists runs a place sync first`; with no list → `not_in_magomap`.
  - `background.test.ts`: `internal messages from anything but the popup get no answer`; `the toolbar click no longer opens a tab` (the popup replaces it); existing external-message tests unchanged.
- [ ] **Step 2:** Run `pnpm --filter @magomap/extension test`. Expected: the new tests FAIL.
- [ ] **Step 3: Implement.**
  - `magomapApi.ts`: `signIn()`, `signOut()`, `apiFetch(path, init)`. The redirect URI is `chrome.identity.getRedirectURL("kakao")`. The authorize URL uses `kakaoRestKey` from `GET /api/config` (Task 1).
  - `popupJobs.ts`: the handlers above, taking an injected `ExtensionApi` + `fetch` like `install`.
  - `background.ts`: install the internal listener next to the external one, and remove the `onClicked` handler. Don't use the "most recently used tab" helper: inject into `tabId` only.
  - Manifest: `action.default_popup: "popup.html"`, `permissions: ["scripting", "identity", "storage"]`, `host_permissions` add the magomap origins from `origins.ts` (dev build adds localhost through `vite.config.ts`, as `externally_connectable` does). Bump `version` to `0.2.0` (manifest and package.json).
- [ ] **Step 4:** Run the extension tests, typecheck and build. Expected: PASS. Run `dist.test.ts` too (update its expectations for the new manifest fields only).
- [ ] **Step 5:** Commit `feat(extension): popup jobs: sign-in, active-tab read, Kakao edits with place sync`.

### Task 5: The popup

**Files:**
- Create: `apps/extension/popup.html`, `apps/extension/src/popup.ts`, `apps/extension/src/popup.css`, `apps/extension/_locales/ko/messages.json`, `apps/extension/_locales/en/messages.json`
- Modify: `apps/extension/vite.config.ts` (second input `popup.html`; copy `_locales`), `apps/extension/manifest.json` (`default_locale: "ko"`, `name`/`description` via `__MSG_…__`), `apps/extension/package.json` (devDependency `jsdom`, already in the workspace lockfile), `apps/extension/README.md`
- Test: `apps/extension/src/popup.test.ts` (`// @vitest-environment jsdom`)

**Interfaces:**
- Consumes: Task 4's messages only. The popup never calls magomap or Kakao itself.

- [ ] **Step 1: Write the failing tests** (stub `chrome.runtime.sendMessage`, `chrome.i18n.getMessage`, `chrome.tabs.query`, `chrome.storage.session`):
  - `signed out shows Sign in with Kakao and the Kakao part still shows the place`.
  - `no place selected shows the no-place message only`.
  - `shows each list with colour, name and note; followed lists have no edit controls`.
  - `the magomap part shows links and notes when they arrive, and a loading line before`.
  - `magomap unavailable keeps the Kakao part and says magomap can't be reached`.
  - `a note edit sends popup.edit with the expected note and shows the warning with Sync this place when synced is false`.
  - `a typed note survives closing: the draft is stored and restored for the same place`.
  - `link and note text render as text`: a note `<img src=x onerror=alert(1)>` creates no element. A `javascript:` link gets no `href`.
  - `every message key used exists in both ko and en`: read both JSON files, and assert the key sets are equal and cover `popup.ts`'s keys.
  - `buttons have accessible names and the status line is aria-live=polite`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3: Implement** with plain DOM and the brand's colour and type tokens (light and dark), at a 360 px wide layout.
  - **Order:** place title; Kakao lists (colour dot, name, note, Edit/Remove for own); "Add to list" select of candidates; magomap section (links, diary notes, "Add link", "Add note"); "Open in magomap" (`<origin>/places/p_kakao_<key>`, or the app's place route if different); "Refresh"; sign-in/out.
  - **Strings** (ko / en):
    - `noPlace`: "선택한 장소가 없어요" / "No place selected"
    - `signIn`: "카카오로 로그인" / "Sign in with Kakao"
    - `syncWarning` / `syncPlace`: as in Global Constraints
    - `followed`: "팔로우한 리스트" / "Followed list"
    - `magomapUnavailable`: "magomap에 연결할 수 없어요" / "Can't reach magomap"
    - `notInList`: "먼저 리스트에 추가하세요" / "Add it to one of your lists first"
    - `notInvited`: "초대되지 않은 계정이에요" / "This account isn't invited"
    - `kakaoSignedOut`: "카카오맵에 로그인해 주세요" / "Sign in to Kakao Map"
    - `reading`: "카카오맵을 읽는 중…" / "Reading Kakao Map…"
    - `retry`: "다시 시도" / "Try again"
  - **Screenshots:** save them to `tmp/review-shots/kakao-place-popup-5/` (popup page opened in Playwright with the stubbed `chrome`), light and dark, at popup size.
- [ ] **Step 4:** Run the extension tests, typecheck and build. Load the dev build unpacked, sign in, open a place on Kakao Map, edit a note in a throwaway own list, and check magomap shows it (definition of done: checked by running it).
- [ ] **Step 5:** Update `apps/extension/README.md`: the popup, the new permissions and why, sign-in, and "nothing is logged".
- [ ] **Step 6:** Commit `feat(extension): the place popup on Kakao Map`.

### Task 6: Ship (owner)

- [ ] **Step 1 (owner):** Kakao Developers → the magomap app → Kakao Login → Redirect URI: add `https://eccgkehfioodkgllihgbgkgfcifmghif.chromiumapp.org/kakao`.
- [ ] **Step 2 (owner):** Set `KAKAO_EXTENSION_REDIRECT_URIS` to that URI in production (`wrangler.toml` vars).
- [ ] **Step 3:** Through the Release Please PR (main takes PRs only). Then load the release extension zip, and check sign-in, the popup and a note edit on her account.
