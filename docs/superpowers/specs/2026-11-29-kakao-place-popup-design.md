# Kakao place popup — design

Agreed with the owner on 2026-11-29, in a brainstorm on issue #98. Size: a project (extension sign-in, a per-place sync route, a read route, an extension popup, Kakao edits from it).

## Why

She plans places on Kakao Map on her computer. To see which of her lists a place is in, the note she left on it, or the links and diary notes she keeps in magomap, she has to switch to magomap and find the place again. The kakao-list extension used to show this right where she was. She wants that back, with magomap's own data next to it, and the ability to edit it there.

## What she wants

1. On `map.kakao.com` (desktop Chrome/Brave), she clicks the magomap extension's toolbar button. A **popup** opens.
2. The popup checks the active `map.kakao.com` tab for a selected (open) place. If none, or the active tab isn't Kakao Map, it says "No place selected" and nothing else (plus sign-in state).
3. For a selected place it shows, **Kakao first**: every list of hers the place is in (own and followed), each with its colour and the place's note in that list. Then, when magomap answers, the place's magomap **links** and **diary notes**.
4. In lists **she owns** she can edit the note, remove the place, and add it to another of her own lists. Followed lists are read-only.
5. She can add a link or a diary note. They are saved in magomap.
6. After every Kakao edit Kakao Map confirms, the popup syncs **that place** to magomap. If the place isn't in magomap yet, the place sync imports it.

## Goals

- The Kakao part shows as soon as Kakao answers. A slow or failed magomap call never holds it back.
- A Kakao edit reaches magomap without a full "Sync from Kakao Map".
- The extension signs in with Kakao and holds an ordinary magomap session: same user, same allowlist, same scoping, same routes.
- Nothing she types is lost when the popup closes (it closes as soon as she clicks the map).

## Non-goals

- **Kakao's own per-place request** (approach B below). Later, after a network capture.
- A side panel or a panel injected into Kakao's page. The owner chose the popup.
- Colour editing in the popup (the web app keeps it). Renaming or creating Kakao lists from the popup.
- Editing or deleting existing links and diary notes from the popup; only adding. The web app edits them.
- magomap-only (own, non-Kakao) lists in the popup. The Kakao lists are the point; magomap's are one click away via "Open in magomap".
- Phones. The popup needs the desktop extension.

## Anti-goals (failure even if it "works")

- A place sync that removes a membership of **another** place, or of this place in a list the read didn't cover, or removes a pending add (#83).
- Kakao changed but magomap silently not, with no sign of it.
- A session token reaching Kakao's page, a page script, or a log.
- Link or note text rendered as HTML.
- An edit offered on a list she doesn't own (her own public lists carry Kakao's "followed" flag: ownership is decided with her `map_user_id` alias, as the sync does).

## Approaches considered

- **A. Read every folder once per popup session, look the place up locally (chosen).** The extension already reads all her folders and favourites (`readInPage`, which always reads every folder). The popup asks the background for the read, which keeps it in `chrome.storage.session` for the tab's Kakao account. Opening the popup again uses the cached copy, and every edit does a fresh full read. Cost: the first open waits for a full read (seconds), and edits made in another browser show after the cache is refreshed. A "Refresh" button re-reads.
- **B. Kakao's own per-place request (later).** Kakao Map shows a place's star, so it asks Kakao something per place. Not captured yet; may not exist. If a capture finds it, it replaces the full read for lookups.
- **Injected panel / side panel** (dropped): the owner chose the popup, as kakao-list had.

## Decided (owner, 2026-11-29)

- Data order: Kakao first, magomap in the background.
- **Kakao changed, magomap didn't** → a **warning**, not an error: "Saved in Kakao Map. magomap isn't up to date yet." with a "Sync this place" button. A re-sync of the place fixes it.
- **Place not in magomap** → the place sync imports that one place from the Kakao records the extension holds.
- **Two paths.** Place sync carries **Kakao data only**. Links and diary notes are plain extension ↔ magomap reads and writes, not involving Kakao.
- **Sign-in**: the extension runs the same Kakao Login (same Kakao app) and the server issues a normal magomap session from the code.
- **Popup**, not side panel. Kakao lookup by approach A now, B later.

