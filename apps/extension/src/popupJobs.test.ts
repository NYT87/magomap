import { describe, expect, it } from "vitest";
import type { ReadAnswer, WriteAnswer } from "./background";
import type { ApiResult } from "./magomapApi";
import { createPopupJobs, type JobsDeps } from "./popupJobs";
import type { WriteRequest } from "./writeList";

const K = "26338954";
const TAB = 7;
const NOW = 1_800_000_000_000;

/** Her own list (11), a followed one (12), her own public list Kakao flags (13), her empty list (14). */
const folders = [
  {
    folderid: 11,
    title: "제주",
    status: "O",
    subscribe: "N",
    kakao_map_user_id: "km-1",
    map_user_id: "m-1",
  },
  { folderid: 12, title: "남의 리스트", status: "O", subscribe: "Y", kakao_map_user_id: "km-2" },
  { folderid: 13, title: "공개 리스트", status: "O", subscribe: "Y", map_user_id: "m-1" },
  { folderid: 14, title: "빈 리스트", status: "O", subscribe: "N", kakao_map_user_id: "km-1" },
];
const fav = (seq: number, key: string, memo = "") => ({
  seq,
  key,
  type: "PLACE",
  display1: "협재 카페",
  display2: "제주 한림읍",
  memo,
  color: "03",
  x: 421032,
  y: 1120559,
});

function readOf(favorites: Record<string, unknown[]>): ReadAnswer {
  return {
    ok: true,
    start: {
      folders,
      counts: folders.map((f) => ({
        folderid: f.folderid,
        itemCount: favorites[String(f.folderid)]?.length ?? 0,
        ...(f.folderid === 11 ? { firstDisplay2: "제주 한림읍" } : {}),
      })),
    },
    favorites,
  };
}

function memory() {
  const data: Record<string, unknown> = {};
  return {
    data,
    get: async (key: string) => (key in data ? { [key]: data[key] } : {}),
    set: async (items: Record<string, unknown>) => {
      Object.assign(data, items);
    },
    remove: async (key: string) => {
      delete data[key];
    },
  };
}

type Route = (body: unknown) => ApiResult;

function setup(
  o: {
    url?: string;
    title?: string;
    place?: unknown;
    reads?: ReadAnswer[];
    write?: (r: WriteRequest) => WriteAnswer;
    /** Answers to one-list reads, in order; the last one repeats. Default: from the first read. */
    folderReads?: WriteAnswer[];
    routes?: Record<string, Route>;
    signedIn?: boolean;
  } = {},
) {
  const log: string[] = [];
  const reads = [
    ...(o.reads ?? [readOf({ "11": [fav(1, K, "a")], "12": [fav(2, K)], "13": [], "14": [] })]),
  ];
  const session = memory();
  const local = memory();
  const badge: string[] = [];
  const routes: Record<string, Route> = {
    "POST /api/import/kakao-map/account": () => ({ ok: true, status: 200, body: { ok: true } }),
    "POST /api/kakao-notes": (b) => ({
      ok: true,
      status: 200,
      body: (b as { check?: boolean }).check ? { allowed: true } : { updated: true },
    }),
    "POST /api/import/kakao-map/place": () => ({
      ok: true,
      status: 200,
      body: { placeId: `p_kakao_${K}`, removed: 0 },
    }),
    "GET /api/places/kakao/26338954": () => ({
      ok: true,
      status: 200,
      body: { placeId: `p_kakao_${K}`, links: [], visitNotes: [] },
    }),
    "GET /api/me": () => ({
      ok: true,
      status: 200,
      body: { userId: "u1", displayName: "수지", identities: [{ provider: "kakao" }] },
    }),
    "POST /api/sync/push": (b) => ({
      ok: true,
      status: 200,
      body: {
        results: (b as { mutations: { mutationId: string }[] }).mutations.map((m) => ({
          mutationId: m.mutationId,
          status: "applied",
        })),
      },
    }),
    ...o.routes,
  };
  const bodies: Record<string, unknown[]> = {};
  const deps: JobsDeps = {
    tabInfo: async () => {
      return { url: o.url ?? "https://map.kakao.com/", title: o.title ?? "" };
    },
    findPlace: async (tabId) => {
      log.push(`find ${tabId}`);
      return o.place === undefined
        ? { href: `https://place.map.kakao.com/${K}`, title: "협재 카페" }
        : o.place;
    },
    readTab: async (tabId) => {
      log.push(`read ${tabId}`);
      // Each read takes the next answer; the last one repeats.
      return (reads.length > 1 ? reads.shift() : reads[0]) as ReadAnswer;
    },
    writeTab: async (tabId, request) => {
      log.push(`write ${tabId} ${request.op}`);
      if (request.op === "folder") {
        const queue = o.folderReads;
        if (queue && queue.length > 0) {
          return (queue.length > 1 ? queue.shift() : queue[0]) as WriteAnswer;
        }
        const first = reads[0];
        return first?.ok
          ? {
              ok: true,
              folders: first.start.folders,
              favorites: first.favorites[String(request.folderId)] ?? [],
            }
          : { ok: false, error: "kakao_unavailable" };
      }
      return o.write
        ? o.write(request)
        : request.op === "add"
          ? { ok: true, added: 1, skipped: 0 }
          : { ok: true };
    },
    session,
    local,
    setBadge: async (text) => {
      badge.push(text);
    },
    magomap: {
      session: async () =>
        o.signedIn === false
          ? null
          : { token: "t", expiresAt: NOW * 2, userId: "u1", kakaoUserId: "4897793509" },
      request: async (path, init = {}) => {
        const method = init.method ?? "GET";
        const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
        const name = `${method} ${path}`;
        log.push(name + (body?.check ? " check" : ""));
        bodies[name] = [...(bodies[name] ?? []), body];
        if (o.signedIn === false) return { ok: false, error: "signed_out" };
        const route = routes[name];
        return route ? route(body) : { ok: true, status: 404, body: { error: "not_found" } };
      },
      signIn: async () => ({ ok: true }),
      signOut: async () => undefined,
    },
    now: () => NOW,
    version: "0.1.9",
    uuid: () => "0b6f4a8e-2c1d-4e5f-8a9b-0c1d2e3f4a5b",
  };
  return { jobs: createPopupJobs(deps), log, session, local, badge, bodies };
}

