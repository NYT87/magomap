/**
 * Writes to her Kakao Map from inside a signed-in map.kakao.com tab: hands over her folder
 * records (so magomap can tell whose account is signed in), creates a list, and adds places.
 *
 * The requests are the ones Kakao Map's own page sends, captured on 2026-11-23 (see
 * docs/kakao-map-access.md, "Writing a list"): `POST /folder/add`, `POST /favorite/add`, both
 * JSON, same origin, with the signed-in cookie. No gate token is involved.
 *
 * Like `readInPage`, this runs in the page through
 * `chrome.scripting.executeScript({ world: "MAIN", func, args })`, which serialises the function
 * and drops its closure. So `writeInPage` must not use anything outside its own body at
 * runtime: no imports, no module-level values. Types are fine, they disappear at build time.
 * (One function with an `op`, not three: helpers can't be shared between serialised functions.)
 *
 * It never logs what it sends or reads.
 */

/** A place to add: Kakao's place key, the two lines Kakao Map shows, and its own coordinates. */
export interface WritePlace {
  /** Kakao's place id, digits only (the `<id>` of `p_kakao_<id>`). */
  key: string;
  /** Shown as the favourite's name (`display1`). */
  title: string;
  /** Shown under it (`display2`). */
  address: string;
  /** Kakao's coordinates (WCONGNAMUL, as `/favorite/add` takes them), whole numbers. */
  x: number;
  y: number;
  /** Kakao's colour code; `"03"`, what the page sends first, when left out. */
  color?: string;
}

export type WriteRequest =
  | { op: "account" }
  /** Reads one list: the folder records (whose account, which lists are hers) and its favourites. */
  | { op: "folder"; folderId: number }
  | { op: "create"; name: string }
  | { op: "add"; folderId: number; places: WritePlace[] }
  | {
      op: "color";
      folderId: number;
      key: string;
      /** The favourite's own id; when given, it must be that favourite, with that place key. */
      seq?: number;
      color: string;
    }
  | {
      op: "note";
      folderId: number;
      key: string;
      seq?: number;
      note: string;
      /** The note magomap last knew; if Kakao's differs, nothing is written (unless `overwrite`). */
      expected?: string;
      overwrite?: boolean;
    }
  | {
      /** Takes one favourite out of one of her own lists: `POST /favorite/remove`. */
      op: "remove";
      folderId: number;
      key: string;
      seq: number;
    };

export type WriteError = "kakao_signed_out" | "kakao_unavailable" | "not_found" | "note_changed";

/**
 * How long the page keeps working on one write before it stops by itself. It is less than the
 * worker's own timeout, so the page has always stopped before the worker frees its "busy" flag
 * (a retry can't then run beside a write that is still going).
 */
export const WRITE_DEADLINE_MS = 90_000;

export type WriteResult =
  | { ok: true; folders: unknown[] }
  | { ok: true; folders: unknown[]; favorites: unknown[] }
  | { ok: true; folderId: number }
  | { ok: true; added: number; skipped: number }
  | { ok: true }
  | { ok: false; error: WriteError; added?: number; current?: string };

