/**
 * The extension's own way into magomap's API (issue #98): it signs in with Kakao Login through
 * `chrome.identity`, magomap's server exchanges the code and answers a session token, and every
 * request carries it as `Authorization: Bearer`. The token lives in `chrome.storage.local` and is
 * used only here, in the background worker. It is never logged or handed to a page.
 */

export interface Session {
  token: string;
  expiresAt: number;
  userId: string;
  /** Her Kakao user id: Kakao Map's default list (folder 0) is named with it. */
  kakaoUserId?: string;
}

export interface MagomapDeps {
  /** magomap's origin, e.g. `https://magomap.jmn8718.workers.dev`. */
  origin: string;
  fetch: typeof fetch;
  local: {
    get: (key: string) => Promise<Record<string, unknown>>;
    set: (items: Record<string, unknown>) => Promise<void>;
    remove: (key: string) => Promise<void>;
  };
  identity: {
    getRedirectURL: (path: string) => string;
    launchWebAuthFlow: (details: {
      url: string;
      interactive: boolean;
    }) => Promise<string | undefined>;
  };
}

export type SignInResult =
  | { ok: true }
  | { ok: false; error: "not_invited" | "cancelled" | "unavailable" };

export type ApiResult =
  | { ok: true; status: number; body: unknown }
  | { ok: false; error: "signed_out" | "unavailable" };

const SESSION_KEY = "session";
const EXPIRES_HEADER = "x-magomap-session-expires";
const REQUEST_TIMEOUT_MS = 30_000;

function isSession(value: unknown): value is Session {
  if (typeof value !== "object" || value === null) return false;
  const s = value as Record<string, unknown>;
  return (
    typeof s.token === "string" &&
    s.token.length > 0 &&
    typeof s.userId === "string" &&
    typeof s.expiresAt === "number"
  );
}

function randomState(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export function createMagomapApi(d: MagomapDeps) {
  const url = (path: string) => `${d.origin}${path}`;
  const timed = (init: RequestInit = {}): RequestInit => ({
    ...init,
    // The session is the bearer token; the browser's cookie for magomap's website may belong to
    // whoever is signed in there, another account.
    credentials: "omit",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });

  async function session(): Promise<Session | null> {
    const stored = (await d.local.get(SESSION_KEY))[SESSION_KEY];
    return isSession(stored) ? stored : null;
  }

  /** `otherAccount`: Kakao asks which account, instead of reusing the browser's Kakao login. */
  async function signIn(o: { otherAccount?: boolean } = {}): Promise<SignInResult> {
    let restKey: unknown;
    try {
      const config = await d.fetch(url("/api/config"), timed());
      restKey = ((await config.json()) as { kakaoRestKey?: unknown }).kakaoRestKey;
    } catch {
      return { ok: false, error: "unavailable" };
    }
    if (typeof restKey !== "string" || restKey === "") return { ok: false, error: "unavailable" };

    const redirectUri = d.identity.getRedirectURL("kakao");
    const state = randomState();
    const authorize = new URL("https://kauth.kakao.com/oauth/authorize");
    authorize.searchParams.set("client_id", restKey);
    authorize.searchParams.set("redirect_uri", redirectUri);
    authorize.searchParams.set("response_type", "code");
    authorize.searchParams.set("state", state);
    // Kakao Login's prompt=login, as the web app's "A different Kakao account".
    if (o.otherAccount) authorize.searchParams.set("prompt", "login");

    let returned: string | undefined;
    try {
      returned = await d.identity.launchWebAuthFlow({
        url: authorize.toString(),
        interactive: true,
      });
    } catch {
      // She closed Kakao's window (or declined): not an error to show.
      return { ok: false, error: "cancelled" };
    }
    if (!returned) return { ok: false, error: "cancelled" };
    const answer = new URL(returned);
    if (answer.searchParams.get("error")) return { ok: false, error: "cancelled" };
    const code = answer.searchParams.get("code");
    if (!code || answer.searchParams.get("state") !== state) {
      return { ok: false, error: "unavailable" };
    }

    try {
      const res = await d.fetch(
        url("/api/auth/kakao/extension"),
        timed({
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code, redirectUri }),
        }),
      );
      if (res.status === 403) return { ok: false, error: "not_invited" };
      if (!res.ok) return { ok: false, error: "unavailable" };
      const body: unknown = await res.json();
      if (!isSession(body)) return { ok: false, error: "unavailable" };
      await d.local.set({
        [SESSION_KEY]: {
          token: body.token,
          expiresAt: body.expiresAt,
          userId: body.userId,
          ...(typeof body.kakaoUserId === "string" ? { kakaoUserId: body.kakaoUserId } : {}),
        },
      });
      return { ok: true };
    } catch {
      return { ok: false, error: "unavailable" };
    }
  }

  /** A magomap request as the signed-in user. A 401 forgets the session. */
  async function request(path: string, init: RequestInit = {}): Promise<ApiResult> {
    const current = await session();
    if (!current) return { ok: false, error: "signed_out" };
    const headers = new Headers(init.headers);
    headers.set("authorization", `Bearer ${current.token}`);
    headers.set("x-magomap-user", current.userId);
    let res: Response;
    try {
      res = await d.fetch(url(path), timed({ ...init, headers }));
    } catch {
      return { ok: false, error: "unavailable" };
    }
    if (res.status === 401) {
      await d.local.remove(SESSION_KEY);
      return { ok: false, error: "signed_out" };
    }
    const slid = Number(res.headers.get(EXPIRES_HEADER));
    if (Number.isSafeInteger(slid) && slid > current.expiresAt) {
      await d.local.set({ [SESSION_KEY]: { ...current, expiresAt: slid } });
    }
    let body: unknown = null;
    try {
      body = await res.json();
    } catch {
      body = null;
    }
    return { ok: true, status: res.status, body };
  }

  async function signOut(): Promise<void> {
    // Best effort on the server; the token is forgotten here either way.
    await request("/api/auth/logout", { method: "POST" }).catch(() => undefined);
    await d.local.remove(SESSION_KEY);
  }

  return { signIn, signOut, request, session };
}

export type MagomapApi = ReturnType<typeof createMagomapApi>;
