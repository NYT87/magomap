/**
 * What the toolbar popup asks the background worker for (issue #98). The popup only shows and
 * sends; this does the work, so a Kakao edit still ends in a place sync after the popup closes
 * (it closes as soon as she clicks the map).
 *
 * - Everything runs in the popup's own active tab: the place, the read and the writes come from
 *   the same tab and the same Kakao account.
 * - The read of every folder is cached per tab (`chrome.storage.session`); an edit reads again.
 * - A Kakao edit: account check, (note: pre-check), Kakao write, (note: record), fresh read,
 *   place sync. The place's key is marked pending before the Kakao write and cleared only once
 *   magomap has the change, so a missed sync is never silent: the badge shows it, and the next
 *   popup open retries it.
 * - Links and diary notes are plain magomap writes (`/api/sync/push`), Kakao isn't involved.
 *
 * Nothing read from Kakao or magomap is logged.
 */
import { providerItemRowId, providerListRowId } from "@magomap/domain/ids";
import type { ReadAnswer, WriteAnswer } from "./background";
import { type FolderView, foldersOf, listExternalId } from "./kakaoFolders";
import type { MagomapApi } from "./magomapApi";
import type { KakaoMapStart, ReadError } from "./readInPage";
import {
  type AddressPin,
  placeKeyFromUrl,
  placeOfPageResult,
  type SelectedPlace,
} from "./selectedPlace";
import type { WriteError, WriteRequest } from "./writeList";

interface KeyValue {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (key: string) => Promise<void>;
}

export interface JobsDeps {
  /** The tab's URL and title (host permissions on map.kakao.com and place.map.kakao.com). */
  tabInfo: (tabId: number) => Promise<{ url?: string; title?: string }>;
  /** Runs `findSelectedPlaceInPage` in the tab. */
  findPlace: (tabId: number) => Promise<unknown>;
  /** Runs in that map.kakao.com tab, or (`"kakao"`) in her most recent one, as the sync does. */
  readTab: (target: KakaoTarget) => Promise<ReadAnswer>;
  writeTab: (target: KakaoTarget, request: WriteRequest) => Promise<WriteAnswer>;
  session: KeyValue;
  local: KeyValue;
  setBadge: (text: string) => Promise<void>;
  magomap: Pick<MagomapApi, "request" | "session" | "signIn" | "signOut">;
  now: () => number;
  uuid: () => string;
  /** The extension's version, for the account page. */
  version: string;
}

export type AccountAnswer =
  | { ok: true; name: string | null; kakaoTail: string | null; version: string }
  | { ok: false; error: "signed_out" | "unavailable"; version: string };

/**
 * Where Kakao Map's own requests run: the popup's tab when it's map.kakao.com, else (a place
 * page, place.map.kakao.com) her most recent map.kakao.com tab. Kakao's favourite endpoints only
 * answer on map.kakao.com.
 */
export type KakaoTarget = number | "kakao";

export interface PlaceList {
  folderId: number;
  name: string;
  color: string;
  own: boolean;
  seq: number;
  memo: string;
}

export interface PlaceKakao {
  readAt: number;
  lists: PlaceList[];
  /** Her own lists that don't hold it (empty when it's in none of hers: nothing to copy). */
  candidates: { folderId: number; name: string }[];
}

export interface PopupState {
  signedIn: boolean;
  place: SelectedPlace | null;
  /** An open address that none of her favourites holds: its name, with nothing to edit. */
  unsaved?: string;
  /**
   * The tab's Kakao Map isn't the one linked to the extension's magomap account, as the server
   * says it (the sync's own check): edits still reach Kakao Map, but magomap can't follow.
   */
  accountIssue?: AccountIssue;
  kakao: PlaceKakao | { error: ReadError | "kakao_account_unclear" } | null;
  pending: boolean;
}

/** The server's 409 for the account check: the accounts named by nickname and id's last 4. */
export interface AccountIssue {
  error: "kakao_account_mismatch" | "kakao_account_unconfirmed" | "kakao_account_taken";
  account?: { nickname?: string; idTail: string };
  bound?: { nickname?: string; idTail: string };
}

export type Edit =
  | { op: "note"; folderId: number; seq: number; note: string; expected: string }
  | { op: "add"; folderId: number }
  | { op: "remove"; folderId: number; seq: number };

export type EditError =
  | WriteError
  | "not_owner"
  | "invalid"
  | "busy"
  | "signed_out"
  | "unavailable"
  | "kakao_account_mismatch"
  | "kakao_account_unconfirmed"
  | "kakao_account_taken";