## The design

### 1. Extension sign-in

- The popup's "Sign in with Kakao" calls `chrome.identity.launchWebAuthFlow` with Kakao's authorize URL (same `client_id` as the web), `redirect_uri = https://<extension id>.chromiumapp.org/kakao`, and a random `state` the extension checks on return.
- The extension posts `{ code, redirectUri }` to a new route `POST /api/auth/kakao/extension`. The server accepts only redirect URIs in `KAKAO_EXTENSION_REDIRECT_URIS` (config; release and dev builds share one extension id, `eccgkehfioodkgllihgbgkgfcifmghif`, so in practice one URI), exchanges the code with the client secret exactly as the web callback does (same `redirect_uri` it was given), applies `ALLOWED_KAKAO_USER_IDS` (`not_invited` otherwise), finds or creates the user by Kakao user id the same way, and creates a normal session. It answers `{ token, expiresAt, userId }` instead of setting a cookie.
- `requireUser` / `requireSession` accept `Authorization: Bearer <token>` as well as the cookie, resolving the same sessions table (sliding expiry; the refreshed expiry is returned in a response header instead of a cookie). The extension sends `x-magomap-user: <userId>` like the web app. `POST /auth/logout` with a bearer ends that session; "Sign out everywhere" in the web ends it too.
- The token is kept in `chrome.storage.local` and used only from extension pages (popup, background), never injected into a Kakao tab.
- **Owner step**: add the extension redirect URI(s) to the Kakao app's Redirect URIs; set `KAKAO_EXTENSION_REDIRECT_URIS`.
- Account check: before the first edit, the popup checks that the Kakao Map account read in the tab is the one bound to her magomap user (`POST /import/kakao-map/account`, as the sync does), and shows the sync's mismatch warning otherwise.

### 2. Finding the selected place

- The popup runs a small function in the active tab (`chrome.scripting.executeScript`, host permission `map.kakao.com` already granted) that returns the selected place's Kakao key (and title for display), or nothing.
- **Owner/builder step first (Task 0, gates the rest)**: find the most robust signal on today's Kakao Map (URL parameter such as `itemId`, the open place card's id or link). Record it in `docs/kakao-map-access.md`. If no reliable signal exists, stop and bring it back to the owner before building anything else. At runtime, when the signal isn't found, the popup says "No place selected", never guesses.
- **One tab for everything**: the place lookup, the read and the writes all run in that same active tab (the popup passes its tab id to the background), never the "most recently used Kakao tab" the web-page flow picks, so the place and the account always come from the same tab.

### 3. The Kakao part

