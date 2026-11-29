// The one-place sync (issue #98): after a Kakao edit from the extension's popup, the place's
// favourites in every folder the read covered are merged into magomap through a partial run.
import { env } from "cloudflare:workers";
import { dbFromD1 } from "@magomap/db/d1";
import { beforeEach, describe, expect, it } from "vitest";
import { call, devLogin, type TestEnv } from "./helpers";

const RUNS = "/api/import/kakao-map/runs";
const PLACE = "/api/import/kakao-map/place";
const DEV: Partial<TestEnv> = { ALLOW_DEV_UPLOAD: "true" };

type Raw = Record<string, unknown>;
const ownFolder = (folderid: number, account: string): Raw => ({
  folderid,
  title: `리스트 ${folderid}`,
  status: "O",
  subscribe: "N",
  kakao_map_user_id: account,
  nickname: "수지",
  favorite_cnt: 1,
});
const favorite = (seq: number, key: string, extra: Raw = {}): Raw => ({
  seq,
  key,
  type: "PLACE",
  display1: `장소 ${seq}`,
  display2: "제주 애월읍",
  lat: 33.4627,
  lon: 126.3095,
  color: "01",
  ...extra,
});
const post = (cookie: string, body: unknown) => ({
  method: "POST",
  headers: { "content-type": "application/json", cookie },
  body: JSON.stringify(body),
});

// Kakao lists and places are shared rows, so every test gets its own folders and place.
let world = 0;
let F1 = 0;
let F2 = 0;
let K = "";
beforeEach(() => {
  world += 1;
  F1 = 1000 + world * 10 + 1;
  F2 = 1000 + world * 10 + 2;
  K = String(26338000 + world);
});
/** Her two own folders, in a Kakao Map account named after her magomap test user. */
const foldersOf = (user: string) => [ownFolder(F1, `km-${user}`), ownFolder(F2, `km-${user}`)];

/** A whole sync, confirming the account (binds it). */
async function fullSync(user: string, cookie: string, favorites: Record<number, Raw[]>) {
  const folders = foldersOf(user);
  const started = await call(
    RUNS,
    post(cookie, {
      folders,
      counts: folders.map((f) => ({
        folderid: f.folderid as number,
        itemCount: favorites[f.folderid as number]?.length ?? 0,
        firstDisplay2: "제주 애월읍",
      })),
      confirmAccount: `km-${user}`,
    }),
    DEV,
  );
  expect(started.status).toBe(200);
  const { runId, lists } = (await started.json()) as {
    runId: string;
    lists: { externalId: string }[];
  };
  for (const l of lists) {
    const all = favorites[Number(l.externalId)] ?? [];
    const page = await call(
      `${RUNS}/${runId}/lists/${encodeURIComponent(l.externalId)}/pages/0`,
      post(cookie, { favorites: all }),
      DEV,
    );
    expect(page.status).toBe(200);
    await call(
      `/api/import/runs/${runId}/lists/${encodeURIComponent(l.externalId)}/finish`,
      post(cookie, {}),
      DEV,
    );
  }
  expect((await call(`/api/import/runs/${runId}/complete`, post(cookie, {}), DEV)).status).toBe(
    200,
  );
  return runId;
}

const placeSync = (cookie: string, body: Raw) => call(PLACE, post(cookie, body), DEV);

/** This place's live memberships, by Kakao folder id, with their notes. */
async function memberships(placeId: string) {
  const db = dbFromD1(env.DB);
  const rows = await db.kysely
    .selectFrom("list_items")
    .innerJoin("lists", "lists.id", "list_items.list_id")
    .select(["lists.external_id", "list_items.provider_note", "list_items.removed_at_provider"])
    .where("list_items.place_id", "=", placeId)
    .execute();
  return Object.fromEntries(
    rows.map((r) => [r.external_id, { note: r.provider_note, removed: r.removed_at_provider }]),
  );
}

