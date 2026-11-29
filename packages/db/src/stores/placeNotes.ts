import type { Db } from "../core";

export interface PlaceNotes {
  placeId: string | null;
  links: { id: string; url: string; title: string | null; createdAt: number }[];
  visitNotes: { id: string; body: string; visitedOn: string | null; createdAt: number }[];
}

/**
 * One place's links and diary notes for one user, newest first, for the extension's popup.
 * Only her own notes (origin `user`): imported Kakao notes are list notes the popup shows from
 * Kakao Map itself. `placeId` is null when magomap has no such place.
 */
export async function placeNotesOf(db: Db, userId: string, placeId: string): Promise<PlaceNotes> {
  const [place, links, notes] = await Promise.all([
    db.kysely.selectFrom("places").select("id").where("id", "=", placeId).executeTakeFirst(),
    db.kysely
      .selectFrom("links")
      .select(["id", "url", "title", "created_at"])
      .where("user_id", "=", userId)
      .where("place_id", "=", placeId)
      .where("deleted_at", "is", null)
      .orderBy("created_at", "desc")
      .execute(),
    db.kysely
      .selectFrom("visit_notes")
      .select(["id", "body", "visited_on", "created_at"])
      .where("user_id", "=", userId)
      .where("place_id", "=", placeId)
      .where("origin", "=", "user")
      .where("deleted_at", "is", null)
      .orderBy("created_at", "desc")
      .execute(),
  ]);
  return {
    placeId: place ? placeId : null,
    links: links.map((l) => ({
      id: l.id,
      url: l.url,
      title: l.title,
      createdAt: Number(l.created_at),
    })),
    visitNotes: notes.map((n) => ({
      id: n.id,
      body: n.body,
      visitedOn: n.visited_on,
      createdAt: Number(n.created_at),
    })),
  };
}
