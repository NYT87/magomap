import { exportUserData } from "@magomap/db/stores/export";
import {
  createSession,
  deleteAccount,
  deleteAllSessions,
  deleteSession,
  findOrCreateUserByIdentity,
  resolveSession,
  setDisplayName,
} from "@magomap/db/stores/users";
import { isStorableText, LIMITS, type Me } from "@magomap/domain";
import { usableNickname } from "@magomap/domain/providers/kakao";
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import type { AppEnv } from "../env";
import {
  authorizeUrl,
  isAllowed,
  isExtensionRedirect,
  KakaoError,
  kakaoUserFromCode,
} from "./kakao";
import {
  ACCOUNT_HEADER,
  clearSessionCookie,
  requireSession,
  requireUser,
  sessionTokenOf,
  setSessionCookie,
} from "./session";

const STATE_COOKIE = "mm_oauth_state";

function randomState(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Finds or creates the user for a Kakao account and opens a session for them. */
async function sessionFor(c: Context<AppEnv>, kakaoUserId: string, nickname: string | null) {
  const now = Date.now();
  const { userId } = await findOrCreateUserByIdentity(
    c.var.db,
    "kakao",
    kakaoUserId,
    nickname,
    now,
  );
  const { token, expiresAt } = await createSession(c.var.db, userId, now);
  return { token, expiresAt, userId };
}

async function signIn(c: Context<AppEnv>, kakaoUserId: string, nickname: string | null) {
  const { token, expiresAt } = await sessionFor(c, kakaoUserId, nickname);
  setSessionCookie(c, token, expiresAt);
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.get("/auth/kakao/start", (c) => {
  const state = randomState();
  setCookie(c, STATE_COOKIE, state, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/api/auth",
    maxAge: 600,
  });
  // "A different Kakao account": make Kakao ask, instead of reusing the browser's Kakao login.
  const forceLogin = c.req.query("account") === "other";
  return c.redirect(authorizeUrl(c.env, state, { forceLogin }), 302);
});

authRoutes.get("/auth/kakao/callback", async (c) => {
  const state = c.req.query("state");
  const code = c.req.query("code");
  const expected = getCookie(c, STATE_COOKIE);
  deleteCookie(c, STATE_COOKIE, { path: "/api/auth" });
  if (!state || !code || !expected || state !== expected) {
    return c.json({ error: "invalid_state" }, 400);
  }
  let kakao: Awaited<ReturnType<typeof kakaoUserFromCode>>;
  try {
    kakao = await kakaoUserFromCode(c.env, code);
  } catch (error) {
    if (error instanceof KakaoError) return c.json({ error: "kakao_unavailable" }, 502);
    throw error;
  }
  if (!isAllowed(c.env, kakao.kakaoUserId)) return c.redirect("/not-invited", 302);
  // Sign-in never takes Kakao's nickname: the name starts empty, then a Kakao Map sync fills it
  // with her Kakao Map nickname, or she types one.
  await signIn(c, kakao.kakaoUserId, null);
  return c.redirect("/", 302);
});

/**
 * The extension's sign-in: it ran Kakao Login itself (chrome.identity) and sends the code. The
 * same exchange, allowlist and user as the web sign-in; the session comes back as a token for
 * `Authorization: Bearer`, never as a cookie. Only the listed extension redirect URIs are taken.
 */
const extensionSignIn = z.object({
  code: z.string().min(1).max(2000),
  redirectUri: z.string().min(1).max(500),
});
authRoutes.post("/auth/kakao/extension", async (c) => {
  const body = extensionSignIn.safeParse(await c.req.json().catch(() => null));
  if (!body.success || !isExtensionRedirect(c.env, body.data.redirectUri)) {
    return c.json({ error: "invalid" }, 400);
  }
  let kakao: Awaited<ReturnType<typeof kakaoUserFromCode>>;
  try {
    kakao = await kakaoUserFromCode(c.env, body.data.code, body.data.redirectUri);
  } catch (error) {
    if (error instanceof KakaoError) return c.json({ error: "kakao_unavailable" }, 502);
    throw error;
  }
  if (!isAllowed(c.env, kakao.kakaoUserId)) return c.json({ error: "not_invited" }, 403);
  // Her own Kakao id comes back too: Kakao Map's default list (folder 0) is named with it.
  return c.json({
    ...(await sessionFor(c, kakao.kakaoUserId, null)),
    kakaoUserId: kakao.kakaoUserId,
  });
});

authRoutes.post("/auth/dev", async (c) => {
  if (c.env.ALLOW_DEV_LOGIN !== "true") return c.json({ error: "not_found" }, 404);
  const body = z
    .object({ kakaoUserId: z.string().min(1).max(100), nickname: z.string().max(100).optional() })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid" }, 400);
  await signIn(c, body.data.kakaoUserId, usableNickname(body.data.nickname) ?? null);
  return c.json({ ok: true });
});

/** The signed-in account, as /api/me answers it. */
async function meOf(c: Context<AppEnv>): Promise<Me> {
  const user = await c.var.db.kysely
    .selectFrom("users")
    .select("display_name")
    .where("id", "=", c.var.userId)
    .executeTakeFirst();
  const identities = await c.var.db.kysely
    .selectFrom("identities")
    .select(["provider", "provider_user_id"])
    .where("user_id", "=", c.var.userId)
    .execute();
  return {
    userId: c.var.userId,
    displayName: user?.display_name ?? null,
    identities: identities.map((i) => ({
      provider: i.provider as "kakao" | "google",
      idTail: i.provider_user_id.slice(-4),
    })),
  };
}

authRoutes.get("/me", requireSession, async (c) => c.json(await meOf(c)));

/** Edits the account's name; empty (or only spaces) clears it, so the next import may fill it. */
authRoutes.patch("/me", requireUser, async (c) => {
  const body = z
    .object({ displayName: z.string() })
    .safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.json({ error: "invalid" }, 400);
  const name = body.data.displayName.trim();
  if (Array.from(name).length > LIMITS.nickname || !isStorableText(name)) {
    return c.json({ error: "invalid" }, 400);
  }
  await setDisplayName(c.var.db, c.var.userId, name || null);
  return c.json(await meOf(c));
});

authRoutes.post("/auth/logout", async (c) => {
  const token = sessionTokenOf(c)?.token;
  if (token) {
    // A page showing another account (this browser signed in again elsewhere) can't sign this one out.
    const session = await resolveSession(c.var.db, token, Date.now());
    if (session && c.req.header(ACCOUNT_HEADER) !== session.userId) {
      return c.json({ error: "account_mismatch" }, 409);
    }
    await deleteSession(c.var.db, token);
  }
  clearSessionCookie(c);
  return c.body(null, 204);
});

authRoutes.post("/auth/logout-all", requireUser, async (c) => {
  await deleteAllSessions(c.var.db, c.var.userId);
  clearSessionCookie(c);
  return c.body(null, 204);
});

/** Everything of the account's own, as a JSON file to keep (docs/deploy.md, "Exporting one user's data"). */
authRoutes.get("/me/export", requireUser, async (c) => {
  const now = Date.now();
  const data = await exportUserData(c.var.db, c.var.userId, now);
  const day = new Date(now).toISOString().slice(0, 10);
  c.header("Content-Disposition", `attachment; filename="magomap-export-${day}.json"`);
  c.header("Cache-Control", "no-store");
  return c.body(JSON.stringify(data), 200, { "Content-Type": "application/json; charset=utf-8" });
});

authRoutes.delete("/account", requireUser, async (c) => {
  await deleteAccount(c.var.db, c.var.userId);
  clearSessionCookie(c);
  return c.body(null, 204);
});
