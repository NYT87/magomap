import type { SearchResult } from "@magomap/domain";
import { Hono } from "hono";
import { requireUser } from "../auth/session";
import type { AppEnv } from "../env";
import { type KakaoDocument, toSearchResult } from "./kakaoLocal";
import { findNearby, NEARBY_CATEGORY_GROUPS, parseNearbyPoint, parseNearbyRadius } from "./nearby";
import { signSearchResult } from "./signing";

export const searchRoutes = new Hono<AppEnv>();
searchRoutes.use("/search/*", requireUser);

/** Kakao Local keyword search: https://developers.kakao.com/docs/latest/en/local/dev-guide#search-by-keyword */
searchRoutes.get("/search/places", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 1 || q.length > 100) return c.json({ error: "invalid" }, 400);
  const page = Math.min(Math.max(Number(c.req.query("page") ?? 1) || 1, 1), 45);

  if (c.env.SEARCH_LIMITER) {
    const { success } = await c.env.SEARCH_LIMITER.limit({ key: c.var.userId });
    if (!success) return c.json({ error: "rate_limited" }, 429);
  }

  const url = new URL("https://dapi.kakao.com/v2/local/search/keyword.json");
  url.searchParams.set("query", q);
  url.searchParams.set("page", String(page));
  url.searchParams.set("sort", "accuracy");
  const lat = Number(c.req.query("lat"));
  const lng = Number(c.req.query("lng"));
  if (c.req.query("lat") && c.req.query("lng") && Number.isFinite(lat) && Number.isFinite(lng)) {
    url.searchParams.set("x", String(lng));
    // Nearby places rank first; no radius, so a place elsewhere in Korea is still found.
    url.searchParams.set("y", String(lat));
  }

  let res: Response;
  try {
    res = await fetch(url, { headers: { authorization: `KakaoAK ${c.env.KAKAO_REST_API_KEY}` } });
  } catch {
    return c.json({ error: "search_unavailable" }, 502);
  }
  if (!res.ok) return c.json({ error: "search_unavailable" }, 502);
  const body = (await res.json()) as { documents?: KakaoDocument[]; meta?: { is_end?: boolean } };
  const results = (body.documents ?? []).flatMap((d) => toSearchResult(d) ?? []);
  const now = Date.now();
  const signed: SearchResult[] = results.map((r) => ({
    ...r,
    ...signSearchResult(c.env.SIGNING_SECRET, r, now),
  }));
  return c.json({ results: signed, isEnd: body.meta?.is_end ?? true });
});

/** The Kakao places nearest a point on the map (a right-click or long-press), nearest first. */
searchRoutes.get("/search/nearby", async (c) => {
  const point = parseNearbyPoint(c.req.query("lat"), c.req.query("lng"));
  const radiusM = parseNearbyRadius(c.req.query("radius"));
  if (!point || radiusM === null) return c.json({ error: "invalid" }, 400);

  // One search per Kakao call a press makes (six), all charged before any call: the per-user
  // limit then guards the Kakao daily quota as it does for keyword search.
  if (c.env.SEARCH_LIMITER) {
    for (const _group of NEARBY_CATEGORY_GROUPS) {
      const { success } = await c.env.SEARCH_LIMITER.limit({ key: c.var.userId });
      if (!success) return c.json({ error: "rate_limited" }, 429);
    }
  }

  const results = await findNearby(
    c.env.KAKAO_REST_API_KEY,
    c.env.SIGNING_SECRET,
    point,
    Date.now(),
    radiusM,
  );
  if (!results) return c.json({ error: "search_unavailable" }, 502);
  return c.json({ results });
});