export type EditAnswer =
  | {
      ok: true;
      /** Kakao Map has the edit; `synced`: magomap has it too. */
      synced: boolean;
      /** Why magomap doesn't: signed out of the extension, or this Kakao Map isn't hers in magomap. */
      why?: "signed_out" | "kakao_account_mismatch";
    }
  | { ok: false; error: EditError; current?: string };

export type MagomapPart =
  | {
      ok: true;
      placeId: string | null;
      links: { id: string; url: string; title: string | null; createdAt: number }[];
      visitNotes: { id: string; body: string; visitedOn: string | null; createdAt: number }[];
    }
  | { ok: false; error: "signed_out" | "unavailable" };

export type AddAnswer =
  | { ok: true }
  | { ok: false; error: "signed_out" | "invalid" | "not_in_magomap" | "unavailable" };

interface CachedRead {
  readAt: number;
  start: KakaoMapStart;
  favorites: Record<string, unknown[]>;
}

/** A read older than this is read again. */
const READ_MAX_AGE_MS = 60 * 60 * 1000;
const PENDING = "pending";
const KAKAO_MAP = /^https:\/\/map\.kakao\.com\//;

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const errorOf = (body: unknown): string | undefined =>
  isRecord(body) && typeof body.error === "string" ? body.error : undefined;