- The background gets a new internal listener (`chrome.runtime.onMessage`, sender must be the extension's own popup) next to today's external one, and serves the read to the popup, cached in `chrome.storage.session` keyed by the Kakao account, with the read time. The popup filters favourites whose place `key` equals the selected key, across all folders, and shows each folder: name, colour, the favourite's `memo`, own or followed.
- Edits use the existing in-page writers: `setNote` (note), `addPlaces` (add to an own list; own-list check included). **Remove** is new: `POST /favorite/remove { seqs: [seq] }` in-page, own lists only, read back to verify, the same pattern as `setNote`.
- **The background owns each edit job**, not the popup, because the popup closes when she clicks the map. A job is: (pre-check) → Kakao write → fresh full read → cache update → place sync. Its state is kept in `chrome.storage.local` so a worker restart resumes at the place-sync step.
- **Note edits**: if magomap doesn't have the item yet, place-sync first. Then today's order: pre-check `POST /api/kakao-notes` with `check: true`, Kakao write, then `POST /api/kakao-notes` without `check` to record the edit (it sets `note_edited_at`, which stops an older import putting the old note back), then the place sync.
- **Add and remove** have no server pre-check (as today for adds, #83). The own-list check runs in the extension; the sync warning covers the rest.
- **A missed place sync is never silent**: until it succeeds, a "magomap behind" mark for that place stays in `chrome.storage.local`, the toolbar badge shows it, and the next popup open retries it (and shows the warning with "Sync this place" if it still fails).
- Drafts (a note, a link, a diary note being typed) are kept in `chrome.storage.session` per place and field, restored when the popup reopens on that place, and cleared on save.

### 4. Place sync (new route)

`POST /api/import/kakao-map/place` with `{ key, folders, favorites, covered }`:

- `folders`: her raw folder records (as the sync's start sends them), so the server applies the same adapter, account check and ownership rules.
- `favorites`: the raw favourite records whose `key` is this place, from every folder the read covered.
- `covered`: the folder ids whose favourites were read in full in this read. Only these can lose this place. Since every edit does a fresh full read, a place sync after an edit covers every folder that read finished; a "Sync this place" from the cache uses the cache's read, which is at most an hour old (the cache's limit).
- `readAgeMs`: how long ago that read began, as the full sync sends it. The Worker's clock less this is the place sync's snapshot time.

The server, for the signed-in user and her bound Kakao Map account:

- Refuses with `409 busy` while a full Kakao Map sync run of hers is running **and was active in the last 10 minutes** (a run abandoned partway stays `running` for 7 days and must not block place syncs that long).
- Maps through the Kakao Map adapter, creates the place (`p_kakao_<key>`) if missing, and merges this place's items exactly as a full sync would for those lists (same roles, colours, notes, ownership rules, `user_lists` access), **reusing the existing merge code in `importRuns.ts`**, not a second copy. The merge is tied to a run today (`decideChunk` reads the run row, writes its totals, checks it's running); splitting it is a real refactor, done so the run path's behaviour and tests stay unchanged.
- **Snapshots**: item writes respect the same per-row newer-than checks as a run, using the place sync's snapshot time. The place sync does **not** move a list's `provider_snapshot_at` forward, so a full sync whose read began earlier still processes that list. The cost: such an older full sync can briefly re-add a membership the place sync removed (or the reverse); the next sync corrects it. Notes are protected by `note_edited_at` as above.
- Removes this place's membership only in covered lists where its favourite is gone. Never touches other places, uncovered lists, magomap-only lists, or pending adds.
- Answers the place id and a short summary. Works on SQLite/D1 and Postgres.

### 5. The magomap part

- New read route `GET /api/places/kakao/:key` → `{ placeId | null, links, visitNotes }` for the signed-in user only (her rows, not deleted), newest first. Diary notes exclude imported Kakao notes (`origin = 'import'`): those are the list notes, already shown in the Kakao part.
- Adding a link or diary note uses `POST /api/sync/push` with the same mutation shapes the web app sends (client-made ids, `links` / `visit_notes` rows), so the web app receives them on its next pull.
- If magomap doesn't have the place yet: when it's in at least one of her Kakao lists, place-sync first. When it's in none, link and note are disabled with "Add it to one of your lists first" (a place in no list has no Kakao record to import; creating places from search is the web app's job).

### 6. Popup states

Signed out (button "Sign in with Kakao"); not on Kakao Map / no place selected; reading Kakao (first read); place shown; Kakao signed out in the tab; Kakao read failed (retry); magomap unreachable (Kakao part still shown, magomap part says so); sync warning (above); not invited. Every string in Korean and English (`chrome.i18n`, `_locales/ko`, `_locales/en`). Both themes (`prefers-color-scheme`), brand guidelines, keyboard and screen-reader usable.

### 7. Manifest and permissions

- Adds `"action.default_popup"`, `identity`, `storage`, and host access to magomap's origins (release; plus localhost in the dev build) so popup requests need no CORS change. Removes the toolbar click → open magomap; the popup has "Open in magomap".
- Bumps the extension version. The web app's minimum-version checks stay as they are.

## Left to the builder

