// The one-place Kakao sync (issue #98): a partial import run of the place's lists plus
// `removePlaceFromLists`, refused while a full sync is active.
import type { ImportItem, ImportList } from "@magomap/domain";
import { providerItemRowId, providerListRowId } from "@magomap/domain/ids";
import { expect, it } from "vitest";
import type { Db } from "../core";
import { forEachDialect } from "../testing/dbs";
import {
  activeFullRun,
  FULL_RUN_ACTIVE_MS,
  latestImportRun,
  removePlaceFromLists,
  startImportRun,
} from "./importRuns";
import { addUser, importSnapshot, T0 } from "./testkit";

const WIFE = "wife";
const item = (ext: string, place: string): ImportItem => ({
  externalId: ext,
  placeExternalId: place,
  title: place,
  lat: 33.46,
  lng: 126.31,
  position: Number(ext) % 1000,
});
const list = (ext: string, items: ImportItem[]): ImportList => ({
  externalId: ext,
  name: `리스트 ${ext}`,
  followed: false,
  items,
});
const A = providerListRowId("kakao", "A");
const B = providerListRowId("kakao", "B");
const member = (listExt: string, itemExt: string) => providerItemRowId("kakao", listExt, itemExt);

async function setup(makeDb: () => Promise<Db>) {
  const db = await makeDb();
  await addUser(db, WIFE);
  // Lists A and B both hold places P (items 1, 3) and Q (items 2, 4).
  await importSnapshot(
    db,
    WIFE,
    [list("A", [item("1", "P"), item("2", "Q")]), list("B", [item("3", "P"), item("4", "Q")])],
    { at: T0 + 10, source: "kakao_map" },
  );
  return db;
}

const removedAt = async (db: Db, id: string) =>
  (
    await db.kysely
      .selectFrom("list_items")
      .select("removed_at_provider")
      .where("id", "=", id)
      .executeTakeFirstOrThrow()
  ).removed_at_provider;

const startRun = (db: Db, at: number, complete: boolean) =>
  startImportRun(
    db,
    WIFE,
    {
      provider: "kakao",
      source: "kakao_map",
      complete,
      subscriptionKnown: true,
      importedAt: new Date(at).toISOString(),
      lists: [{ externalId: "A", name: "A", followed: false, itemCount: 1 }],
    },
    at,
  );

forEachDialect("the one-place Kakao sync", (makeDb) => {
  it("activeFullRun is true for a running complete run started 5 minutes ago, false at 11 minutes, false for a partial run", async () => {
    const db = await setup(makeDb);
    const start = T0 + 1000;
    await startRun(db, start, true);
    expect(FULL_RUN_ACTIVE_MS).toBe(10 * 60 * 1000);
    expect(await activeFullRun(db, WIFE, start + 5 * 60_000)).toBe(true);
    expect(await activeFullRun(db, WIFE, start + 11 * 60_000)).toBe(false);
    await startRun(db, start + 2000, false);
    expect(await activeFullRun(db, WIFE, start + 3000)).toBe(false);
  });

  it("removePlaceFromLists marks only that place's membership in the given lists", async () => {
    const db = await setup(makeDb);
    const marked = await removePlaceFromLists(
      db,
      WIFE,
      { placeId: "p_kakao_P", listIds: [A], keepItemIds: [], snapshotAt: T0 + 100 },
      T0 + 200,
    );
    expect(marked).toBe(1);
    expect(await removedAt(db, member("A", "1"))).toBe(T0 + 200);
    expect(await removedAt(db, member("A", "2"))).toBeNull();
    expect(await removedAt(db, member("B", "3"))).toBeNull();
    expect(await removedAt(db, member("B", "4"))).toBeNull();
  });

  it("removePlaceFromLists keeps the items it was told to keep", async () => {
    const db = await setup(makeDb);
    const marked = await removePlaceFromLists(
      db,
      WIFE,
      {
        placeId: "p_kakao_P",
        listIds: [A, B],
        keepItemIds: [member("B", "3")],
        snapshotAt: T0 + 100,
      },
      T0 + 200,
    );
    expect(marked).toBe(1);
    expect(await removedAt(db, member("A", "1"))).toBe(T0 + 200);
    expect(await removedAt(db, member("B", "3"))).toBeNull();
  });

  it("removePlaceFromLists leaves a newer membership and pending adds alone", async () => {
    const db = await setup(makeDb);
    await db.kysely
      .insertInto("kakao_adds")
      .values({
        user_id: WIFE,
        id: `ka_${A}_p_kakao_P`,
        list_id: A,
        place_id: "p_kakao_P",
        failed: null,
        created_at: T0,
        updated_at: T0,
        deleted_at: null,
        client_updated_at: T0,
        seq: 0,
      })
      .execute();
    // The membership's snapshot (T0 + 10) is newer than this read's.
    const marked = await removePlaceFromLists(
      db,
      WIFE,
      { placeId: "p_kakao_P", listIds: [A], keepItemIds: [], snapshotAt: T0 + 5 },
      T0 + 200,
    );
    expect(marked).toBe(0);
    expect(await removedAt(db, member("A", "1"))).toBeNull();
    const add = await db.kysely
      .selectFrom("kakao_adds")
      .select("deleted_at")
      .where("id", "=", `ka_${A}_p_kakao_P`)
      .executeTakeFirstOrThrow();
    expect(add.deleted_at).toBeNull();
  });

  it("removePlaceFromLists never touches a list she has no access to", async () => {
    const db = await setup(makeDb);
    await addUser(db, "other");
    const marked = await removePlaceFromLists(
      db,
      "other",
      { placeId: "p_kakao_P", listIds: [A], keepItemIds: [], snapshotAt: T0 + 100 },
      T0 + 200,
    );
    expect(marked).toBe(0);
    expect(await removedAt(db, member("A", "1"))).toBeNull();
  });

  it("latestImportRun ignores a partial kakao_map run", async () => {
    const db = await setup(makeDb);
    const full = await latestImportRun(db, WIFE);
    await importSnapshot(db, WIFE, [list("A", [item("1", "P")])], {
      at: T0 + 500,
      source: "kakao_map",
      complete: false,
    });
    expect((await latestImportRun(db, WIFE))?.runId).toBe(full?.runId);
  });
});