describe("popup state", () => {
  it("state reads the given tab only", async () => {
    const { jobs, log } = setup();
    await jobs.state(TAB);
    expect(log.filter((l) => /^(find|read) /.test(l))).toEqual([`find ${TAB}`, `read ${TAB}`]);
  });

  it("signed out, state checks nothing in the tab: sign-in comes first", async () => {
    const { jobs, log } = setup({ signedIn: false });
    expect(await jobs.state(TAB)).toEqual({
      signedIn: false,
      place: null,
      kakao: null,
      pending: false,
    });
    expect(log.some((l) => l.startsWith("find") || l.startsWith("read"))).toBe(false);
  });

  it("says when the tab's Kakao Map isn't the one linked to the extension's magomap account", async () => {
    const issue = {
      error: "kakao_account_mismatch",
      account: { nickname: "지은", idTail: "ab12" },
      bound: { nickname: "수지", idTail: "cd34" },
    };
    const { jobs } = setup({
      routes: {
        "POST /api/import/kakao-map/account": () => ({ ok: true, status: 409, body: issue }),
      },
    });
    expect((await jobs.state(TAB)).accountIssue).toEqual(issue);
  });

  it("no account issue when they match, or when magomap can't be reached", async () => {
    expect((await setup().jobs.state(TAB)).accountIssue).toBeUndefined();
    const { jobs } = setup({
      routes: {
        "POST /api/import/kakao-map/account": () => ({ ok: false, error: "unavailable" }),
      },
    });
    expect((await jobs.state(TAB)).accountIssue).toBeUndefined();
  });

  it("state on a non-Kakao tab is null and reads nothing", async () => {
    const { jobs, log } = setup({ url: "https://example.com/" });
    expect(await jobs.state(TAB)).toEqual({
      signedIn: true,
      place: null,
      kakao: null,
      pending: false,
    });
    expect(log.some((l) => l.startsWith("read") || l.startsWith("find"))).toBe(false);
  });

  it("state with no open place is null and reads nothing", async () => {
    const { jobs, log } = setup({ place: null });
    expect((await jobs.state(TAB)).place).toBeNull();
    expect(log.some((l) => l.startsWith("read"))).toBe(false);
  });

  it("shows each list holding the place; own is decided by the bound account's id or alias, not subscribe", async () => {
    const { jobs } = setup({
      reads: [readOf({ "11": [fav(1, K, "a")], "12": [fav(2, K)], "13": [fav(3, K)], "14": [] })],
    });
    const state = await jobs.state(TAB);
    expect(state.place).toEqual({ key: K, title: "협재 카페" });
    expect(state.kakao).toEqual({
      readAt: NOW,
      lists: [
        { folderId: 11, name: "제주", color: "03", own: true, seq: 1, memo: "a" },
        { folderId: 12, name: "남의 리스트", color: "03", own: false, seq: 2, memo: "" },
        { folderId: 13, name: "공개 리스트", color: "03", own: true, seq: 3, memo: "" },
      ],
      candidates: [{ folderId: 14, name: "빈 리스트" }],
    });
  });

  it("a place in none of her lists has no candidates", async () => {
    const { jobs } = setup({ reads: [readOf({ "11": [], "12": [], "13": [], "14": [] })] });
    const state = await jobs.state(TAB);
    expect(state.kakao).toMatchObject({ lists: [], candidates: [] });
  });

  it("the read is cached per tab and reused", async () => {
    const { jobs, log } = setup();
    await jobs.state(TAB);
    await jobs.state(TAB);
    expect(log.filter((l) => l.startsWith("read")).length).toBe(1);
    await jobs.state(TAB, { refresh: true });
    expect(log.filter((l) => l.startsWith("read")).length).toBe(2);
  });

  it("a Kakao read error is shown, not cached", async () => {
    const { jobs, log } = setup({ reads: [{ ok: false, error: "kakao_signed_out" }] });
    expect((await jobs.state(TAB)).kakao).toEqual({ error: "kakao_signed_out" });
    await jobs.state(TAB);
    expect(log.filter((l) => l.startsWith("read")).length).toBe(2);
  });
});