- Popup UI built with plain DOM and the brand's tokens, no framework, text via `textContent`.
- Exact cache invalidation (account change, Refresh, an hour's age).
- Splitting `importRuns.ts`'s merge so both the run and the place sync call it, without changing the run's behaviour (its tests must stay green unchanged).
- Rate limiting of the new auth route, if the existing auth routes have it.

## Calls made in writing this up (not discussed with the owner)

- The background, not the popup, runs each edit job; a missed sync leaves a badge and is retried on the next open.
- A place sync doesn't advance a list's snapshot; an overlapping older full sync may briefly undo a membership change, and the next sync corrects it.
- `409 busy` only for a full sync active in the last 10 minutes.
- Note edits on items magomap lacks: place-sync first, then the usual pre-check.
- Diary notes in the popup exclude imported Kakao notes.
- If Task 0 finds no reliable selected-place signal, the work stops and comes back to the owner.
- Everything runs in the active Kakao tab, not the most recently used one.

## Implementation notes

- **Place sync (Task 2).** The place sync is a partial import run (`complete = 0`) through the existing run code, plus `removePlaceFromLists`. Unlike this design's first draft, it does move the touched lists' snapshot forward, because the run code always does. An older full sync whose read began before it then skips those lists' memberships until the next sync. Accepted, because it reuses the merge unchanged, and a place sync is refused while a full sync is active (10 minutes). `latestImportRun` ignores partial Kakao Map runs, so Account still shows her last full sync.
- **Busy check (Task 2).** `activeFullRun` counts a full sync as active for 10 minutes from its **start**, not from its last page (runs record no last-activity time). A full sync still paging after 10 minutes can be superseded by a place sync and fail partway; she runs it again. A last-activity column would fix it, if it ever matters.
- **Edits read one list (owner, 2026-11-29).** A note belongs to one list, so an edit reads only Kakao's folder records and the edited list (in-page op `folder`), before and after the write, and its place sync covers only that list. The popup's first look at a place and a pending retry still read every folder.
- **Kakao first, always (owner, 2026-11-29, after release).** A Kakao edit no longer waits for magomap: no account check or note pre-check before the write. Whose list it is uses Kakao's own rule (the popup's, and the page's check). After the write, magomap follows when it can: place sync, then recording the note's edit time. Signed out of the extension or magomap unreachable: saved in Kakao, pending, warning. The place sync answering that this Kakao Map isn't linked to her magomap: saved in Kakao, said so, nothing pending. This replaces the earlier "pre-check before touching Kakao Map" rule for the popup.
- **Account check on open (owner, 2026-11-29).** Production showed the popup's place syncs refused for days (409) because the tab's Kakao Map was the other invited account, so a stale "Removed from Kakao" never got corrected and nothing said why. The popup now runs the sync's account check when it shows a place; a mismatch shows both accounts and "Use another Kakao account" (Kakao Login with `prompt=login`).
- **Sign-in first, header and account page (owner, 2026-11-29).** Signed out, the popup shows only the sign-in screen and checks nothing in the tab. The top bar has the status on the left and an account icon on the right; it opens an account page with her magomap name, the last 4 digits of the extension's Kakao account (to spot the two-accounts mix-up), the version, Open magomap and Sign out. Links and diary forms open from a + beside their titles.
- **Popup controls (owner, 2026-11-29).** Each of her lists shows its note in a field (at most 50 characters) with a save icon button beside it, enabled once the text changes; to remove a note she clears it and saves. There is no separate edit or remove button (the background still supports `remove`). "Add to list" is one button; her other lists show once she clicks it, and picking one adds the place.
- **Address pins (owner, 2026-11-29).** An open address (no place id) is matched to her `ADDRESS` favourite by the card's lot-number or road address, and keyed by its docid (`N…`/`J…`, `KAKAO_PLACE_KEY`) in the extension and on the server. "Add to list" isn't offered for an address (the in-page add sends a numeric place id). An address none of her favourites holds shows its name only.
- **Place pages (owner, 2026-11-29).** The popup also works on `place.map.kakao.com/<key>`, as kakao-list did: the key from the URL, the name from the title. Kakao's endpoints answer only on `map.kakao.com`, so that case reads and writes in her most recent Kakao Map tab (or a background one), like the sync. The account check before each edit still guards a tab signed in to another account.
- **Fresh reads (final review).** An edit reads the tab fresh before the account check, so a Kakao Map signed in to another account is caught before anything is written. The cached read is dropped once Kakao is written, and a pending retry syncs only from a fresh read, never from one taken before the edit.