export async function writeInPage(request: WriteRequest): Promise<WriteResult> {
  const SIGNED_OUT = "kakao_signed_out";
  const UNAVAILABLE = "kakao_unavailable";
  const NOT_FOUND = "not_found";
  /** Per request, body included. A hung request must not hold the write forever. */
  const REQUEST_TIMEOUT_MS = 30_000;
  /** The whole write; the same value as WRITE_DEADLINE_MS (module values aren't reachable here). */
  const DEADLINE_MS = 90_000;
  const deadline = Date.now() + DEADLINE_MS;
  /** The `/folder/list` fields magomap's Kakao Map adapter reads, as readInPage keeps them. */
  const FOLDER_FIELDS = [
    "folderid",
    "status",
    "title",
    "memo",
    "nickname",
    "kakao_map_user_id",
    "map_user_id",
    "subscribe",
    "favorite_cnt",
    "folder_updated_at",
  ];
  /** The favourite fields magomap reads, as readInPage keeps them (writeList.test.ts checks). */
  const FAVORITE_FIELDS = [
    "seq",
    "key",
    "type",
    "display1",
    "display2",
    "memo",
    "color",
    "lat",
    "lon",
    "x",
    "y",
  ];
  /** Places per `/favorite/add`. Kakao Map's own maximum wasn't captured: a cautious size. */
  const BATCH_SIZE = 20;
  /** Pages of a list's favourites (500 each), a guard against a paging loop. */
  const MAX_PAGES = 50;
  /** The colour the page sent first for a new favourite. */
  const DEFAULT_COLOR = "03";
  /** What the page sent when it made a new list (the visibility code is Kakao's own). */
  const NEW_LIST = { memo: "", out_link: "", icon: 10, status: "P" };

  class Failure extends Error {
    reason: typeof SIGNED_OUT | typeof UNAVAILABLE | typeof NOT_FOUND;
    constructor(reason: typeof SIGNED_OUT | typeof UNAVAILABLE | typeof NOT_FOUND) {
      super(reason);
      this.reason = reason;
    }
  }

  const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value);

  /** One request as the page makes it. Throws a Failure; returns the parsed answer. */
  const send = async (path: string, body?: unknown): Promise<Record<string, unknown>> => {
    // Nothing is sent once the write's time is up, and no request outlives it.
    const left = deadline - Date.now();
    if (left <= 0) throw new Failure(UNAVAILABLE);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(REQUEST_TIMEOUT_MS, left));
    try {
      let response: Response;
      try {
        response = await fetch(new URL(path, window.location.origin).toString(), {
          credentials: "include",
          redirect: "manual",
          signal: controller.signal,
          ...(body === undefined
            ? {}
            : {
                method: "POST",
                headers: {
                  "content-type": "application/json",
                  "x-requested-with": "XMLHttpRequest",
                },
                body: JSON.stringify(body),
              }),
        });
      } catch {
        throw new Failure(UNAVAILABLE);
      }
      if (
        response.type === "opaqueredirect" ||
        response.status === 0 ||
        response.redirected ||
        response.status === 401 ||
        response.status === 403
      ) {
        throw new Failure(SIGNED_OUT);
      }
      if (!response.ok) throw new Failure(UNAVAILABLE);
      let raw: string;
      try {
        raw = await response.text();
      } catch {
        throw new Failure(UNAVAILABLE);
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        // A login page, not JSON.
        throw new Failure(SIGNED_OUT);
      }
      if (!isRecord(parsed)) throw new Failure(UNAVAILABLE);
      return parsed;
    } finally {
      clearTimeout(timer);
    }
  };

  const succeeded = (answer: Record<string, unknown>) =>
    isRecord(answer.status) && answer.status.code === "SUCCESS";

  /** Every favourite of a list, every page of it. */
  const favoritesIn = async (folderId: number): Promise<Record<string, unknown>[]> => {
    const all: Record<string, unknown>[] = [];
    const seen = new Set<string>();
    let nextId: string | undefined;
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const path =
        nextId === undefined
          ? `/favorite/mine/list?folderid=${folderId}`
          : `/favorite/mine/list?folderid=${folderId}&next_id=${encodeURIComponent(nextId)}`;
      const answer = await send(path);
      if (!Array.isArray(answer.favorites)) throw new Failure(UNAVAILABLE);
      for (const favorite of answer.favorites) {
        if (isRecord(favorite)) all.push(favorite);
      }
      const raw = answer.next_id;
      const more =
        (typeof raw === "number" && Number.isFinite(raw) && raw !== 0) ||
        (typeof raw === "string" && raw !== "" && raw !== "0");
      if (!more) return all;
      nextId = String(raw);
      if (seen.has(nextId)) throw new Failure(UNAVAILABLE);
      seen.add(nextId);
    }
    throw new Failure(UNAVAILABLE);
  };

  /** The keys of the places a list already holds. */
  const keysIn = async (folderId: number): Promise<Set<string>> => {
    const keys = new Set<string>();
    for (const favorite of await favoritesIn(folderId)) {
      if (favorite.key !== undefined) keys.add(String(favorite.key));
    }
    return keys;
  };

  const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

  let added = 0;
  try {
    const keepOnly = (value: unknown, fields: string[]) => {
      if (!isRecord(value)) return null;
      const kept: Record<string, unknown> = {};
      for (const field of fields) {
        if (Object.hasOwn(value, field)) kept[field] = value[field];
      }
      return kept;
    };
    if (request.op === "account" || request.op === "folder") {
      const answer = await send("/folder/list");
      if (!succeeded(answer) || !Array.isArray(answer.folders)) throw new Failure(UNAVAILABLE);
      if (answer.folders.length === 0) throw new Failure(SIGNED_OUT);
      // Whose account it is, is the app's to decide with the same rule as the sync (the domain's
      // Kakao Map adapter): this only hands over the records, trimmed to what that rule reads.
      const folders = answer.folders.map((folder) => keepOnly(folder, FOLDER_FIELDS));
      if (request.op === "account") return { ok: true, folders };
      // One list's favourites, trimmed like the full read's (a route's waypoints never leave).
      const favorites = (await favoritesIn(request.folderId)).map((f) =>
        keepOnly(f, FAVORITE_FIELDS),
      );
      return { ok: true, folders, favorites };
    }

    if (request.op === "create") {
      const answer = await send("/folder/add", { title: request.name, ...NEW_LIST });
      const folderId = isRecord(answer.req) ? answer.req.folderid : undefined;
      if (!succeeded(answer) || typeof folderId !== "number" || !Number.isSafeInteger(folderId)) {
        throw new Failure(UNAVAILABLE);
      }
      if (folderId <= 0) throw new Failure(UNAVAILABLE);
      return { ok: true, folderId };
    }

    if (request.op === "color" || request.op === "note") {
      // Read fresh, then send the favourite back as the page does: only one field differs.
      // By the favourite's own seq when the app gives it (a place can be in one list twice);
      // its place key must still match, or it's another favourite.
      const found = (await favoritesIn(request.folderId)).find(
        (f) =>
          f.key !== undefined &&
          String(f.key) === request.key &&
          (request.seq === undefined || f.seq === request.seq),
      );
      if (!found) throw new Failure(NOT_FOUND);
      const { seq, display1, display2, memo } = found;
      if (typeof seq !== "number" || typeof display1 !== "string" || typeof display2 !== "string") {
        throw new Failure(UNAVAILABLE);
      }
      // A note that can't be read as text must never be sent back as empty: that would erase it.
      if (memo !== undefined && memo !== null && typeof memo !== "string") {
        throw new Failure(UNAVAILABLE);
      }
      // The note was changed in Kakao Map since magomap last knew it: write nothing, hand it back.
      if (request.op === "note" && request.expected !== undefined && request.overwrite !== true) {
        const plainNote = (text: unknown) =>
          typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "";
        if (plainNote(memo) !== plainNote(request.expected)) {
          return {
            ok: false,
            error: "note_changed",
            current: typeof memo === "string" ? memo : "",
          };
        }
      }
      const colour = request.op === "color" ? request.color : found.color;
      if (typeof colour !== "string") throw new Failure(UNAVAILABLE);
      const answer = await send("/favorite/update", {
        datas: [
          {
            seq,
            display1,
            display2,
            color: colour,
            memo: request.op === "note" ? request.note : (memo ?? ""),
          },
        ],
      });
      const results = Array.isArray(answer.data) ? answer.data : [];
      const done = results.some(
        (r) => isRecord(r) && isRecord(r.status) && r.status.code === "SUCCESS",
      );
      if (!succeeded(answer) || !done) throw new Failure(UNAVAILABLE);
      // Kakao may store line breaks or edge spaces its own way: compare without them.
      const plain = (text: unknown) =>
        typeof text === "string" ? text.replace(/\r\n?/g, "\n").trim() : "";
      const matches = (again: Record<string, unknown>) =>
        request.op === "color"
          ? String(again.color) === request.color
          : plain(again.memo) === plain(request.note);
      // Verify by reading it again, a few short tries (the page's own list can lag a moment).
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0) await pause(300);
        const again = (await favoritesIn(request.folderId)).find((f) => f.seq === seq);
        if (again && matches(again)) return { ok: true };
      }
      throw new Failure(UNAVAILABLE);
    }

    // Add and remove: only in one of her own lists. Kakao would refuse another's list anyway; this makes
    // sure of it before anything is sent. The rule is the domain's Kakao Map adapter's: a list
    // without Kakao's `subscribe` flag is hers, and a flagged one (followed, or her own public
    // one) is hers when it carries the owner id her unflagged lists carry, or names only the
    // map_user_id they pair with her kakao_map_user_id.
    const flagged = (value: unknown) => {
      if (value == null || value === false) return false;
      const text = String(value).trim().toLowerCase();
      return text !== "" && text !== "0" && text !== "n" && text !== "false";
    };
    const ownerOf = (folder: Record<string, unknown>): string | undefined => {
      const kakaoId =
        typeof folder.kakao_map_user_id === "string" ? folder.kakao_map_user_id.trim() : "";
      if (kakaoId !== "") return kakaoId;
      const mapId = folder.map_user_id;
      const text =
        typeof mapId === "string" || typeof mapId === "number" ? String(mapId).trim() : "";
      return text === "" ? undefined : text;
    };
    const isHers = async () => {
      const answer = await send("/folder/list");
      if (!succeeded(answer) || !Array.isArray(answer.folders)) throw new Failure(UNAVAILABLE);
      const live = answer.folders.filter((f) => isRecord(f) && f.status !== "D") as Record<
        string,
        unknown
      >[];
      const target = live.find((f) => f.folderid === request.folderId);
      if (!target) return false;
      if (!flagged(target.subscribe)) return true;
      const owner = ownerOf(target);
      if (owner === undefined) return false;
      const mine = live.filter((f) => !flagged(f.subscribe));
      if (mine.some((f) => ownerOf(f) === owner)) return true;
      // Her own public list may name only her map_user_id, which her own lists pair with her
      // kakao_map_user_id (the sync's alias). Only for a list that names no kakao_map_user_id.
      const kakaoIdOf = (f: Record<string, unknown>) =>
        typeof f.kakao_map_user_id === "string" ? f.kakao_map_user_id.trim() : "";
      if (kakaoIdOf(target) !== "") return false;
      return mine.some(
        (f) =>
          kakaoIdOf(f) !== "" &&
          (typeof f.map_user_id === "string" || typeof f.map_user_id === "number") &&
          String(f.map_user_id).trim() === owner,
      );
    };
    // A list made a moment ago may not be in Kakao's list yet: a few short tries.
    let hers = false;
    for (let attempt = 0; attempt < 3 && !hers; attempt += 1) {
      if (attempt > 0) await pause(300);
      hers = await isHers();
    }
    if (!hers) throw new Failure(NOT_FOUND);

    if (request.op === "remove") {
      // That favourite, with that place key, or nothing is sent.
      const found = (await favoritesIn(request.folderId)).find(
        (f) => f.seq === request.seq && f.key !== undefined && String(f.key) === request.key,
      );
      if (!found) throw new Failure(NOT_FOUND);
      const answer = await send("/favorite/remove", { seqs: [request.seq] });
      if (!succeeded(answer)) throw new Failure(UNAVAILABLE);
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (attempt > 0) await pause(300);
        if (!(await favoritesIn(request.folderId)).some((f) => f.seq === request.seq)) {
          return { ok: true };
        }
      }
      throw new Failure(UNAVAILABLE);
    }

    // Only what the list doesn't hold yet, so running it again adds nothing.
    const present = await keysIn(request.folderId);
    const toAdd: WritePlace[] = [];
    for (const place of request.places) {
      if (present.has(place.key)) continue;
      present.add(place.key);
      toAdd.push(place);
    }
    const skipped = request.places.length - toAdd.length;
    for (let start = 0; start < toAdd.length; start += BATCH_SIZE) {
      const batch = toAdd.slice(start, start + BATCH_SIZE);
      const answer = await send("/favorite/add", {
        datas: batch.map((place) => ({
          type: "place",
          key: Number(place.key),
          display1: place.title,
          display2: place.address,
          x: place.x,
          y: place.y,
          color: place.color ?? DEFAULT_COLOR,
          memo: "",
          folderid: request.folderId,
        })),
      });
      const results = Array.isArray(answer.data) ? answer.data : [];
      const done = results.filter(
        (r) => isRecord(r) && isRecord(r.status) && r.status.code === "SUCCESS",
      ).length;
      added += done;
      if (!succeeded(answer) || done !== batch.length) throw new Failure(UNAVAILABLE);
    }
    return { ok: true, added, skipped };
  } catch (error) {
    const reason = error instanceof Failure ? error.reason : UNAVAILABLE;
    return request.op === "add"
      ? { ok: false, error: reason, added }
      : { ok: false, error: reason };
  }
}