describe("the one-place Kakao sync", () => {
  it("imports a place magomap doesn't have", async () => {
    const cookie = await devLogin("place-1");
    await fullSync("place-1", cookie, { [F1]: [favorite(1, "1001")], [F2]: [] });
    const res = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-1"),
      favorites: { [F1]: [favorite(2, K)] },
      covered: [F1, F2],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ placeId: `p_kakao_${K}`, removed: 0 });
    const db = dbFromD1(env.DB);
    expect(
      await db.kysely
        .selectFrom("places")
        .select("id")
        .where("id", "=", `p_kakao_${K}`)
        .executeTakeFirst(),
    ).toBeTruthy();
    expect(Object.keys(await memberships(`p_kakao_${K}`))).toEqual([String(F1)]);
  });

  it("updates the note of a place already synced", async () => {
    const cookie = await devLogin("place-2");
    await fullSync("place-2", cookie, { [F1]: [favorite(1, K, { memo: "a" })], [F2]: [] });
    const res = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-2"),
      favorites: { [F1]: [favorite(1, K, { memo: "b" })] },
      covered: [F1, F2],
    });
    expect(res.status).toBe(200);
    expect((await memberships(`p_kakao_${K}`))[String(F1)]?.note).toBe("b");
  });

  it("removes the place from a covered list that no longer has it", async () => {
    const cookie = await devLogin("place-3");
    await fullSync("place-3", cookie, {
      [F1]: [favorite(1, K)],
      [F2]: [favorite(2, K), favorite(3, "1003")],
    });
    const res = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-3"),
      favorites: { [F1]: [favorite(1, K)] },
      covered: [F1, F2],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ placeId: `p_kakao_${K}`, removed: 1 });
    const mine = await memberships(`p_kakao_${K}`);
    expect(mine[String(F1)]?.removed).toBeNull();
    expect(mine[String(F2)]?.removed).not.toBeNull();
    expect((await memberships("p_kakao_1003"))[String(F2)]?.removed).toBeNull();
  });

  it("never removes from an uncovered list", async () => {
    const cookie = await devLogin("place-4");
    await fullSync("place-4", cookie, { [F1]: [favorite(1, K)], [F2]: [favorite(2, K)] });
    const res = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-4"),
      favorites: { [F1]: [favorite(1, K)] },
      covered: [F1],
    });
    expect(await res.json()).toEqual({ placeId: `p_kakao_${K}`, removed: 0 });
    expect((await memberships(`p_kakao_${K}`))[String(F2)]?.removed).toBeNull();
  });

  it("refuses with busy while a full sync is running", async () => {
    const cookie = await devLogin("place-5");
    await fullSync("place-5", cookie, { [F1]: [favorite(1, K)], [F2]: [] });
    const started = await call(
      RUNS,
      post(cookie, {
        folders: foldersOf("place-5"),
        counts: [
          { folderid: F1, itemCount: 1 },
          { folderid: F2, itemCount: 0 },
        ],
      }),
      DEV,
    );
    const { runId } = (await started.json()) as { runId: string };
    const res = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-5"),
      favorites: { [F1]: [favorite(1, K, { memo: "x" })] },
      covered: [F1, F2],
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "busy" });
    const db = dbFromD1(env.DB);
    const run = await db.kysely
      .selectFrom("import_runs")
      .select("status")
      .where("id", "=", runId)
      .executeTakeFirstOrThrow();
    expect(run.status).toBe("running");
  });

  it("refuses an account that isn't bound", async () => {
    const cookie = await devLogin("place-6");
    const res = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-6"),
      favorites: { [F1]: [favorite(1, K)] },
      covered: [F1, F2],
    });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("kakao_account_unconfirmed");
    expect(await memberships(`p_kakao_${K}`)).toEqual({});
  });

  it("refuses a favourite of another place, or of a folder the read doesn't have", async () => {
    const cookie = await devLogin("place-7");
    await fullSync("place-7", cookie, { [F1]: [favorite(1, K)], [F2]: [] });
    const other = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-7"),
      favorites: { [F1]: [favorite(1, "999")] },
      covered: [F1],
    });
    expect(other.status).toBe(400);
    const unknown = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-7"),
      favorites: { 99: [favorite(1, K)] },
      covered: [F1],
    });
    expect(unknown.status).toBe(400);
  });

  it("keeps the description a list without a memo takes from its first place", async () => {
    const cookie = await devLogin("place-9");
    await fullSync("place-9", cookie, { [F1]: [favorite(1, K)], [F2]: [] });
    const description = async () =>
      (
        await dbFromD1(env.DB)
          .kysely.selectFrom("lists")
          .select("description")
          .where("external_id", "=", String(F1))
          .executeTakeFirstOrThrow()
      ).description;
    expect(await description()).toBe("제주 애월읍");
    const res = await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-9"),
      favorites: { [F1]: [favorite(1, K, { memo: "n" })] },
      counts: [{ folderid: F1, firstDisplay2: "제주 애월읍" }],
      covered: [F1, F2],
    });
    expect(res.status).toBe(200);
    expect(await description()).toBe("제주 애월읍");
  });

  it("syncs an address favourite by its docid", async () => {
    const cookie = await devLogin("place-10");
    await fullSync("place-10", cookie, { [F1]: [], [F2]: [] });
    const address = (memo: string) =>
      favorite(1, "N34923295", { type: "ADDRESS", display1: "인천 남동구 구월동 1285", memo });
    const res = await placeSync(cookie, {
      key: "N34923295",
      folders: foldersOf("place-10"),
      favorites: { [F1]: [address("3층")] },
      covered: [F1, F2],
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ placeId: "p_kakao_N34923295", removed: 0 });
    expect((await memberships("p_kakao_N34923295"))[String(F1)]?.note).toBe("3층");
  });

  it("the full sync's last-run status is unchanged by a place sync", async () => {
    const cookie = await devLogin("place-8");
    const runId = await fullSync("place-8", cookie, { [F1]: [favorite(1, K)], [F2]: [] });
    await placeSync(cookie, {
      key: K,
      folders: foldersOf("place-8"),
      favorites: { [F1]: [favorite(1, K, { memo: "n" })] },
      covered: [F1, F2],
    });
    const latest = (await (
      await call("/api/import/runs/latest", { headers: { cookie } })
    ).json()) as { runId: string };
    expect(latest.runId).toBe(runId);
  });
});
