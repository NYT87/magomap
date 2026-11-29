import { placeNotesOf } from "@magomap/db/stores/placeNotes";
import { placeRowId } from "@magomap/domain/ids";
import { KAKAO, KAKAO_PLACE_KEY } from "@magomap/domain/providers/kakao";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import type { AppEnv } from "../env";

export const placeRoutes = new Hono<AppEnv>();
placeRoutes.use("/places/*", requireUser);

/** A Kakao place's (or address's) links and her own diary notes, for the extension's popup. */
placeRoutes.get("/places/kakao/:key", async (c) => {
  const key = c.req.param("key");
  if (!KAKAO_PLACE_KEY.test(key)) return c.json({ error: "invalid" }, 400);
  return c.json(await placeNotesOf(c.var.db, c.var.userId, placeRowId(KAKAO, key)));
});
