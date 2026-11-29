// What the extension's popup shows from magomap for a Kakao place: her links and her own diary
// notes (issue #98). Imported Kakao notes are the list notes, which the popup shows from Kakao.
import { env } from "cloudflare:workers";
import { dbFromD1 } from "@magomap/db/d1";
import { describe, expect, it } from "vitest";
import { call, devLogin } from "./helpers";

const T0 = 1_763_000_000_000;

const userIdOf = async (cookie: string) =>
  ((await (await call("/api/me", { headers: { cookie } })).json()) as { userId: string }).userId;

async function seedPlace(key: string) {
  await dbFromD1(env.DB)
    .kysely.insertInto("places")
    .values({
      id: `p_kakao_${key}`,
      title: "협재 카페",
      address: null,
      road_address: null,
      address_source: null,
      category: null,
      phone: null,
      lat: 33.39,
      lng: 126.24,
      provider_snapshot_at: null,
      created_at: T0,
      updated_at: T0,
      deleted_at: null,
      client_updated_at: 0,
      seq: 0,
    })
    .execute();
}

const base = (
  userId: string,
  id: string,
  placeId: string,
  at: number,
  deletedAt: number | null,
) => ({
  user_id: userId,
  id,
  place_id: placeId,
  created_at: at,
  updated_at: at,
  deleted_at: deletedAt,
  client_updated_at: at,
  seq: 0,
});

async function seedLink(userId: string, id: string, placeId: string, at: number, deleted = false) {
  await dbFromD1(env.DB)
    .kysely.insertInto("links")
    .values({
      ...base(userId, id, placeId, at, deleted ? at : null),
      url: `https://example.com/${id}`,
      title: id,
    })
    .execute();
}

async function seedNote(
  userId: string,
  id: string,
  placeId: string,
  at: number,
  origin: "user" | "import" = "user",
) {
  await dbFromD1(env.DB)
    .kysely.insertInto("visit_notes")
    .values({
      ...base(userId, id, placeId, at, null),
      visited_on: "2026-11-20",
      body: `note ${id}`,
      origin,
      origin_key: null,
      edited_by_user: 0,
    })
    .execute();
}

const read = (cookie: string, key: string) =>
  call(`/api/places/kakao/${key}`, { headers: { cookie } });

describe("a Kakao place's links and diary notes", () => {
  it("answers her links and her own notes, newest first, and nobody else's", async () => {
    const wife = await devLogin("read-1");
    const other = await devLogin("read-2");
    const wifeId = await userIdOf(wife);
    const otherId = await userIdOf(other);
    await seedPlace("5001");
    const P = "p_kakao_5001";
    await seedLink(wifeId, "11111111-1111-4111-8111-111111111111", P, T0 + 1);
    await seedLink(wifeId, "22222222-2222-4222-8222-222222222222", P, T0 + 2);
    await seedLink(wifeId, "33333333-3333-4333-8333-333333333333", P, T0 + 3, true);
    await seedLink(otherId, "44444444-4444-4444-8444-444444444444", P, T0 + 4);
    await seedNote(wifeId, "55555555-5555-4555-8555-555555555555", P, T0 + 1);
    await seedNote(wifeId, "kn_import", P, T0 + 2, "import");
    await seedNote(otherId, "66666666-6666-4666-8666-666666666666", P, T0 + 3);

    const res = await read(wife, "5001");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      placeId: string;
      links: { id: string; url: string; title: string | null; createdAt: number }[];
      visitNotes: { id: string; body: string; visitedOn: string | null; createdAt: number }[];
    };
    expect(body.placeId).toBe(P);
    expect(body.links.map((l) => l.id)).toEqual([
      "22222222-2222-4222-8222-222222222222",
      "11111111-1111-4111-8111-111111111111",
    ]);
    expect(body.links[0]).toEqual({
      id: "22222222-2222-4222-8222-222222222222",
      url: "https://example.com/22222222-2222-4222-8222-222222222222",
      title: "22222222-2222-4222-8222-222222222222",
      createdAt: T0 + 2,
    });
    expect(body.visitNotes).toEqual([
      {
        id: "55555555-5555-4555-8555-555555555555",
        body: "note 55555555-5555-4555-8555-555555555555",
        visitedOn: "2026-11-20",
        createdAt: T0 + 1,
      },
    ]);
  });

  it("an unknown place has no id and nothing in it", async () => {
    const cookie = await devLogin("read-3");
    const res = await read(cookie, "5999");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ placeId: null, links: [], visitNotes: [] });
  });

  it("takes an address docid", async () => {
    const cookie = await devLogin("read-5");
    await seedPlace("N34923295");
    const res = await read(cookie, "N34923295");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { placeId: string }).placeId).toBe("p_kakao_N34923295");
  });

  it("refuses a key that isn't a Kakao place id", async () => {
    const cookie = await devLogin("read-4");
    expect((await read(cookie, "0")).status).toBe(400);
    expect((await read(cookie, "abc")).status).toBe(400);
    expect((await read(cookie, "N")).status).toBe(400);
  });

  it("needs a session", async () => {
    expect((await call("/api/places/kakao/5001")).status).toBe(401);
  });
});
