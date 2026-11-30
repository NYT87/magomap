import { env } from "cloudflare:workers";
import { dbFromD1 } from "@magomap/db/d1";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { call, cookieFrom, devLogin, setCookieHeader } from "./helpers";
import { network } from "./msw";

function mockKakao(kakaoId: number, nickname = "지은") {
  network.use(
    http.post("https://kauth.kakao.com/oauth/token", async ({ request }) => {
      const form = new URLSearchParams(await request.text());
      if (form.get("code") !== "good-code" || form.get("client_secret") !== "test-client-secret") {
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }
      return HttpResponse.json({ access_token: "kakao-access", token_type: "bearer" });
    }),
    http.get("https://kapi.kakao.com/v2/user/me", ({ request }) => {
      if (request.headers.get("authorization") !== "Bearer kakao-access") {
        return HttpResponse.json({}, { status: 401 });
      }
      return HttpResponse.json({ id: kakaoId, properties: { nickname } });
    }),
  );
}

async function startState(): Promise<string> {
  const res = await call("/api/auth/kakao/start");
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location") ?? "");
  expect(location.origin + location.pathname).toBe("https://kauth.kakao.com/oauth/authorize");
  expect(location.searchParams.get("client_id")).toBe("test-rest-key");
  const state = cookieFrom(res, "mm_oauth_state");
  expect(state).toBeTruthy();
  expect(location.searchParams.get("state")).toBe(state);
  return state as string;
}

const callback = (state: string, cookieState = state) =>
  call(`/api/auth/kakao/callback?code=good-code&state=${state}`, {
    headers: { cookie: `mm_oauth_state=${cookieState}` },
  });

