import type {
  ImportItem,
  ImportList,
  ImportListSummary,
  ImportRunInfo,
  ImportSummary,
  PlaceRow,
  SyncTable,
} from "@magomap/domain";
import {
  importedNoteRowId,
  newId,
  pinRowId,
  placeRowId,
  placeSourceRowId,
  providerItemRowId,
  providerListRowId,
  userListRowId,
  userPlaceRowId,
} from "@magomap/domain/ids";
import { CLOCK_ALLOWANCE_MS, LIMITS } from "@magomap/domain/limits";
import { type RawBuilder, sql } from "kysely";
import { bulkUpsertQuery, type Db, type Statement } from "../core";
import { inJson, toAnyRow, toDbRow } from "../mapping";
import { grantStatements, type Row, type WriteContext, withWrite, writeStatements } from "../write";
import {
  applyLocationUpdate,
  assertUserExists,
  latestValidUntil,
  newestListSnapshot,
  placeSnapshot,
  readByIds,
  userExists,
} from "./sync";

export class RunClosedError extends Error {
  constructor() {
    super("This import run is no longer running");
  }
}
/** A list row with this id exists but isn't that provider's list; the import refuses to touch it. */
export class ImportConflictError extends Error {
  constructor() {
    super("A list with this id exists and isn't this provider's list");
  }
}

export class RunNotFoundError extends Error {
  constructor() {
    super("Import run not found");
  }
}

/** A page arrived out of order, or a list or run was closed before all of its parts arrived. */
export class ImportIncompleteError extends Error {
  constructor(what: string) {
    super(`Import incomplete: ${what}`);
  }
}

const EMPTY: ImportSummary = {
  listsAdded: 0,
  listsUpdated: 0,
  listsRemoved: 0,
  placesAdded: 0,
  placesMoved: 0,
  membershipsRemoved: 0,
  membershipsRestored: 0,
  notesImported: 0,
};

interface RunState {
  summary: ImportSummary;
}

/** Pages a list needs: its summary's item count in pages, and always page 0 (the list's details). */
const pagesNeeded = (itemCount: number) =>
  Math.max(1, Math.ceil(itemCount / LIMITS.importChunkItems));

function add(a: ImportSummary, b: Partial<ImportSummary>): ImportSummary {
  const out = { ...a };
  for (const k of Object.keys(out) as (keyof ImportSummary)[]) out[k] += b[k] ?? 0;
  return out;
}

/** Place columns an import may refresh (never the sync clock or deletion state). */
const IMPORT_PLACE_COLUMNS = [
  "title",
  "category",
  "phone",
  "lat",
  "lng",
  "address",
  "address_source",
  "provider_snapshot_at",
  "updated_at",
];

async function runningRun(db: Db, userId: string, runId: string) {
  const run = await db.kysely
    .selectFrom("import_runs")
    .selectAll()
    .where("user_id", "=", userId)
    .where("id", "=", runId)
    .executeTakeFirst();
  if (!run) throw new RunNotFoundError();
  if (run.status !== "running") throw new RunClosedError();
  const state: RunState = run.summary_json
    ? (JSON.parse(run.summary_json) as RunState)
    : { summary: { ...EMPTY } };
  return { run, state };
}

/** This run's progress row for one of the lists the server fetched at the start. */
async function runList(db: Db, userId: string, runId: string, externalId: string) {
  const row = await db.kysely
    .selectFrom("import_run_lists")
    .selectAll()
    .where("user_id", "=", userId)
    .where("run_id", "=", runId)
    .where("external_id", "=", externalId)
    .executeTakeFirst();
  if (!row) throw new RunNotFoundError();
  return row;
}

const runLists = (db: Db, userId: string, runId: string) =>
  db.kysely
    .selectFrom("import_run_lists")
    .selectAll()
    .where("user_id", "=", userId)
    .where("run_id", "=", runId)
    .orderBy("position")
    .execute();