describe("an address pin (no place id)", () => {
  const card = { address: "인천 남동구 구월동 1285", road: "인천 남동구 호구포로 764" };
  const addressFav = {
    seq: 5,
    key: "N34923295",
    type: "ADDRESS",
    // She renamed it; the address line still matches the card's road address.
    display1: "우리 사무실",
    display2: "인천 남동구 호구포로 764",
    memo: "3층",
    color: "06",
    x: 421000,
    y: 1120000,
  };

  it("is matched to her address favourite by either line of the card", async () => {
    const { jobs } = setup({
      place: card,
      reads: [readOf({ "11": [addressFav], "12": [], "13": [], "14": [] })],
    });
    const state = await jobs.state(TAB);
    expect(state.place).toEqual({ key: "N34923295", title: "인천 남동구 구월동 1285" });
    expect(state.kakao).toMatchObject({
      lists: [{ folderId: 11, seq: 5, memo: "3층", own: true }],
      // An add sends a numeric place id: not offered for an address.
      candidates: [],
    });
  });

  // As Kakao stored her 구월동 1285 favourite: in English, with its own point.
  const english = {
    seq: 7,
    key: "J149809285",
    type: "ADDRESS",
    display1: "1285 Guwol-dong, Namdong-gu, Incheon",
    display2: "764 Hogupo-ro",
    memo: "",
    color: "01",
    x: 437860,
    y: 1097600,
  };
  const card1285 = { address: "인천 남동구 구월동 1285", road: "인천 남동구 호구포로 764" };

  it("is matched by the clicked point, whatever language the favourite is in", async () => {
    const { jobs } = setup({
      place: { ...card1285, x: 437863, y: 1097602 },
      reads: [readOf({ "0": [], "11": [english, addressFav], "12": [], "13": [], "14": [] })],
    });
    expect((await jobs.state(TAB)).place).toEqual({
      key: "J149809285",
      title: "인천 남동구 구월동 1285",
    });
  });

  it("without a point, an English favourite matches by the numbers on both lines", async () => {
    const { jobs } = setup({
      place: card1285,
      reads: [readOf({ "11": [english], "12": [], "13": [], "14": [] })],
    });
    expect((await jobs.state(TAB)).place?.key).toBe("J149809285");
  });

  it("two favourites matching the numbers: neither is guessed", async () => {
    const twin = { ...english, seq: 8, key: "J999", display1: "1285 Other-dong, Seoul" };
    const { jobs } = setup({
      place: card1285,
      reads: [readOf({ "11": [english, twin], "12": [], "13": [], "14": [] })],
    });
    const state = await jobs.state(TAB);
    expect(state.place).toBeNull();
    expect(state.unsaved).toBe("인천 남동구 구월동 1285");
  });

  it("a point far from every favourite falls back to the text", async () => {
    const { jobs } = setup({
      place: { ...card, x: 1, y: 1 },
      reads: [readOf({ "11": [addressFav], "12": [], "13": [], "14": [] })],
    });
    expect((await jobs.state(TAB)).place?.key).toBe("N34923295");
  });

  it("an address in none of her lists shows its name, with nothing to edit", async () => {
    const { jobs } = setup({
      place: card,
      reads: [readOf({ "11": [fav(1, K)], "12": [], "13": [], "14": [] })],
    });
    expect(await jobs.state(TAB)).toEqual({
      signedIn: true,
      place: null,
      unsaved: "인천 남동구 구월동 1285",
      kakao: null,
      pending: false,
    });
  });

  it("edits the address favourite's note by its docid", async () => {
    let sent: WriteRequest | undefined;
    const { jobs } = setup({
      place: card,
      reads: [readOf({ "11": [addressFav], "12": [], "13": [], "14": [] })],
      write: (r) => {
        sent = r;
        return { ok: true };
      },
    });
    await jobs.state(TAB);
    expect(
      (
        await jobs.edit(TAB, "N34923295", {
          op: "note",
          folderId: 11,
          seq: 5,
          note: "4층",
          expected: "3층",
        })
      ).ok,
    ).toBe(true);
    expect(sent).toMatchObject({ op: "note", key: "N34923295", seq: 5, note: "4층" });
  });
});

