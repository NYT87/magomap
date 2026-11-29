import { resolveSession, SESSION_TTL_MS } from "@magomap/db/stores/users";
import type { Context, MiddlewareHandler } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import type { AppEnv } from "../env";

export const SESSION_COOKIE = "mm_session";

export function setSessionCookie(c: Context<AppEnv>, token: string, expiresAt: number): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    expires: new Date(expiresAt),
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  });
}

export function clearSessionCookie(c: Context<AppEnv>): void {
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true, httpOnly: true, sameSite: "Lax" });
}

/** Where a bearer session's slid expiry is sent back (the extension has no cookie). */
export const SESSION_EXPIRES_HEADER = "x-magomap-session-expires";

/**
 * The request's session token and how it came: `Authorization: Bearer` (the extension, which
 * signs in with its own Kakao Login), else the cookie (the web app). A bearer comes first: the
 * extension's requests can carry the browser's cookie for whoever is signed in to the website.
 */
export function sessionTokenOf(c: Context<AppEnv>): { token: string; bearer: boolean } | null {
  const match = /^Bearer ([A-Za-z0-9_-]{16,200})$/.exec(c.req.header("authorization") ?? "");
  if (match?.[1]) return { token: match[1], bearer: true };
  const cookie = getCookie(c, SESSION_COOKIE);
  return cookie ? { token: cookie, bearer: false } : null;
}

/** The header naming the account a client's request acts for (its local database's owner). */
export const ACCOUNT_HEADER = "x-magomap-user";

async function session(c: Context<AppEnv>, next: () => Promise<void>, checkAccount: boolean) {
  const sent = sessionTokenOf(c);
  const found = sent ? await resolveSession(c.var.db, sent.token, Date.now()) : null;
  if (!found || !sent) return c.json({ error: "unauthorized" }, 401);
  // Another tab signed in as someone else: refuse, so one account's data never lands in the other.
  const claimed = c.req.header(ACCOUNT_HEADER);
  // A request that doesn't say (an app from before this check) is refused too: reloading fixes it.
  if (checkAccount && claimed !== found.userId) {
    return c.json({ error: "account_mismatch" }, 409);
  }
  if (found.refreshedExpiresAt) {
    if (sent.bearer) c.header(SESSION_EXPIRES_HEADER, String(found.refreshedExpiresAt));
    else setSessionCookie(c, sent.token, found.refreshedExpiresAt);
  }
  c.set("userId", found.userId);
  await next();
}

/**
 * Requires a valid session for the account the request claims to act for; sets `userId`, and
 * slides the cookie when the session was extended.
 */
export const requireUser: MiddlewareHandler<AppEnv> = (c, next) => session(c, next, true);

/** Requires a valid session, whoever it belongs to (who-am-I). */
export const requireSession: MiddlewareHandler<AppEnv> = (c, next) => session(c, next, false);