/** True while the run is the user's running import; checked at write time. */
function runIsRunning(userId: string, runId: string): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM import_runs WHERE user_id = ${userId} AND id = ${runId} AND status = 'running')`;
}

function saveState(
  db: Db,
  userId: string,
  runId: string,
  state: RunState,
  ctx: WriteContext,
): Statement {
  return db.kysely
    .updateTable("import_runs")
    .set({ summary_json: JSON.stringify(state) })
    .where("user_id", "=", userId)
    .where("id", "=", runId)
    .where(ctx.guard);
}

/** Shared rows are only written from a snapshot at least as new as the one that last wrote them. */
const isNewer = (snapshotAt: number, row: Row | undefined) =>
  !row || row.provider_snapshot_at == null || snapshotAt >= Number(row.provider_snapshot_at);

/**
 * Where a run's snapshot came from: a direct Kakao Map upload, or kakao-list (the server-fetched
 * import magomap had before; its runs stay in the database, and nothing starts new ones).
 */
export type ImportSource = "kakao_list" | "kakao_map";

/**
 * True when the user already completed an import of a newer snapshot from this provider (from
 * either source). Such an older run never changes the user's list roles or personal removals.
 */
async function olderForUser(db: Db, userId: string, provider: string, snapshotAt: number) {
  const row = await db.kysely
    .selectFrom("user_provider_snapshots")
    .select("snapshot_at")
    .where("user_id", "=", userId)
    .where("provider", "=", provider)
    .executeTakeFirst();
  return row !== undefined && snapshotAt < Number(row.snapshot_at);
}

/** A provider account bound to a user: its id, and the other id its lists may carry (alias). */
interface BoundAccount {
  id: string;
  alias: string | null;
}

/**
 * The provider account bound to this user (for Kakao, their Kakao Map account), or null.
 * A shared list's owner in magomap is the user bound to the account that owns it at the provider.
 */
async function boundProviderAccount(
  db: Db,
  userId: string,
  provider: string,
): Promise<BoundAccount | null> {
  if (provider !== "kakao") return null;
  const row = await db.kysely
    .selectFrom("kakao_map_accounts")
    .select(["kakao_map_user_id", "kakao_map_alias"])
    .where("user_id", "=", userId)
    .executeTakeFirst();
  return row ? { id: row.kakao_map_user_id, alias: row.kakao_map_alias } : null;
}

/** The owner id names the bound account: its id or its alias (the adapter's alias rule). */
const isBound = (ownerId: string | null | undefined, bound: BoundAccount | null): boolean =>
  ownerId != null && bound !== null && (ownerId === bound.id || ownerId === bound.alias);

/** The ids the bound account goes by, for SQL. */
const boundIds = (bound: BoundAccount): string[] =>
  bound.alias === null ? [bound.id] : [bound.id, bound.alias];

/**
 * Who owns a list in magomap: the user bound to the provider account that owns it there.
 * - A read that names the list's owner (an upload): owner only when the list's recorded owner is
 *   the user's bound account, or, with none recorded, when this read records the user's account
 *   (`recordsSelf`: a self-claim, allowed only while no other user holds the list as owner).
 *   A list with neither (a bare folder) is followed.
 * - A read that can't name it (kakao-list): when the list has a recorded owner and the user is
 *   bound to a different account, a follower; otherwise kakao-list's own rule.
 * Never owner for a list the read marks followed.
 */
function decideRole(o: {
  followed: boolean;
  namesOwners: boolean;
  recordedOwner: string | null;
  recordsSelf: boolean;
  bound: BoundAccount | null;
  subscriptionKnown: boolean;
  current: string | undefined;
}): "owner" | "follower" {
  if (o.followed) return "follower";
  if (o.namesOwners) {
    if (o.recordedOwner !== null) return isBound(o.recordedOwner, o.bound) ? "owner" : "follower";
    return o.recordsSelf ? "owner" : "follower";
  }
  if (o.recordedOwner !== null && o.bound !== null && !isBound(o.recordedOwner, o.bound))
    return "follower";
  if (o.subscriptionKnown) return "owner";
  return o.current === "owner" ? "owner" : "follower";
}

/**
 * The guard on recording a list's owner id: no other live user holds the list as `owner` unless
 * that owner's binding goes by `ownerId` (its id or alias). A read can't record an owner over
 * someone who already owns the list; with no other owner, any read may record it. (For a
 * self-claim, `ownerId` is the uploader's own account, which no one else's binding goes by.)
 * With `ownerId` null, no other live user holds the list as `owner` at all. A live owner row is
 * neither deleted nor personally removed.
 */
const noOtherOwner = (
  userId: string,
  listId: string | RawBuilder<unknown>,
  ownerId: string | null,
) =>
  sql<boolean>`NOT EXISTS (SELECT 1 FROM user_lists ul WHERE ul.list_id = ${listId} AND ul.role = 'owner' AND ul.user_id <> ${userId} AND ul.deleted_at IS NULL AND ul.removed_at IS NULL${
    ownerId === null
      ? sql``
      : sql` AND NOT EXISTS (SELECT 1 FROM kakao_map_accounts k WHERE k.user_id = ul.user_id AND (k.kakao_map_user_id = ${ownerId} OR k.kakao_map_alias = ${ownerId}))`
  })`;

/** Whether `noOtherOwner` would refuse recording `ownerId` on the list (one read). */
async function ownedByAnother(
  db: Db,
  userId: string,
  listId: string,
  ownerId: string,
): Promise<boolean> {
  const row = await db.kysely
    .selectFrom("lists")
    .select("id")
    .where("id", "=", listId)
    .where(sql<boolean>`NOT ${noOtherOwner(userId, listId, ownerId)}`)
    .executeTakeFirst();
  return row !== undefined;
}

const same = (a: Row, b: Row) => Object.keys(b).every((k) => k === "seq" || a[k] === b[k]);

export async function startImportRun(
  db: Db,
  userId: string,
  opts: {
    provider: string;
    source: ImportSource;
    complete: boolean;
    subscriptionKnown: boolean;
    importedAt: string;
    /** The provider's list summaries the server fetched; the run imports exactly these. */
    lists: ImportListSummary[];
  },
  now: number,
): Promise<{ runId: string }> {
  const runId = newId();
  const snapshotAt = Date.parse(opts.importedAt);
  // Refused, never clamped: a future snapshot would freeze shared data for everyone.
  if (!Number.isFinite(snapshotAt) || snapshotAt > now + CLOCK_ALLOWANCE_MS) {
    throw new Error("Invalid importedAt");
  }
  if (new Set(opts.lists.map((l) => l.externalId)).size !== opts.lists.length) {
    throw new Error("Duplicate list in the summaries");
  }
  await assertUserExists(db, userId);
  const summary = JSON.stringify({ summary: EMPTY } satisfies RunState);
  // One row per list (never one large value): progress is tracked per list.
  const listRows = opts.lists.map((l, position) => ({
    user_id: userId,
    run_id: runId,
    external_id: l.externalId,
    position,
    name: l.name,
    description: l.description ?? null,
    owner_name: l.ownerName ?? null,
    followed: l.followed ? 1 : 0,
    item_count: l.itemCount,
    pages_done: 0,
    finished: 0,
    provider_owner_id: l.providerOwnerId ?? null,
    access_only: l.accessOnly ? 1 : 0,
  }));
  return withWrite(
    db,
    async (ctx) => ({
      statements: [
        db.kysely
          .deleteFrom("import_run_pages")
          .where("user_id", "=", userId)
          .where(
            "run_id",
            "in",
            db.kysely
              .selectFrom("import_runs")
              .select("id")
              .where("user_id", "=", userId)
              .where("status", "=", "running"),
          )
          .where(ctx.guard),
        db.kysely
          .deleteFrom("import_run_lists")
          .where("user_id", "=", userId)
          .where(
            "run_id",
            "in",
            db.kysely
              .selectFrom("import_runs")
              .select("id")
              .where("user_id", "=", userId)
              .where("status", "=", "running"),
          )
          .where(ctx.guard),
        db.kysely
          .updateTable("import_runs")
          .set({ status: "superseded", finished_at: now })
          .where("user_id", "=", userId)
          .where("status", "=", "running")
          .where(ctx.guard),
        {
          compile: () =>
            sql`INSERT INTO import_runs (user_id, id, provider, source, started_at, finished_at, status, complete, subscription_known, snapshot_at, summary_json, error)
            SELECT ${userId}, ${runId}, ${opts.provider}, ${opts.source}, ${now}, NULL, 'running', ${opts.complete ? 1 : 0},
              ${opts.subscriptionKnown ? 1 : 0}, ${Number.isFinite(snapshotAt) ? snapshotAt : now}, ${summary}, NULL
            WHERE ${ctx.guard}`.compile(db.kysely),
        },
        ...bulkUpsertQuery(db, "import_run_lists", listRows, {
          conflict: ["user_id", "run_id", "external_id"],
          update: [],
          guard: ctx.guard,
        }),
      ],
      result: { runId },
    }),
    userExists(userId),
  );
}

/** A run still `running` this long after it started was abandoned (an import takes minutes). */
export const ABANDONED_IMPORT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Closes the import runs that started more than `idleMs` ago and never finished, as
 * `superseded`, and deletes their pages and lists (the seen-item ids a finish step would use).
 * Closing is what makes deleting safe: a closed run refuses further pages (RunClosedError),
 * so a later visit starts a fresh import. Deleting the pages of a run that could still finish
 * would make its finish step treat every unseen item as removed at kakao-list. All in one
 * atomic batch. Not synced data, so no change_seq. Returns how many runs were closed.
 */
export async function closeAbandonedImportRuns(
  db: Db,
  now: number,
  idleMs: number = ABANDONED_IMPORT_MS,
): Promise<number> {
  const stale = () =>
    db.kysely
      .selectFrom("import_runs")
      .select(["user_id", "id"])
      .where("status", "=", "running")
      .where("started_at", "<", now - idleMs);
  const staleIds = (table: "import_run_pages" | "import_run_lists") =>
    db.kysely
      .deleteFrom(table)
      .where(
        sql<boolean>`(${sql.ref(`${table}.user_id`)}, ${sql.ref(`${table}.run_id`)}) IN (${stale()})`,
      );
  const results = await db.atomic([
    staleIds("import_run_pages"),
    staleIds("import_run_lists"),
    db.kysely
      .updateTable("import_runs")
      .set({ status: "superseded", finished_at: now })
      .where("status", "=", "running")
      .where("started_at", "<", now - idleMs),
  ]);
  return Number(results[2]?.numAffectedRows ?? 0n);
}

/**
 * Imports page `pageIndex` (≤ 500 items) of one of the run's lists. Pages arrive in order;
 * a retried page is applied again (the writes are idempotent).
 */
export async function importListChunk(
  db: Db,
  userId: string,
  runId: string,
  externalId: string,
  pageIndex: number,
  items: ImportItem[],
  now: number,
): Promise<ImportSummary> {
  return withWrite(
    db,
    async (ctx) => {
      await runningRun(db, userId, runId);
      const progress = await runList(db, userId, runId, externalId);
      if (progress.finished === 1) throw new RunClosedError();
      if (!Number.isSafeInteger(pageIndex) || pageIndex < 0 || pageIndex > progress.pages_done) {
        throw new ImportIncompleteError(`page ${pageIndex} before page ${progress.pages_done}`);
      }
      const meta: Omit<ImportList, "items"> = {
        externalId,
        name: progress.name,
        description: progress.description ?? undefined,
        ownerName: progress.owner_name ?? undefined,
        followed: progress.followed === 1,
        ...(progress.provider_owner_id == null
          ? {}
          : { providerOwnerId: progress.provider_owner_id }),
        ...(progress.access_only === 1 ? { accessOnly: true } : {}),
      };
      const decided = await decideChunk(db, userId, runId, meta, pageIndex, items, now, ctx);
      decided.statements.push(
        db.kysely
          .updateTable("import_run_lists")
          .set({ pages_done: Math.max(progress.pages_done, pageIndex + 1) })
          .where("user_id", "=", userId)
          .where("run_id", "=", runId)
          .where("external_id", "=", externalId)
          .where(ctx.guard),
      );
      return decided;
    },
    runIsRunning(userId, runId),
  );
}

async function decideChunk(
  db: Db,
  userId: string,
  runId: string,
  meta: Omit<ImportList, "items">,
  pageIndex: number,
  items: ImportItem[],
  now: number,
  ctx: WriteContext,
): Promise<{ statements: Statement[]; result: ImportSummary }> {
  const { run, state } = await runningRun(db, userId, runId);
  const provider = run.provider;
  const snapshotAt = Number(run.snapshot_at);
  const counts: Partial<ImportSummary> = {};
  const inc = (k: keyof ImportSummary) => {
    counts[k] = (counts[k] ?? 0) + 1;
  };

  const listId = providerListRowId(provider, meta.externalId);
  const placeIdOf = (i: ImportItem) =>
    i.placeExternalId
      ? placeRowId(provider, i.placeExternalId)
      : pinRowId(provider, meta.externalId, i.externalId);
  const sourceIdOf = (i: ImportItem) =>
    i.placeExternalId ?? `pin:${meta.externalId}:${i.externalId}`;
  const placeIds = items.map(placeIdOf);
  const itemIds = items.map((i) => providerItemRowId(provider, meta.externalId, i.externalId));
  const noteIds = items
    .filter((i) => i.localNote?.trim())
    .map((i) => importedNoteRowId(placeIdOf(i), listId));

  const [
    lists,
    places,
    members,
    notes,
    myLists,
    myPlaces,
    validUntil,
    listSnapshots,
    older,
    bound,
  ] = await Promise.all([
    readByIds(db, userId, "lists", [listId]),
    readByIds(db, userId, "places", placeIds),
    readByIds(db, userId, "list_items", itemIds),
    readByIds(db, userId, "visit_notes", noteIds),
    readByIds(db, userId, "user_lists", [userListRowId(listId)]),
    readByIds(db, userId, "user_places", placeIds.map(userPlaceRowId)),
    latestValidUntil(db, placeIds),
    newestListSnapshot(db, placeIds),
    olderForUser(db, userId, provider, snapshotAt),
    boundProviderAccount(db, userId, provider),
  ]);

  const writes = new Map<SyncTable, Map<string, Row>>();
  const write = (table: SyncTable, row: Row) => {
    if (!writes.has(table)) writes.set(table, new Map());
    writes.get(table)?.set(row.id, row);
  };
  // Existing places newly in this list: everyone who already has the list needs them.
  const sharedPlaceIds: string[] = [];
  // An unchanged list only records the newer snapshot time, without a new seq. Unchanged places
  // and memberships are left alone: the list's snapshot vouches for them (see newestListSnapshot).
  const touchLists: string[] = [];
  // Existing places this user newly saves. A device pulls everything again only on gaining a list,
  // so those no list of theirs shows must be re-stamped for them (see below).
  const savedExisting: string[] = [];

  // The shared list
  const existingList = lists.get(listId);
  if (
    existingList &&
    (existingList.provider !== provider || existingList.external_id !== meta.externalId)
  ) {
    throw new ImportConflictError();
  }
  // A read that shows only that the user follows the list (a bare followed folder) grants or keeps
  // their access, and never writes the shared list, its owner id or its items: its fallback name
  // and missing contents would overwrite what the owner's read says, for everyone. A list nobody
  // has yet is imported as read (there's nothing to overwrite).
  const accessOnly =
    run.source === "kakao_map" && meta.accessOnly === true && existingList !== undefined;
  const recordedOwner =
    typeof existingList?.provider_owner_id === "string"
      ? existingList.provider_owner_id
      : undefined;
  // The list's owner at the provider is recorded once, from the first read that names it, and
  // never changes (a provider never changes a list's owner). While another user holds the list as
  // owner, a read records only an id that owner's binding goes by: a self-claim (which a forged
  // read could make) or an id no binding matches records nothing. A list nobody owns yet records
  // the id from any read.
  const readOwner = run.source === "kakao_map" && !accessOnly ? meta.providerOwnerId : undefined;
  const selfClaim = recordedOwner === undefined && isBound(readOwner, bound);
  const anotherOwns =
    recordedOwner === undefined &&
    readOwner !== undefined &&
    existingList !== undefined &&
    (await ownedByAnother(db, userId, listId, readOwner));
  const recordsOwner = recordedOwner === undefined && readOwner !== undefined && !anotherOwns;
  // An older snapshot than the list's own never changes what's in the list (it still grants access).
  const listIsCurrent = !existingList || isNewer(snapshotAt, existingList);
  const listRow: Row = {
    id: listId,
    provider,
    external_id: meta.externalId,
    name: meta.name,
    description: meta.description ?? null,
    color: null,
    owner_name: meta.ownerName ?? null,
    removed_at_provider: null,
    provider_snapshot_at: snapshotAt,
    created_at: existingList?.created_at ?? now,
    updated_at: now,
    deleted_at: null,
    client_updated_at: 0,
    seq: 0,
  };
  // The owner id isn't part of `listRow`, so newer snapshots leave it alone; it is filled in only
  // while still empty, by a guarded statement below (also for a new list).
  if (!existingList) {
    write("lists", listRow);
    inc("listsAdded");
  } else if (!accessOnly && isNewer(snapshotAt, existingList)) {
    const changed = !same(existingList, {
      ...listRow,
      updated_at: existingList.updated_at,
      provider_snapshot_at: existingList.provider_snapshot_at,
    });
    if (changed) {
      inc("listsUpdated");
      write("lists", listRow);
    } else if (Number(existingList.provider_snapshot_at) !== snapshotAt) touchLists.push(listId);
  }

  // This user's access: owner only as the user bound to the list's owner at the provider.
  const accessId = userListRowId(listId);
  const access = myLists.get(accessId);
  const role = decideRole({
    followed: meta.followed,
    namesOwners: run.source === "kakao_map",
    // The recorded owner, once there is one; a read can't change it.
    recordedOwner: recordedOwner ?? null,
    recordsSelf: selfClaim && recordsOwner,
    bound,
    subscriptionKnown: run.subscription_known === 1,
    current: typeof access?.role === "string" ? access.role : undefined,
  });
  // Gaining the list only writes this row: the user's device then pulls everything again once.
  const gainsList = !access || access.removed_at != null || access.deleted_at != null;
  // A snapshot older than the user's newest one only grants a list they never had: it can't
  // swap their role or bring back a list they removed since.
  const writesAccess = older ? !access : gainsList || access.role !== role;
  const grants = writesAccess && gainsList;
  if (writesAccess) {
    write("user_lists", {
      user_id: userId,
      id: accessId,
      list_id: listId,
      role,
      removed_at: null,
      created_at: access?.created_at ?? now,
      updated_at: now,
      deleted_at: null,
      client_updated_at: 0,
      seq: 0,
    });
  }

  // Places, sources, memberships and imported notes. From a list older than the shared one,
  // only this user's own notes (and the places they're about) are imported, never memberships.
  const seenPlaces = new Map<string, Row>();
  const imported = accessOnly
    ? []
    : listIsCurrent
      ? items
      : items.filter((i) => i.localNote?.trim());
  for (const item of imported) {
    const placeId = placeIdOf(item);
    const existing = seenPlaces.get(placeId) ?? places.get(placeId);
    if (!existing) {
      const placeRow: Row = {
        id: placeId,
        title: item.title,
        address: item.address ?? null,
        road_address: null,
        address_source: item.address ? "import" : null,
        category: item.category ?? null,
        phone: item.phone ?? null,
        lat: item.lat ?? null,
        lng: item.lng ?? null,
        provider_snapshot_at: snapshotAt,
        created_at: now,
        updated_at: now,
        deleted_at: null,
        client_updated_at: 0,
        seq: 0,
      };
      write("places", placeRow);
      write("place_sources", {
        id: placeSourceRowId(provider, sourceIdOf(item)),
        place_id: placeId,
        provider,
        external_id: sourceIdOf(item),
        created_at: now,
        updated_at: now,
        deleted_at: null,
        client_updated_at: 0,
        seq: 0,
      });
      seenPlaces.set(placeId, placeRow);
      inc("placesAdded");
    } else if (
      // A newer list holding the place confirmed it, even if the place itself wasn't rewritten.
      snapshotAt >= (placeSnapshot(existing, listSnapshots) ?? snapshotAt) &&
      !seenPlaces.has(placeId)
    ) {
      const current = toAnyRow("places", existing) as PlaceRow;
      const update = applyLocationUpdate(
        current,
        {
          lat: item.lat,
          lng: item.lng,
          address: item.address,
          addressSource: item.address ? "import" : undefined,
        },
        "import",
        now,
        validUntil.get(placeId) ?? null,
      );
      const refreshed = {
        ...existing,
        ...toDbRow(
          "places",
          {
            ...update.place,
            title: item.title || current.title,
            category: item.category ?? current.category,
            phone: item.phone ?? current.phone,
          },
          "",
          { clientUpdatedAt: Number(existing.client_updated_at) },
        ),
        provider_snapshot_at: snapshotAt,
      } as Row;
      if (
        !same(existing, {
          ...refreshed,
          updated_at: existing.updated_at,
          provider_snapshot_at: existing.provider_snapshot_at,
        })
      ) {
        write("places", { ...refreshed, updated_at: now });
      }
      if (update.history) {
        write(
          "place_locations",
          toDbRow("place_locations", update.history, "", { clientUpdatedAt: 0 }) as unknown as Row,
        );
        validUntil.set(placeId, now);
        inc("placesMoved");
      }
      seenPlaces.set(placeId, refreshed);
    } else {
      seenPlaces.set(placeId, existing);
    }
    const myPlaceId = userPlaceRowId(placeId);
    if (!myPlaces.has(myPlaceId)) {
      const mine: Row = {
        user_id: userId,
        id: myPlaceId,
        place_id: placeId,
        saved_at: now,
        created_at: now,
        updated_at: now,
        deleted_at: null,
        client_updated_at: 0,
        seq: 0,
      };
      myPlaces.set(myPlaceId, mine);
      write("user_places", mine);
      if (places.has(placeId)) savedExisting.push(placeId);
    }

    const memberId = providerItemRowId(provider, meta.externalId, item.externalId);
    const member = members.get(memberId);
    // Everyone who has this list now sees this place: re-stamp an existing one so they receive it.
    if (listIsCurrent && places.has(placeId) && (!member || member.place_id !== placeId))
      sharedPlaceIds.push(placeId);
    if (listIsCurrent && isNewer(snapshotAt, member)) {
      const memberRow: Row = {
        id: memberId,
        list_id: listId,
        place_id: placeId,
        position: item.position,
        added_at: member?.added_at ?? now,
        external_id: item.externalId,
        // A note the owner saved from magomap after this read was taken is newer than the read.
        provider_note:
          member?.note_edited_at != null && Number(member.note_edited_at) > snapshotAt
            ? member.provider_note
            : (item.providerNote ?? null),
        note_edited_at: member?.note_edited_at ?? null,
        // A colour the owner set from magomap after this read was taken is newer than the read.
        provider_color:
          member?.color_edited_at != null && Number(member.color_edited_at) > snapshotAt
            ? member.provider_color
            : (item.providerColor ?? null),
        color_edited_at: member?.color_edited_at ?? null,
        removed_at_provider: null,
        provider_snapshot_at: snapshotAt,
        created_at: member?.created_at ?? now,
        updated_at: now,
        deleted_at: null,
        client_updated_at: 0,
        seq: 0,
      };
      if (
        !member ||
        !same(member, {
          ...memberRow,
          updated_at: member.updated_at,
          provider_snapshot_at: member.provider_snapshot_at,
        })
      ) {
        write("list_items", memberRow);
      }
      if (member?.removed_at_provider != null) inc("membershipsRestored");
    }

    const body = item.localNote?.trim();
    if (body) {
      const noteId = importedNoteRowId(placeId, listId);
      const existingNote = notes.get(noteId);
      if (!existingNote) {
        write("visit_notes", {
          user_id: userId,
          id: noteId,
          place_id: placeId,
          visited_on: null,
          body,
          origin: "import",
          origin_key: listId,
          edited_by_user: 0,
          created_at: now,
          updated_at: now,
          deleted_at: null,
          client_updated_at: 0,
          seq: 0,
        });
        inc("notesImported");
      } else if (
        // An older snapshot than the shared list's may create a missing note, never change one.
        listIsCurrent &&
        Number(existingNote.edited_by_user) === 0 &&
        existingNote.deleted_at == null &&
        existingNote.body !== body
      ) {
        write("visit_notes", { ...existingNote, body, updated_at: now });
      }
    }
  }

  // A list the user is gaining brings everything in its full pull; otherwise a newly saved place
  // that no list the user already has shows (the older-snapshot notes path) is re-stamped.
  if (!grants && savedExisting.length > 0) {
    const listed = new Set(
      (
        await db.kysely
          .selectFrom("list_items")
          .select("place_id")
          .where(inJson(db, "place_id", savedExisting))
          .where(
            sql<boolean>`list_id IN (SELECT list_id FROM user_lists WHERE user_id = ${userId} AND removed_at IS NULL AND deleted_at IS NULL)`,
          )
          .execute()
      ).map((r) => r.place_id),
    );
    for (const id of savedExisting) if (!listed.has(id)) sharedPlaceIds.push(id);
  }

  // One row per page, whatever its size: a retried page replaces what it saw.
  const seen = {
    user_id: userId,
    run_id: runId,
    external_id: meta.externalId,
    page: pageIndex,
    // An access-only list imported no items, so its page vouches for none.
    item_ids: JSON.stringify(accessOnly ? [] : itemIds),
  };
  const statements: Statement[] = [
    ...writeStatements(db, ctx, writes, {
      places: { update: IMPORT_PLACE_COLUMNS },
      visit_notes: {
        update: ["body", "updated_at"],
        // Never overwrite an imported note the user edited or deleted, even concurrently.
        where: sql<boolean>`visit_notes.edited_by_user = 0 AND visit_notes.deleted_at IS NULL`,
      },
    }),
    ...grantStatements(db, ctx, { sharedPlaceIds }),
    ...(recordsOwner && readOwner !== undefined
      ? [
          db.kysely
            .updateTable("lists")
            .set({ provider_owner_id: readOwner })
            .where("id", "=", listId)
            .where("provider_owner_id", "is", null)
            .where(noOtherOwner(userId, listId, readOwner))
            .where(ctx.guard),
        ]
      : []),
    // A role granted by recording the user's own account holds only if that is what the list
    // now records: role and recorded owner always agree, whatever landed first.
    ...(role === "owner" && selfClaim && bound !== null
      ? [
          db.kysely
            .updateTable("user_lists")
            .set({ role: "follower", updated_at: now, seq: ctx.seq })
            .where("user_id", "=", userId)
            .where("id", "=", accessId)
            .where("role", "=", "owner")
            .where(
              sql<boolean>`NOT EXISTS (SELECT 1 FROM lists WHERE id = ${listId} AND provider_owner_id IN (${sql.join(boundIds(bound))}))`,
            )
            .where(ctx.guard),
        ]
      : []),
    ...(touchLists.length > 0
      ? [
          db.kysely
            .updateTable("lists")
            .set({ provider_snapshot_at: snapshotAt })
            .where(inJson(db, "id", touchLists))
            .where(ctx.guard),
        ]
      : []),
    ...bulkUpsertQuery(db, "import_run_pages", [seen], {
      conflict: ["user_id", "run_id", "external_id", "page"],
      update: ["item_ids"],
      guard: ctx.guard,
    }),
    saveState(db, userId, runId, { ...state, summary: add(state.summary, counts) }, ctx),
  ];
  return { statements, result: { ...EMPTY, ...counts } };
}

/** After a list's last chunk: in a complete, current snapshot, its unseen items are removed at the provider. */
export async function finishImportList(
  db: Db,
  userId: string,
  runId: string,
  externalId: string,
  now: number,
): Promise<ImportSummary> {
  return withWrite(
    db,
    async (ctx) => {
      const { run, state } = await runningRun(db, userId, runId);
      const progress = await runList(db, userId, runId, externalId);
      // Retried: already finished, nothing more to do.
      if (progress.finished === 1) return { statements: [], result: { ...EMPTY } };
      if (progress.pages_done < pagesNeeded(progress.item_count)) {
        throw new ImportIncompleteError(`list ${externalId} has pages still to import`);
      }
      const listId = providerListRowId(run.provider, externalId);
      const list = (await readByIds(db, userId, "lists", [listId])).get(listId);
      const snapshotAt = Number(run.snapshot_at);
      // An access-only list (a bare followed folder) wasn't read in full: it never marks removals.
      const removes = run.complete === 1 && progress.access_only !== 1 && isNewer(snapshotAt, list);
      // Unseen items not already protected by a newer snapshot; the removal records this snapshot.
      // The ids every page of this list held in this run.
      const thisList = sql`p.user_id = ${userId} AND p.run_id = ${runId} AND p.external_id = ${externalId}`;
      const seenIds =
        db.dialect === "sqlite"
          ? sql`SELECT j.value FROM import_run_pages p, json_each(p.item_ids) j WHERE ${thisList}`
          : sql`SELECT jsonb_array_elements_text(p.item_ids::jsonb) FROM import_run_pages p WHERE ${thisList}`;
      const notSeen = sql<boolean>`list_id = ${listId} AND (provider_snapshot_at IS NULL OR provider_snapshot_at < ${snapshotAt}) AND id NOT IN (${seenIds})`;
      // An incomplete or older snapshot may hold a partial or outdated list: it never marks removals.
      const removing = removes
        ? Number(
            (
              await db.kysely
                .selectFrom("list_items")
                .select(sql<number>`count(*)`.as("n"))
                .where(notSeen)
                .where("removed_at_provider", "is", null)
                .executeTakeFirst()
            )?.n ?? 0,
          )
        : 0;
      const counts = { membershipsRemoved: removing };
      const statements: Statement[] = [
        saveState(db, userId, runId, { ...state, summary: add(state.summary, counts) }, ctx),
        db.kysely
          .updateTable("import_run_lists")
          .set({ finished: 1 })
          .where("user_id", "=", userId)
          .where("run_id", "=", runId)
          .where("external_id", "=", externalId)
          .where(ctx.guard),
      ];
      if (removes) {
        statements.unshift(
          db.kysely
            .updateTable("list_items")
            .set({
              removed_at_provider: now,
              provider_snapshot_at: snapshotAt,
              updated_at: now,
              seq: ctx.seq,
            })
            .where(notSeen)
            // A membership already removed keeps the snapshot that removed it (newestListSnapshot).
            .where("removed_at_provider", "is", null)
            .where(ctx.guard),
        );
      }
      return { statements, result: { ...EMPTY, ...counts } };
    },
    runIsRunning(userId, runId),
  );
}

/**
 * Ends the run once every list in it finished. In a complete snapshot (even one with no lists),
 * lists this user has at this provider but missing from the snapshot are removed: for everyone
 * if the user owns them (and the snapshot knows ownership), otherwise only for this user.
 */
export async function completeImportRun(
  db: Db,
  userId: string,
  runId: string,
  now: number,
): Promise<ImportSummary> {
  return withWrite(
    db,
    async (ctx) => {
      const { run, state } = await runningRun(db, userId, runId);
      const progress = await runLists(db, userId, runId);
      const open = progress.filter((p) => p.finished !== 1);
      if (open.length > 0) {
        throw new ImportIncompleteError(`${open.length} list(s) not finished`);
      }
      const snapshotAt = Number(run.snapshot_at);
      const statements: Statement[] = [];
      let removed = 0;
      if (run.complete === 1) {
        const older = await olderForUser(db, userId, run.provider, snapshotAt);
        const keep = new Set(progress.map((p) => providerListRowId(run.provider, p.external_id)));
        const mine = await db.kysely
          .selectFrom("user_lists")
          .innerJoin("lists", "lists.id", "user_lists.list_id")
          .select([
            "user_lists.id as access_id",
            "user_lists.list_id",
            "user_lists.role",
            "lists.provider_snapshot_at",
            "lists.removed_at_provider",
            "lists.provider_owner_id",
          ])
          .where("user_lists.user_id", "=", userId)
          .where("user_lists.removed_at", "is", null)
          .where("lists.provider", "=", run.provider)
          .execute();
        const absent = mine.filter((m) => !keep.has(m.list_id));
        // Only the list's owner removes it for everyone: where the list has a recorded owner at
        // the provider, the user must be bound to it.
        const bound = absent.some((m) => m.role === "owner" && m.provider_owner_id != null)
          ? await boundProviderAccount(db, userId, run.provider)
          : null;
        // With no recorded owner, a direct sync's owner row is authoritative only while no other
        // live user holds the list as owner: a stale owner row (from an account mix-up) on
        // someone else's list must not remove it for everyone. kakao-list keeps its own rule.
        const unrecorded = absent
          .filter((m) => m.role === "owner" && m.provider_owner_id == null)
          .map((m) => m.list_id);
        const othersOwn =
          run.source === "kakao_map" && unrecorded.length > 0
            ? new Set(
                (
                  await db.kysely
                    .selectFrom("lists")
                    .select("id")
                    .where(inJson(db, "id", unrecorded))
                    .where(sql<boolean>`NOT ${noOtherOwner(userId, sql.ref("lists.id"), null)}`)
                    .execute()
                ).map((r) => r.id),
              )
            : new Set<string>();
        const authoritative = (m: (typeof absent)[number]) =>
          m.role === "owner" &&
          (m.provider_owner_id == null
            ? !othersOwn.has(m.list_id)
            : isBound(m.provider_owner_id, bound)) &&
          run.subscription_known === 1 &&
          (m.provider_snapshot_at == null || snapshotAt >= Number(m.provider_snapshot_at));
        // Already removed at the provider: a newer owner snapshot confirms it (a later, older
        // snapshot can't bring the list back). The removal time stays; nothing new to send.
        const confirmed = absent
          .filter((m) => m.removed_at_provider != null && authoritative(m))
          .filter((m) => Number(m.provider_snapshot_at) !== snapshotAt)
          .map((m) => m.list_id);
        if (confirmed.length > 0) {
          statements.push(
            db.kysely
              .updateTable("lists")
              .set({ provider_snapshot_at: snapshotAt })
              .where(inJson(db, "id", confirmed))
              .where(ctx.guard),
          );
        }
        const missing = absent.filter((m) => m.removed_at_provider == null);
        const everyone = missing.filter(authoritative).map((m) => m.list_id);
        // A snapshot older than the user's newest one never removes lists for them personally.
        const justMe = older
          ? []
          : missing.filter((m) => !everyone.includes(m.list_id)).map((m) => m.access_id);
        removed = everyone.length + justMe.length;
        if (everyone.length > 0) {
          statements.push(
            db.kysely
              .updateTable("lists")
              .set({
                removed_at_provider: now,
                provider_snapshot_at: snapshotAt,
                updated_at: now,
                seq: ctx.seq,
              })
              .where(inJson(db, "id", everyone))
              .where(ctx.guard),
          );
        }
        if (justMe.length > 0) {
          statements.push(
            db.kysely
              .updateTable("user_lists")
              .set({ removed_at: now, updated_at: now, seq: ctx.seq })
              .where("user_id", "=", userId)
              .where(inJson(db, "id", justMe))
              .where(ctx.guard),
          );
        }
        // The user's newest complete snapshot from this provider (never lowered).
        statements.push(
          ...bulkUpsertQuery(
            db,
            "user_provider_snapshots",
            [{ user_id: userId, provider: run.provider, snapshot_at: snapshotAt }],
            {
              conflict: ["user_id", "provider"],
              update: ["snapshot_at"],
              where: sql<boolean>`excluded.snapshot_at > user_provider_snapshots.snapshot_at`,
              guard: ctx.guard,
            },
          ),
        );
      }
      const summary = add(state.summary, { listsRemoved: removed });
      statements.push(
        db.kysely
          .deleteFrom("import_run_pages")
          .where("user_id", "=", userId)
          .where("run_id", "=", runId)
          .where(ctx.guard),
        db.kysely
          .deleteFrom("import_run_lists")
          .where("user_id", "=", userId)
          .where("run_id", "=", runId)
          .where(ctx.guard),
        db.kysely
          .updateTable("import_runs")
          .set({
            status: "completed",
            finished_at: now,
            summary_json: JSON.stringify({ ...state, summary }),
          })
          .where("user_id", "=", userId)
          .where("id", "=", runId)
          .where(ctx.guard),
      );
      return { statements, result: summary };
    },
    runIsRunning(userId, runId),
  );
}

export async function latestImportRun(db: Db, userId: string): Promise<ImportRunInfo | null> {
  const run = await db.kysely
    .selectFrom("import_runs")
    .selectAll()
    .where("user_id", "=", userId)
    // A one-place sync (a partial Kakao Map run) isn't a sync she ran: her last sync stays shown.
    .where(sql<boolean>`NOT (source = 'kakao_map' AND complete = 0)`)
    .orderBy("started_at", "desc")
    .limit(1)
    .executeTakeFirst();
  if (!run) return null;
  const state = run.summary_json ? (JSON.parse(run.summary_json) as RunState) : null;
  const progress =
    run.status === "running"
      ? await runLists(db, userId, run.id).then((lists) => ({
          listsDone: lists.filter((l) => l.finished === 1).length,
          listCount: lists.length,
        }))
      : undefined;
  return {
    runId: run.id,
    status: run.status as ImportRunInfo["status"],
    startedAt: run.started_at,
    finishedAt: run.finished_at,
    summary: state?.summary ?? null,
    snapshotAt: Number(run.snapshot_at),
    source: run.source === "kakao_map" ? "kakao_map" : "kakao_list",
    ...(progress ? { progress } : {}),
  };
}

/** The running run's snapshot time and fetched list summaries (for the server-driven import). */
export async function runSnapshot(
  db: Db,
  userId: string,
  runId: string,
): Promise<{
  provider: string;
  source: ImportSource;
  snapshotAt: number;
  lists: ImportListSummary[];
}> {
  const { run } = await runningRun(db, userId, runId);
  const lists = (await runLists(db, userId, runId)).map((l) => ({
    externalId: l.external_id,
    name: l.name,
    ...(l.description == null ? {} : { description: l.description }),
    ...(l.owner_name == null ? {} : { ownerName: l.owner_name }),
    followed: l.followed === 1,
    itemCount: l.item_count,
  }));
  return {
    provider: run.provider,
    source: run.source === "kakao_map" ? "kakao_map" : "kakao_list",
    snapshotAt: Number(run.snapshot_at),
    lists,
  };
}

/** How long a running full sync counts as active (a full sync takes minutes). */
export const FULL_RUN_ACTIVE_MS = 10 * 60 * 1000;

/**
 * Whether a full (complete) sync of hers is running and started recently. A one-place sync is
 * refused then: starting its run would supersede the full sync. A run left running longer than
 * this was abandoned and blocks nothing (the daily clean-up closes it).
 */
export async function activeFullRun(db: Db, userId: string, now: number): Promise<boolean> {
  const row = await db.kysely
    .selectFrom("import_runs")
    .select("id")
    .where("user_id", "=", userId)
    .where("status", "=", "running")
    .where("complete", "=", 1)
    .where("started_at", ">", now - FULL_RUN_ACTIVE_MS)
    .executeTakeFirst();
  return row !== undefined;
}

/**
 * The one-place sync's removals: in lists her read covered in full, this place's memberships
 * the read no longer has are removed at the provider. Only this place, only the given lists she
 * has access to, never a membership a newer snapshot vouches for. Pending adds live in their own
 * table and are never touched. Returns how many were marked.
 */
export async function removePlaceFromLists(
  db: Db,
  userId: string,
  o: { placeId: string; listIds: string[]; keepItemIds: string[]; snapshotAt: number },
  now: number,
): Promise<number> {
  if (o.listIds.length === 0) return 0;
  const gone = sql<boolean>`place_id = ${o.placeId}
    AND ${inJson(db, "list_id", o.listIds)}
    AND list_id IN (SELECT list_id FROM user_lists WHERE user_id = ${userId} AND removed_at IS NULL AND deleted_at IS NULL)
    AND removed_at_provider IS NULL
    AND (provider_snapshot_at IS NULL OR provider_snapshot_at < ${o.snapshotAt})
    ${o.keepItemIds.length > 0 ? sql`AND NOT ${inJson(db, "id", o.keepItemIds)}` : sql``}`;
  return withWrite(db, async (ctx) => {
    const n = Number(
      (
        await db.kysely
          .selectFrom("list_items")
          .select(sql<number>`count(*)`.as("n"))
          .where(gone)
          .executeTakeFirst()
      )?.n ?? 0,
    );
    if (n === 0) return { statements: [], result: 0 };
    return {
      statements: [
        db.kysely
          .updateTable("list_items")
          .set({
            removed_at_provider: now,
            provider_snapshot_at: o.snapshotAt,
            updated_at: now,
            seq: ctx.seq,
          })
          .where(gone)
          .where(ctx.guard),
      ],
      result: n,
    };
  });
}