describe("a place page (place.map.kakao.com)", () => {
  const PAGE = `https://place.map.kakao.com/${K}`;

  it("gives the place from its URL and title, and reads in a Kakao Map tab", async () => {
    const { jobs, log } = setup({ url: PAGE, title: "협재 카페 | 카카오맵" });
    const state = await jobs.state(TAB);
    expect(state.place).toEqual({ key: K, title: "협재 카페" });
    expect(state.kakao).toMatchObject({ lists: [{ folderId: 11 }, { folderId: 12 }] });
    expect(log).toContain("read kakao");
    expect(log.some((l) => l.startsWith("find"))).toBe(false);
    expect(log).not.toContain(`read ${TAB}`);
  });

  it("edits from a place page read and write in a Kakao Map tab", async () => {
    const { jobs, log } = setup({ url: PAGE, title: "협재 카페 | 카카오맵" });
    await jobs.state(TAB);
    log.length = 0;
    expect(await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 })).toEqual({
      ok: true,
      synced: true,
    });
    expect(log.filter((l) => l.startsWith("write"))).toEqual([
      "write kakao folder",
      "write kakao remove",
      "write kakao folder",
    ]);
  });

  it("a page that isn't Kakao Map or a place page gives no place", async () => {
    const { jobs } = setup({ url: "https://place.map.kakao.com/", title: "" });
    expect((await jobs.state(TAB)).place).toBeNull();
  });
});

