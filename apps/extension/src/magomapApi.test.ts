import { describe, expect, it, vi } from "vitest";
import { createMagomapApi, type MagomapDeps } from "./magomapApi";

const ORIGIN = "https://magomap.test";
const REDIRECT = "https://eccgkehfioodkgllihgbgkgfcifmghif.chromiumapp.org/kakao";

function memoryStorage(initial: Record<string, unknown> = {}) {
  const data: Record<string, unknown> = { ...initial };
  return {
    data,
    get: async (key: string) => (key in data ? { [key]: data[key] } : {}),
    set: async (items: Record<string, unknown>) => {
      Object.assign(data, items);
    },
    remove: async (key: string) => {
      delete data[key];
    },
  };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

function setup(
  o: {
    flow?: (url: string) => Promise<string | undefined>;
    fetch?: (url: string, init?: RequestInit) => Promise<Response>;
    stored?: Record<string, unknown>;
  } = {},
) {
  const local = memoryStorage(o.stored);
  const fetchFn = vi.fn(
    o.fetch ??
      (async (url: string) => {
        if (url.endsWith("/api/config")) return json(200, { kakaoRestKey: "rest-key" });
        if (url.endsWith("/api/auth/kakao/extension")) {
          return json(200, {
            token: "t".repeat(32),
            expiresAt: 9e12,
            userId: "u1",
            kakaoUserId: "111",
          });
        }
        return json(200, {});
      }),
  );
  let launchedUrl = "";
  const deps: MagomapDeps = {
    origin: ORIGIN,
    fetch: fetchFn as unknown as typeof fetch,
    local,
    identity: {
      getRedirectURL: (path) => `https://eccgkehfioodkgllihgbgkgfcifmghif.chromiumapp.org/${path}`,
      launchWebAuthFlow: async ({ url }) => {
        launchedUrl = url;
        const state = new URL(url).searchParams.get("state");
        return o.flow ? o.flow(url) : `${REDIRECT}?code=c0de&state=${state}`;
      },
    },
  };
  return { api: createMagomapApi(deps), local, fetchFn, launched: () => launchedUrl };
}

describe("magomap API client", () => {
  it("signs in through launchWebAuthFlow and stores the session", async () => {
    const { api, local, fetchFn, launched } = setup();
    expect(await api.signIn()).toEqual({ ok: true });
    const url = new URL(launched());
    expect(url.origin + url.pathname).toBe("https://kauth.kakao.com/oauth/authorize");
    expect(url.searchParams.get("client_id")).toBe("rest-key");
    expect(url.searchParams.get("redirect_uri")).toBe(REDIRECT);
    expect(url.searchParams.get("response_type")).toBe("code");
    const exchange = fetchFn.mock.calls.find(([u]) => String(u).endsWith("/kakao/extension"));
    expect(JSON.parse(String(exchange?.[1]?.body))).toEqual({
      code: "c0de",
      redirectUri: REDIRECT,
    });
    expect(local.data.session).toEqual({
      token: "t".repeat(32),
      expiresAt: 9e12,
      userId: "u1",
      kakaoUserId: "111",
    });
  });

  it("signing in with another account makes Kakao ask which account", async () => {
    const { api, launched } = setup();
    await api.signIn({ otherAccount: true });
    expect(new URL(launched()).searchParams.get("prompt")).toBe("login");
    await api.signIn();
    expect(new URL(launched()).searchParams.get("prompt")).toBeNull();
  });

  it("refuses a returned state that differs", async () => {
    const { api, local } = setup({ flow: async () => `${REDIRECT}?code=c0de&state=forged` });
    expect(await api.signIn()).toEqual({ ok: false, error: "unavailable" });
    expect(local.data.session).toBeUndefined();
  });

  it("a closed Kakao window is cancelled, not an error", async () => {
    const { api } = setup({
      flow: async () => {
        throw new Error("The user did not approve access.");
      },
    });
    expect(await api.signIn()).toEqual({ ok: false, error: "cancelled" });
  });

  it("someone not invited is told so", async () => {
    const { api, local } = setup({
      fetch: async (url) =>
        url.endsWith("/api/config")
          ? json(200, { kakaoRestKey: "rest-key" })
          : json(403, { error: "not_invited" }),
    });
    expect(await api.signIn()).toEqual({ ok: false, error: "not_invited" });
    expect(local.data.session).toBeUndefined();
  });

  it("requests carry the bearer and the account header", async () => {
    const session = { token: "s".repeat(32), expiresAt: 9e12, userId: "u1" };
    const { api, fetchFn } = setup({ stored: { session } });
    const res = await api.request("/api/places/kakao/1");
    expect(res).toEqual({ ok: true, status: 200, body: {} });
    const headers = new Headers(fetchFn.mock.calls[0]?.[1]?.headers);
    expect(fetchFn.mock.calls[0]?.[0]).toBe(`${ORIGIN}/api/places/kakao/1`);
    expect(headers.get("authorization")).toBe(`Bearer ${"s".repeat(32)}`);
    expect(headers.get("x-magomap-user")).toBe("u1");
    // Never the browser's cookie for magomap's website (it may be another account's).
    expect(fetchFn.mock.calls[0]?.[1]?.credentials).toBe("omit");
  });

  it("a 401 drops the stored session and answers signed_out", async () => {
    const session = { token: "s".repeat(32), expiresAt: 9e12, userId: "u1" };
    const { api, local } = setup({
      stored: { session },
      fetch: async () => json(401, { error: "unauthorized" }),
    });
    expect(await api.request("/api/places/kakao/1")).toEqual({ ok: false, error: "signed_out" });
    expect(local.data.session).toBeUndefined();
  });

  it("without a session nothing is sent", async () => {
    const { api, fetchFn } = setup();
    expect(await api.request("/api/places/kakao/1")).toEqual({ ok: false, error: "signed_out" });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("a network failure is unavailable", async () => {
    const session = { token: "s".repeat(32), expiresAt: 9e12, userId: "u1" };
    const { api, local } = setup({
      stored: { session },
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    expect(await api.request("/api/x")).toEqual({ ok: false, error: "unavailable" });
    expect(local.data.session).toEqual(session);
  });

  it("a slid expiry header updates expiresAt", async () => {
    const session = { token: "s".repeat(32), expiresAt: 1000, userId: "u1" };
    const { api, local } = setup({
      stored: { session },
      fetch: async () => json(200, {}, { "x-magomap-session-expires": "5000" }),
    });
    await api.request("/api/x");
    expect((local.data.session as { expiresAt: number }).expiresAt).toBe(5000);
  });

  it("sign-out ends the session on the server and forgets it", async () => {
    const session = { token: "s".repeat(32), expiresAt: 9e12, userId: "u1" };
    const { api, local, fetchFn } = setup({ stored: { session } });
    await api.signOut();
    expect(fetchFn.mock.calls[0]?.[0]).toBe(`${ORIGIN}/api/auth/logout`);
    expect(local.data.session).toBeUndefined();
  });
});