describe("Kakao sign-in", () => {
  it("rejects a callback whose state doesn't match the cookie", async () => {
    const state = await startState();
    const res = await callback(state, "something-else");
    expect(res.status).toBe(400);
  });

  it("sends someone not on the allowlist to /not-invited and creates no user", async () => {
    mockKakao(999);
    const res = await callback(await startState());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/not-invited");
    expect(cookieFrom(res, "mm_session")).toBeUndefined();
    const users = await dbFromD1(env.DB).kysely.selectFrom("identities").selectAll().execute();
    expect(users.filter((u) => u.provider_user_id === "999")).toHaveLength(0);
  });

  it("signs in an allowed user with a secure session cookie", async () => {
    mockKakao(111);
    const res = await callback(await startState());
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
    const header = setCookieHeader(res, "mm_session") ?? "";
    expect(header).toMatch(/HttpOnly/);
    expect(header).toMatch(/Secure/);
    expect(header).toMatch(/SameSite=Lax/);
    expect(header).toMatch(/Path=\//);

    const me = await call("/api/me", {
      headers: { cookie: `mm_session=${cookieFrom(res, "mm_session")}` },
    });
    expect(me.status).toBe(200);
    // Kakao sent a nickname, but magomap never takes it: the name starts empty.
    expect(await me.json()).toMatchObject({
      displayName: null,
      // Only the id's last 4 characters, so Account can say which Kakao account it is.
      identities: [{ provider: "kakao", idTail: "111" }],
    });
  });

  it("lets anyone in when the allowlist is empty", async () => {
    mockKakao(555);
    const state = await startState();
    const res = await call(
      `/api/auth/kakao/callback?code=good-code&state=${state}`,
      { headers: { cookie: `mm_oauth_state=${state}` } },
      { ALLOWED_KAKAO_USER_IDS: "" },
    );
    expect(res.headers.get("location")).toBe("/");
  });

  it("answers 502 when Kakao fails, without leaking the secret", async () => {
    network.use(
      http.post("https://kauth.kakao.com/oauth/token", () =>
        HttpResponse.json({}, { status: 500 }),
      ),
    );
    const res = await callback(await startState());
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("test-client-secret");
  });
});

describe("session and account", () => {
  it("requires a session for /api/me", async () => {
    expect((await call("/api/me")).status).toBe(401);
  });

  it("revokes the session on logout", async () => {
    const cookie = await devLogin();
    expect((await call("/api/me", { headers: { cookie } })).status).toBe(200);
    await call("/api/auth/logout", { method: "POST", headers: { cookie } });
    expect((await call("/api/me", { headers: { cookie } })).status).toBe(401);
  });

  it("revokes every session on logout-all", async () => {
    const a = await devLogin();
    const b = await devLogin();
    await call("/api/auth/logout-all", { method: "POST", headers: { cookie: a } });
    expect((await call("/api/me", { headers: { cookie: b } })).status).toBe(401);
  });

  it("exports the account's data as a download, only for a signed-in account", async () => {
    expect((await call("/api/me/export")).status).toBe(401);
    const cookie = await devLogin("333");
    const res = await call("/api/me/export", { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toMatch(
      /^attachment; filename="magomap-export-\d{4}-\d{2}-\d{2}\.json"$/,
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as { format: string; version: number };
    expect(body).toMatchObject({ format: "magomap-export", version: 1 });
    // A page showing another account is refused, like every account request.
    const wrong = await call("/api/me/export", { headers: { cookie, "x-magomap-user": "nobody" } });
    expect(wrong.status).toBe(409);
  });

  it("deletes the account", async () => {
    const cookie = await devLogin("222");
    expect((await call("/api/account", { method: "DELETE", headers: { cookie } })).status).toBe(
      204,
    );
    expect((await call("/api/me", { headers: { cookie } })).status).toBe(401);
    const ids = await dbFromD1(env.DB).kysely.selectFrom("identities").selectAll().execute();
    expect(ids.filter((i) => i.provider_user_id === "222")).toHaveLength(0);
  });
});

describe("dev login, health and config", () => {
  it("hides dev login unless ALLOW_DEV_LOGIN is true", async () => {
    const res = await call(
      "/api/auth/dev",
      {
        method: "POST",
        body: JSON.stringify({ kakaoUserId: "111" }),
        headers: { "content-type": "application/json" },
      },
      { ALLOW_DEV_LOGIN: "false" },
    );
    expect(res.status).toBe(404);
  });

  it("reports the build on /api/health", async () => {
    const res = await call(
      "/api/health",
      {},
      {
        APP_VERSION: "0.1.1",
        APP_COMMIT: "a1b2c3d",
        APP_BUILT_AT: "2026-11-20T05:02:00.000Z",
      },
    );
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      ok: true,
      db: "d1",
      version: "0.1.1",
      commit: "a1b2c3d",
      builtAt: "2026-11-20T05:02:00.000Z",
    });
  });

  it("reports a dev build without them", async () => {
    const res = await call("/api/health");
    expect(await res.json()).toEqual({
      ok: true,
      db: "d1",
      version: "dev",
      commit: "unknown",
      builtAt: null,
    });
  });

  it("serves the public config", async () => {
    expect(await (await call("/api/config")).json()).toEqual({
      kakaoJavascriptKey: "test-js-key",
      kakaoRestKey: "test-rest-key",
      devLoginEnabled: true,
    });
    expect(
      await (
        await call(
          "/api/config",
          {},
          { ALLOW_DEV_LOGIN: "false", KAKAO_JAVASCRIPT_KEY: "", KAKAO_REST_API_KEY: "" },
        )
      ).json(),
    ).toEqual({
      kakaoJavascriptKey: null,
      kakaoRestKey: null,
      devLoginEnabled: false,
    });
  });

  describe("PATCH /api/me", () => {
    const patch = (cookie: string, body: unknown) => ({
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify(body),
    });

    it("saves a trimmed name and answers the account", async () => {
      const cookie = await devLogin("111");
      const res = await call("/api/me", patch(cookie, { displayName: "  지은  " }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ displayName: "지은" });
    });

    it("refuses a name over 40 characters, or one that can't be stored", async () => {
      const cookie = await devLogin("111");
      for (const displayName of ["가".repeat(41), "a\u0000b", 5]) {
        const res = await call("/api/me", patch(cookie, { displayName }));
        expect(res.status).toBe(400);
        expect(await res.json()).toEqual({ error: "invalid" });
      }
    });

    it("needs a session", async () => {
      expect((await call("/api/me", patch("", { displayName: "x" }))).status).toBe(401);
    });
  });

  it("start asks Kakao for a fresh login only when asked", async () => {
    const at = async (path: string) => {
      const res = await call(path);
      expect(res.status).toBe(302);
      return new URL(res.headers.get("location") ?? "");
    };
    const plain = await at("/api/auth/kakao/start");
    const other = await at("/api/auth/kakao/start?account=other");
    expect(other.searchParams.get("prompt")).toBe("login");
    for (const key of ["client_id", "redirect_uri", "response_type"]) {
      expect(other.searchParams.get(key)).toBe(plain.searchParams.get(key));
    }
    expect(other.searchParams.get("state")).toBeTruthy();
    // Nothing else is added, and any other value means a normal sign-in.
    expect([...other.searchParams.keys()].sort()).toEqual(
      ["client_id", "prompt", "redirect_uri", "response_type", "state"].sort(),
    );
    for (const path of [
      "/api/auth/kakao/start",
      "/api/auth/kakao/start?account=me",
      "/api/auth/kakao/start?account=other&prompt=none",
    ]) {
      const url = await at(path);
      if (path.endsWith("prompt=none")) expect(url.searchParams.get("prompt")).toBe("login");
      else expect(url.searchParams.has("prompt")).toBe(false);
    }
  });
});