describe("Kakao edits", () => {
  it("note edit: write to Kakao, re-read that list, place sync, then record the edit", async () => {
    const { jobs, log, bodies } = setup();
    await jobs.state(TAB);
    log.length = 0;
    expect(
      await jobs.edit(TAB, K, { op: "note", folderId: 11, seq: 1, note: "b", expected: "a" }),
    ).toEqual({ ok: true, synced: true });
    expect(log).toEqual([
      `write ${TAB} folder`,
      `write ${TAB} note`,
      `write ${TAB} folder`,
      "POST /api/import/kakao-map/place",
      "POST /api/kakao-notes",
    ]);
    expect(bodies["POST /api/kakao-notes"]?.[0]).toEqual({
      listId: "l_kakao_11",
      itemId: "i_kakao_11_1",
      note: "b",
    });
  });

  it("a note edit writes to Kakao even when magomap can't be reached, and stays pending", async () => {
    const { jobs, log, local } = setup({
      routes: {
        "POST /api/import/kakao-map/place": () => ({ ok: false, error: "unavailable" }),
        "POST /api/kakao-notes": () => ({ ok: false, error: "unavailable" }),
      },
    });
    await jobs.state(TAB);
    expect(
      await jobs.edit(TAB, K, { op: "note", folderId: 11, seq: 1, note: "b", expected: "a" }),
    ).toEqual({ ok: true, synced: false });
    expect(log).toContain(`write ${TAB} note`);
    expect(local.data.pending).toEqual([K]);
  });

  it("an edit on a followed list is refused not_owner before anything is sent", async () => {
    const { jobs, log } = setup();
    await jobs.state(TAB);
    log.length = 0;
    expect(await jobs.edit(TAB, K, { op: "remove", folderId: 12, seq: 2 })).toEqual({
      ok: false,
      error: "not_owner",
    });
    // Only the fresh read of that list: no magomap call, nothing written to Kakao.
    expect(log).toEqual([`write ${TAB} folder`]);
  });

  it("a Kakao Map account that isn't linked to her magomap still gets the edit, and says magomap wasn't updated", async () => {
    const { jobs, log, local } = setup({
      routes: {
        "POST /api/import/kakao-map/place": () => ({
          ok: true,
          status: 409,
          body: { error: "kakao_account_mismatch" },
        }),
      },
    });
    await jobs.state(TAB);
    expect(await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 })).toEqual({
      ok: true,
      synced: false,
      why: "kakao_account_mismatch",
    });
    expect(log).toContain(`write ${TAB} remove`);
    // Retrying can't help: nothing stays pending.
    expect(local.data.pending).toEqual([]);
  });

  it("signed out of magomap, the edit still writes to Kakao and stays pending", async () => {
    const { jobs, log, local } = setup({ signedIn: false });
    await jobs.state(TAB);
    expect(await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 })).toEqual({
      ok: true,
      synced: false,
      why: "signed_out",
    });
    expect(log).toContain(`write ${TAB} remove`);
    expect(local.data.pending).toEqual([K]);
  });

  it("add copies the place from one of its favourites into her list", async () => {
    let sent: WriteRequest | undefined;
    const { jobs } = setup({
      write: (r) => {
        sent = r;
        return { ok: true, added: 1, skipped: 0 };
      },
    });
    await jobs.state(TAB);
    expect((await jobs.edit(TAB, K, { op: "add", folderId: 14 })).ok).toBe(true);
    expect(sent).toEqual({
      op: "add",
      folderId: 14,
      places: [
        { key: K, title: "협재 카페", address: "제주 한림읍", x: 421032, y: 1120559, color: "03" },
      ],
    });
  });

  it("a failed place sync after a Kakao write answers synced:false, adds the key to pending and sets the badge", async () => {
    const { jobs, local, badge } = setup({
      routes: {
        "POST /api/import/kakao-map/place": () => ({
          ok: true,
          status: 409,
          body: { error: "busy" },
        }),
      },
    });
    await jobs.state(TAB);
    expect(await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 })).toEqual({
      ok: true,
      synced: false,
    });
    expect(local.data.pending).toEqual([K]);
    expect(badge.at(-1)).toBe("!");
  });

  it("the place is marked pending before Kakao is written, so a worker stopping mid-edit is retried", async () => {
    let pendingAtWrite: unknown;
    const { jobs, local } = setup({
      write: () => {
        pendingAtWrite = local.data.pending;
        return { ok: true };
      },
    });
    await jobs.state(TAB);
    await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 });
    expect(pendingAtWrite).toEqual([K]);
  });

  it("an edit reads the list fresh, so the place sync carries the tab's live Kakao account", async () => {
    const other = readOf({ "11": [fav(1, K, "a")], "12": [], "13": [], "14": [] });
    if (other.ok) {
      other.start.folders = folders.map((f) => ({ ...f, kakao_map_user_id: "km-other" }));
    }
    const { jobs, bodies } = setup({
      folderReads: [
        other.ok
          ? { ok: true, folders: other.start.folders, favorites: [fav(1, K, "a")] }
          : { ok: false, error: "kakao_unavailable" },
      ],
    });
    await jobs.state(TAB);
    await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 });
    const checked = bodies["POST /api/import/kakao-map/place"]?.[0] as {
      folders: { kakao_map_user_id?: string }[];
    };
    expect(checked.folders[0]?.kakao_map_user_id).toBe("km-other");
  });

  it("a failed read after the write keeps pending, and the next state never syncs from the read before the edit", async () => {
    const before = readOf({ "11": [fav(1, K, "a")], "12": [], "13": [], "14": [] });
    const failed: ReadAnswer = { ok: false, error: "kakao_unavailable" };
    const { jobs, local, log, session } = setup({
      reads: [before, failed],
      folderReads: [
        before.ok
          ? { ok: true, folders: before.start.folders, favorites: [fav(1, K, "a")] }
          : { ok: false, error: "kakao_unavailable" },
        { ok: false, error: "kakao_unavailable" },
      ],
    });
    await jobs.state(TAB);
    expect(await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 })).toEqual({
      ok: true,
      synced: false,
    });
    expect(session.data[`read:${TAB}`]).toBeUndefined();
    log.length = 0;
    await jobs.state(TAB);
    expect(log).not.toContain("POST /api/import/kakao-map/place");
    expect(local.data.pending).toEqual([K]);
  });

  it("an edit reads only the edited list, and its place sync covers only that list", async () => {
    const { jobs, log, bodies } = setup({
      reads: [
        readOf({ "11": [fav(1, K, "a"), fav(9, "555")], "12": [fav(2, K)], "13": [], "14": [] }),
      ],
    });
    await jobs.state(TAB);
    log.length = 0;
    await jobs.edit(TAB, K, { op: "note", folderId: 11, seq: 1, note: "b", expected: "a" });
    expect(log.some((l) => l.startsWith("read"))).toBe(false);
    expect(bodies["POST /api/import/kakao-map/place"]?.[0]).toMatchObject({
      key: K,
      favorites: { "11": [fav(1, K, "a")] },
      counts: [{ folderid: 11, firstDisplay2: "제주 한림읍" }],
      covered: [11],
    });
  });

  it("a Kakao write that fails leaves nothing pending", async () => {
    const { jobs, local, badge } = setup({
      write: () => ({ ok: false, error: "kakao_unavailable" }),
    });
    await jobs.state(TAB);
    expect(await jobs.edit(TAB, K, { op: "remove", folderId: 11, seq: 1 })).toEqual({
      ok: false,
      error: "kakao_unavailable",
    });
    expect(local.data.pending ?? []).toEqual([]);
    expect(badge.at(-1) ?? "").toBe("");
  });

  it("the next state for a pending key retries the sync and clears pending on success", async () => {
    const { jobs, local, log, badge } = setup();
    await local.set({ pending: [K] });
    const state = await jobs.state(TAB);
    expect(log).toContain("POST /api/import/kakao-map/place");
    expect(state.pending).toBe(false);
    expect(local.data.pending).toEqual([]);
    expect(badge.at(-1)).toBe("");
  });

  it("the place sync payload has only this key's favourites and every folder the read covered", async () => {
    const { jobs, bodies } = setup({
      reads: [readOf({ "11": [fav(1, K), fav(9, "555")], "12": [fav(2, K)], "13": [], "14": [] })],
    });
    await jobs.state(TAB);
    await jobs.syncPlace(TAB, K);
    expect(bodies["POST /api/import/kakao-map/place"]?.[0]).toEqual({
      key: K,
      folders,
      favorites: { "11": [fav(1, K)], "12": [fav(2, K)] },
      counts: [{ folderid: 11, firstDisplay2: "제주 한림읍" }, { folderid: 12 }],
      covered: [11, 12, 13, 14],
      readAgeMs: 0,
    });
  });
});