export function createPopupJobs(d: JobsDeps) {
  let working = false;

  async function pendingKeys(): Promise<string[]> {
    const stored = (await d.local.get(PENDING))[PENDING];
    return Array.isArray(stored) ? stored.filter((k): k is string => typeof k === "string") : [];
  }

  async function setPending(key: string, on: boolean): Promise<void> {
    const keys = (await pendingKeys()).filter((k) => k !== key);
    if (on) keys.push(key);
    await d.local.set({ [PENDING]: keys });
    await d.setBadge(keys.length > 0 ? "!" : "");
  }

  /** The place open in the popup's tab: on the map, its open tooltip; on a place page, its URL. */
  async function selected(tabId: number): Promise<SelectedPlace | AddressPin | null> {
    const { url, title } = await d.tabInfo(tabId);
    if (!url) return null;
    if (KAKAO_MAP.test(url)) return placeOfPageResult(await d.findPlace(tabId).catch(() => null));
    const key = placeKeyFromUrl(url);
    // The page's title is "<name> | 카카오맵".
    return key ? { key, title: (title ?? "").split(" | ")[0]?.trim().slice(0, 200) ?? "" } : null;
  }

  async function targetOf(tabId: number): Promise<KakaoTarget | null> {
    const { url } = await d.tabInfo(tabId);
    if (url && KAKAO_MAP.test(url)) return tabId;
    return url && placeKeyFromUrl(url) ? "kakao" : null;
  }

  async function read(tabId: number, fresh: boolean): Promise<CachedRead | { error: ReadError }> {
    const cacheKey = `read:${tabId}`;
    if (!fresh) {
      const cached = (await d.session.get(cacheKey))[cacheKey] as CachedRead | undefined;
      if (cached && d.now() - cached.readAt < READ_MAX_AGE_MS) return cached;
    }
    const readAt = d.now();
    const target = await targetOf(tabId);
    if (target === null) return { error: "kakao_unavailable" };
    const answer = await d.readTab(target);
    if (!answer.ok) return { error: answer.error === "busy" ? "kakao_unavailable" : answer.error };
    const entry: CachedRead = { readAt, start: answer.start, favorites: answer.favorites };
    await d.session.set({ [cacheKey]: entry });
    return entry;
  }

  /** Whether the tab's Kakao Map is the one linked to her magomap account (the server decides). */
  async function accountIssueOf(entry: CachedRead): Promise<AccountIssue | undefined> {
    const res = await d.magomap.request("/api/import/kakao-map/account", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ folders: entry.start.folders }),
    });
    // Unreachable or fine: nothing to say. Only the server's own refusal names the accounts.
    if (!res.ok || res.status !== 409 || !isRecord(res.body)) return undefined;
    const { error, account, bound } = res.body;
    if (
      error !== "kakao_account_mismatch" &&
      error !== "kakao_account_unconfirmed" &&
      error !== "kakao_account_taken"
    ) {
      return undefined;
    }
    const named = (v: unknown) =>
      isRecord(v) && typeof v.idTail === "string"
        ? {
            ...(typeof v.nickname === "string" ? { nickname: v.nickname } : {}),
            idTail: v.idTail,
          }
        : undefined;
    const a = named(account);
    const b = named(bound);
    return { error, ...(a ? { account: a } : {}), ...(b ? { bound: b } : {}) };
  }

  /** Which lists are hers, by the sync's own rule. Empty when the account is unclear. */
  const listsOf = (entry: CachedRead): FolderView[] => foldersOf(entry.start.folders) ?? [];

  const favoritesOf = (entry: CachedRead, folderId: number, key: string) =>
    (entry.favorites[String(folderId)] ?? []).filter(
      (f): f is Record<string, unknown> => isRecord(f) && String(f.key) === key,
    );

  /**
   * The docid of her `ADDRESS` favourite at an open address card. The card has no id, and Kakao
   * stores a favourite's text in the language the page had when it was saved, so:
   * 1. the clicked point, when the page looked it up: the one favourite within ~20 m;
   * 2. else either line of the card equal to the favourite's;
   * 3. else the numbers on the favourite's lines ("1285", "764") equal to the card's, in any
   *    language. Only ever exactly one favourite: two that fit means none is guessed.
   */
  function addressKey(entry: CachedRead, pin: AddressPin): string | undefined {
    const plain = (text: unknown) =>
      typeof text === "string" ? text.replace(/\s+/g, " ").trim() : "";
    const favs = Object.values(entry.favorites)
      .flat()
      .filter(
        (f): f is Record<string, unknown> & { key: string } =>
          isRecord(f) && f.type === "ADDRESS" && typeof f.key === "string",
      );
    const only = (keys: string[]) => {
      const unique = new Set(keys);
      return unique.size === 1 ? [...unique][0] : undefined;
    };
    if (pin.x !== undefined && pin.y !== undefined) {
      const { x, y } = pin;
      // WCONGNAMUL is metres × 2.5: 50 units is 20 m.
      const near = favs.filter(
        (f) =>
          typeof f.x === "number" && typeof f.y === "number" && Math.hypot(f.x - x, f.y - y) <= 50,
      );
      const key = only(near.map((f) => f.key));
      if (key) return key;
    }
    const lines = new Set([plain(pin.address), plain(pin.road)].filter(Boolean));
    const byText = only(
      favs
        .filter((f) => lines.has(plain(f.display1)) || lines.has(plain(f.display2)))
        .map((f) => f.key),
    );
    if (byText) return byText;
    const numbers = (text: unknown) => (plain(text).match(/\d+(?:-\d+)?/g) ?? []).join(" ");
    const cardNumbers = [numbers(pin.address), numbers(pin.road)].filter(Boolean);
    return only(
      favs
        .filter((f) => {
          const own = [numbers(f.display1), numbers(f.display2)].filter(Boolean);
          return own.length > 0 && own.every((n) => cardNumbers.includes(n));
        })
        .map((f) => f.key),
    );
  }

  function placeKakao(entry: CachedRead, key: string): PlaceKakao {
    const lists: PlaceList[] = [];
    const candidates: { folderId: number; name: string }[] = [];
    for (const l of listsOf(entry)) {
      const favs = favoritesOf(entry, l.folderId, key);
      for (const f of favs) {
        if (typeof f.seq !== "number") continue;
        lists.push({
          folderId: l.folderId,
          name: l.name,
          color: typeof f.color === "string" ? f.color : "",
          own: l.own,
          seq: f.seq,
          memo: typeof f.memo === "string" ? f.memo : "",
        });
      }
      if (favs.length === 0 && l.own) candidates.push({ folderId: l.folderId, name: l.name });
    }
    // An add copies a favourite with a numeric place id; an address can't be added that way.
    const addable = lists.length > 0 && /^\d+$/.test(key);
    return { readAt: entry.readAt, lists, candidates: addable ? candidates : [] };
  }

  /** Sends this place's favourites from a read to magomap. True once magomap has them. */
  /** Sends this place's favourites from a read to magomap. True once magomap has them. */
  async function placeSync(key: string, entry: CachedRead): Promise<boolean> {
    return (await placeSyncResult(key, entry)) === "synced";
  }

  async function placeSyncResult(
    key: string,
    entry: CachedRead,
  ): Promise<"synced" | "failed" | "signed_out" | "kakao_account_mismatch"> {
    const favorites: Record<string, unknown[]> = {};
    for (const [folderId, favs] of Object.entries(entry.favorites)) {
      const mine = favs.filter((f) => isRecord(f) && String(f.key) === key);
      if (mine.length > 0) favorites[folderId] = mine;
    }
    const res = await d.magomap.request("/api/import/kakao-map/place", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        key,
        folders: entry.start.folders,
        favorites,
        // A list with no memo takes its description from its first place, as in a full sync.
        counts: entry.start.counts
          .filter((c) => favorites[String(c.folderid)] !== undefined)
          .map((c) => ({
            folderid: c.folderid,
            ...(c.firstDisplay2 === undefined ? {} : { firstDisplay2: c.firstDisplay2 }),
          })),
        covered: Object.keys(entry.favorites).map(Number),
        readAgeMs: Math.max(0, d.now() - entry.readAt),
      }),
    });
    if (!res.ok) return res.error === "signed_out" ? "signed_out" : "failed";
    if (res.status === 200) return "synced";
    const error = errorOf(res.body);
    return error === "kakao_account_mismatch" ||
      error === "kakao_account_unconfirmed" ||
      error === "kakao_account_taken"
      ? "kakao_account_mismatch"
      : "failed";
  }

  async function syncFresh(tabId: number, key: string): Promise<boolean> {
    const entry = await read(tabId, true);
    const synced = "error" in entry ? false : await placeSync(key, entry);
    await setPending(key, !synced);
    return synced;
  }

  async function state(tabId: number, o: { refresh?: boolean } = {}): Promise<PopupState> {
    const signedIn = (await d.magomap.session()) !== null;
    // Sign-in comes first: nothing in the tab is checked or read until she has signed in.
    if (!signedIn) return { signedIn, place: null, kakao: null, pending: false };
    const opened = await selected(tabId);
    if (!opened) return { signedIn, place: null, kakao: null, pending: false };
    let place: SelectedPlace;
    if ("address" in opened) {
      // An address card carries no id: it's the address favourite whose lines match the card's.
      const found = await read(tabId, o.refresh === true);
      const key = "error" in found ? undefined : addressKey(found, opened);
      if (!key)
        return { signedIn, place: null, unsaved: opened.address, kakao: null, pending: false };
      place = { key, title: opened.address };
    } else place = opened;
    let pending = (await pendingKeys()).includes(place.key);
    // A pending retry syncs from a fresh read, never from one taken before the edit; not while
    // an edit is running (its own sync follows).
    const retry = pending && signedIn && !working;
    const entry = await read(tabId, o.refresh === true || retry);
    if ("error" in entry) {
      return { signedIn, place, kakao: { error: entry.error }, pending };
    }
    if (retry) {
      const synced = await placeSync(place.key, entry);
      if (synced) await setPending(place.key, false);
      pending = !synced;
    }
    if (foldersOf(entry.start.folders) === null) {
      return { signedIn, place, kakao: { error: "kakao_account_unclear" }, pending };
    }
    const accountIssue = await accountIssueOf(entry);
    return {
      signedIn,
      place,
      kakao: placeKakao(entry, place.key),
      pending,
      ...(accountIssue ? { accountIssue } : {}),
    };
  }

  const post = (path: string, body: unknown) =>
    d.magomap.request(path, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  /**
   * One list read fresh: the folder records (whose account, which lists are hers) and that
   * list's favourites. A note belongs to one list, so an edit needs nothing else. Shaped like a
   * full read that covered only this list, so a place sync from it touches only this list.
   */
  async function readList(
    tabId: number,
    folderId: number,
  ): Promise<CachedRead | { error: ReadError }> {
    const readAt = d.now();
    const target = await targetOf(tabId);
    if (target === null) return { error: "kakao_unavailable" };
    const answer = await d.writeTab(target, { op: "folder", folderId });
    if (!answer.ok) {
      return {
        error: answer.error === "kakao_signed_out" ? "kakao_signed_out" : "kakao_unavailable",
      };
    }
    if (!("favorites" in answer)) return { error: "kakao_unavailable" };
    const first = answer.favorites[0];
    const firstDisplay2 =
      isRecord(first) && typeof first.display2 === "string" ? first.display2 : undefined;
    return {
      readAt,
      start: {
        folders: answer.folders,
        counts: [
          {
            folderid: folderId,
            itemCount: answer.favorites.length,
            ...(firstDisplay2 === undefined ? {} : { firstDisplay2 }),
          },
        ],
      },
      favorites: { [String(folderId)]: answer.favorites },
    };
  }

  /** Puts a fresh read of one list into the tab's cached read, if there is one. */
  async function mergeList(tabId: number, folderId: number, list: CachedRead): Promise<void> {
    const cacheKey = `read:${tabId}`;
    const cached = (await d.session.get(cacheKey))[cacheKey] as CachedRead | undefined;
    if (!cached) return;
    const id = String(folderId);
    await d.session.set({
      [cacheKey]: {
        readAt: cached.readAt,
        start: {
          folders: list.start.folders,
          counts: [
            ...cached.start.counts.filter((c) => c.folderid !== folderId),
            ...list.start.counts,
          ],
        },
        favorites: { ...cached.favorites, [id]: list.favorites[id] ?? [] },
      } satisfies CachedRead,
    });
  }

  async function edit(tabId: number, key: string, change: Edit): Promise<EditAnswer> {
    if (working) return { ok: false, error: "busy" };
    working = true;
    try {
      // That list, fresh: the account check and the edit must see Kakao Map as it is now.
      const entry = await readList(tabId, change.folderId);
      if ("error" in entry) return { ok: false, error: entry.error };
      const list = listsOf(entry).find((l) => l.folderId === change.folderId);
      if (!list) return { ok: false, error: "invalid" };
      if (!list.own) return { ok: false, error: "not_owner" };
      const target =
        change.op === "add"
          ? undefined
          : favoritesOf(entry, change.folderId, key).find((f) => f.seq === change.seq);
      if (change.op !== "add" && !target) return { ok: false, error: "invalid" };
      // Kakao Map first: the edit never waits for magomap. Whose list it is, is Kakao's own rule
      // (above, and the page checks again); magomap follows afterwards when it can.
      let request: WriteRequest;
      if (change.op === "note") {
        request = {
          op: "note",
          folderId: change.folderId,
          key,
          seq: change.seq,
          note: change.note,
          expected: change.expected,
        };
      } else if (change.op === "remove") {
        request = { op: "remove", folderId: change.folderId, key, seq: change.seq };
      } else {
        // An add copies the place from one of its favourites in her other lists (the cached read).
        const pool = await read(tabId, false);
        const from =
          "error" in pool
            ? undefined
            : listsOf(pool).flatMap((l) => favoritesOf(pool, l.folderId, key))[0];
        const { display1, display2, x, y, color } = from ?? {};
        if (
          !/^\d+$/.test(key) ||
          typeof display1 !== "string" ||
          typeof display2 !== "string" ||
          !Number.isSafeInteger(x) ||
          !Number.isSafeInteger(y)
        ) {
          return { ok: false, error: "invalid" };
        }
        request = {
          op: "add",
          folderId: change.folderId,
          places: [
            {
              key,
              title: display1,
              address: display2,
              x: x as number,
              y: y as number,
              ...(typeof color === "string" ? { color } : {}),
            },
          ],
        };
      }

      // Pending before the write: if anything stops after Kakao changed, the next open retries.
      await setPending(key, true);
      const where = await targetOf(tabId);
      if (where === null) {
        await setPending(key, false);
        return { ok: false, error: "invalid" };
      }
      const written = await d.writeTab(where, request);
      if (!written.ok) {
        await setPending(key, false);
        if (written.error === "note_changed") {
          return { ok: false, error: "note_changed", current: written.current ?? "" };
        }
        return { ok: false, error: written.error };
      }

      // Kakao Map has it. Read that list again and bring magomap up to date from it.
      const after = await readList(tabId, change.folderId);
      if ("error" in after) {
        // The cached read is older than Kakao now, so it can't vouch for anything.
        await d.session.remove(`read:${tabId}`);
        return { ok: true, synced: false };
      }
      await mergeList(tabId, change.folderId, after);
      const session = await d.magomap.session();
      if (!session) return { ok: true, synced: false, why: "signed_out" };
      const result = await placeSyncResult(key, after);
      if (result === "kakao_account_mismatch") {
        // This Kakao Map isn't the one linked to her magomap: retrying can't help.
        await setPending(key, false);
        return { ok: true, synced: false, why: "kakao_account_mismatch" };
      }
      if (result !== "synced") {
        return {
          ok: true,
          synced: false,
          ...(result === "signed_out" ? { why: "signed_out" } : {}),
        };
      }
      await setPending(key, false);
      if (change.op === "note" && (change.folderId !== 0 || session.kakaoUserId)) {
        // Records the edit's time, so an older import never puts the old note back.
        const externalId = listExternalId(change.folderId, session.kakaoUserId ?? "");
        await post("/api/kakao-notes", {
          listId: providerListRowId("kakao", externalId),
          itemId: providerItemRowId("kakao", externalId, String(change.seq)),
          note: change.note,
        });
      }
      return { ok: true, synced: true };
    } finally {
      working = false;
    }
  }

  async function syncPlace(tabId: number, key: string): Promise<{ ok: true; synced: boolean }> {
    return { ok: true, synced: await syncFresh(tabId, key) };
  }

  async function magomap(key: string): Promise<MagomapPart> {
    const res = await d.magomap.request(`/api/places/kakao/${key}`);
    if (!res.ok) return res;
    if (res.status !== 200 || !isRecord(res.body)) return { ok: false, error: "unavailable" };
    const { placeId, links, visitNotes } = res.body;
    if (!Array.isArray(links) || !Array.isArray(visitNotes))
      return { ok: false, error: "unavailable" };
    return {
      ok: true,
      placeId: typeof placeId === "string" ? placeId : null,
      links: links as Extract<MagomapPart, { ok: true }>["links"],
      visitNotes: visitNotes as Extract<MagomapPart, { ok: true }>["visitNotes"],
    };
  }

  /** The place's magomap id, importing it from her Kakao lists first if magomap lacks it. */
  async function placeIdFor(
    tabId: number,
    key: string,
  ): Promise<string | Exclude<AddAnswer, { ok: true }>> {
    const known = await magomap(key);
    if (!known.ok) return known;
    if (known.placeId) return known.placeId;
    const entry = await read(tabId, false);
    if ("error" in entry) return { ok: false, error: "unavailable" };
    const inHers = listsOf(entry).some((l) => favoritesOf(entry, l.folderId, key).length > 0);
    if (!inHers) return { ok: false, error: "not_in_magomap" };
    if (!(await placeSync(key, entry))) return { ok: false, error: "unavailable" };
    const again = await magomap(key);
    if (!again.ok) return again;
    return again.placeId ?? { ok: false, error: "unavailable" };
  }

  async function push(
    table: "links" | "visit_notes",
    row: Record<string, unknown>,
  ): Promise<AddAnswer> {
    const now = d.now();
    const id = d.uuid();
    const res = await post("/api/sync/push", {
      mutations: [
        {
          mutationId: id,
          table,
          op: "upsert",
          id,
          row: { id, ...row, createdAt: now, updatedAt: now, deletedAt: null },
          clientUpdatedAt: now,
        },
      ],
    });
    if (!res.ok) return res;
    if (res.status === 400) return { ok: false, error: "invalid" };
    const result =
      isRecord(res.body) && Array.isArray(res.body.results) ? res.body.results[0] : undefined;
    if (!isRecord(result)) return { ok: false, error: "unavailable" };
    if (result.status === "applied") return { ok: true };
    return { ok: false, error: result.status === "rejected" ? "invalid" : "unavailable" };
  }

  async function addLink(
    tabId: number,
    key: string,
    url: string,
    title?: string,
  ): Promise<AddAnswer> {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return { ok: false, error: "invalid" };
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { ok: false, error: "invalid" };
    }
    const placeId = await placeIdFor(tabId, key);
    if (typeof placeId !== "string") return placeId;
    return push("links", { placeId, url, title: title?.trim() ? title.trim() : null });
  }

  async function addNote(
    tabId: number,
    key: string,
    body: string,
    visitedOn?: string,
  ): Promise<AddAnswer> {
    if (body.trim() === "") return { ok: false, error: "invalid" };
    const placeId = await placeIdFor(tabId, key);
    if (typeof placeId !== "string") return placeId;
    return push("visit_notes", {
      placeId,
      visitedOn: visitedOn ?? null,
      body,
      origin: "user",
      originKey: null,
      editedByUser: false,
    });
  }

  /** For the account page: who she is in magomap, and which Kakao account the extension uses. */
  async function account(): Promise<AccountAnswer> {
    const session = await d.magomap.session();
    if (!session) return { ok: false, error: "signed_out", version: d.version };
    const me = await d.magomap.request("/api/me");
    if (!me.ok) return { ok: false, error: me.error, version: d.version };
    const name =
      me.status === 200 && isRecord(me.body) && typeof me.body.displayName === "string"
        ? me.body.displayName
        : null;
    // Only the last 4 digits, as magomap names Kakao accounts elsewhere.
    const kakaoTail = session.kakaoUserId ? session.kakaoUserId.slice(-4) : null;
    return { ok: true, name, kakaoTail, version: d.version };
  }

  return { state, edit, syncPlace, magomap, addLink, addNote, account };
}

export type PopupJobs = ReturnType<typeof createPopupJobs>;