describe("links and diary notes", () => {
  it("addLink pushes a links mutation with a new uuid, the place id and clientUpdatedAt", async () => {
    const { jobs, bodies } = setup();
    expect(await jobs.addLink(TAB, K, "https://blog.example/cafe", "후기")).toEqual({ ok: true });
    expect(bodies["POST /api/sync/push"]?.[0]).toEqual({
      mutations: [
        {
          mutationId: "0b6f4a8e-2c1d-4e5f-8a9b-0c1d2e3f4a5b",
          table: "links",
          op: "upsert",
          id: "0b6f4a8e-2c1d-4e5f-8a9b-0c1d2e3f4a5b",
          row: {
            id: "0b6f4a8e-2c1d-4e5f-8a9b-0c1d2e3f4a5b",
            placeId: `p_kakao_${K}`,
            url: "https://blog.example/cafe",
            title: "후기",
            createdAt: NOW,
            updatedAt: NOW,
            deletedAt: null,
          },
          clientUpdatedAt: NOW,
        },
      ],
    });
  });

  it("addLink refuses a link that isn't http or https", async () => {
    const { jobs, bodies } = setup();
    expect(await jobs.addLink(TAB, K, "javascript:alert(1)")).toEqual({
      ok: false,
      error: "invalid",
    });
    expect(bodies["POST /api/sync/push"]).toBeUndefined();
  });

  it("addNote pushes a visit_notes mutation of her own", async () => {
    const { jobs, bodies } = setup();
    expect(await jobs.addNote(TAB, K, "맛있었다", "2026-11-29")).toEqual({ ok: true });
    const pushed = bodies["POST /api/sync/push"]?.[0] as
      | { mutations: { table: string; row: unknown }[] }
      | undefined;
    const m = pushed?.mutations[0];
    expect(m?.table).toBe("visit_notes");
    expect(m?.row).toEqual({
      id: "0b6f4a8e-2c1d-4e5f-8a9b-0c1d2e3f4a5b",
      placeId: `p_kakao_${K}`,
      visitedOn: "2026-11-29",
      body: "맛있었다",
      origin: "user",
      originKey: null,
      editedByUser: false,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
    });
  });

  it("addNote for a place not in magomap but in one of her lists runs a place sync first", async () => {
    let known = false;
    const { jobs, log } = setup({
      routes: {
        "GET /api/places/kakao/26338954": () => ({
          ok: true,
          status: 200,
          body: { placeId: known ? `p_kakao_${K}` : null, links: [], visitNotes: [] },
        }),
        "POST /api/import/kakao-map/place": () => {
          known = true;
          return { ok: true, status: 200, body: { placeId: `p_kakao_${K}`, removed: 0 } };
        },
      },
    });
    expect(await jobs.addNote(TAB, K, "맛있었다")).toEqual({ ok: true });
    expect(log.indexOf("POST /api/import/kakao-map/place")).toBeLessThan(
      log.indexOf("POST /api/sync/push"),
    );
  });

  it("addNote for a place in none of her lists is not_in_magomap", async () => {
    const { jobs } = setup({
      reads: [readOf({ "11": [], "12": [], "13": [], "14": [] })],
      routes: {
        "GET /api/places/kakao/26338954": () => ({
          ok: true,
          status: 200,
          body: { placeId: null, links: [], visitNotes: [] },
        }),
      },
    });
    expect(await jobs.addNote(TAB, K, "맛있었다")).toEqual({ ok: false, error: "not_in_magomap" });
  });

  it("a rejected push is reported, not taken as saved", async () => {
    const { jobs } = setup({
      routes: {
        "POST /api/sync/push": (b) => ({
          ok: true,
          status: 200,
          body: {
            results: (b as { mutations: { mutationId: string }[] }).mutations.map((m) => ({
              mutationId: m.mutationId,
              status: "rejected",
              reason: "invalid",
            })),
          },
        }),
      },
    });
    expect(await jobs.addNote(TAB, K, "맛있었다")).toEqual({ ok: false, error: "invalid" });
  });

  it("the magomap part answers her links and notes, or why not", async () => {
    expect(await setup().jobs.magomap(K)).toEqual({
      ok: true,
      placeId: `p_kakao_${K}`,
      links: [],
      visitNotes: [],
    });
    expect(await setup({ signedIn: false }).jobs.magomap(K)).toEqual({
      ok: false,
      error: "signed_out",
    });
  });
});

describe("the account page", () => {
  it("answers her name, the end of the Kakao account the extension signed in with, and the version", async () => {
    expect(await setup().jobs.account()).toEqual({
      ok: true,
      name: "수지",
      kakaoTail: "3509",
      version: "0.1.9",
    });
  });

  it("signed out has nothing to show", async () => {
    expect(await setup({ signedIn: false }).jobs.account()).toEqual({
      ok: false,
      error: "signed_out",
      version: "0.1.9",
    });
  });
});
