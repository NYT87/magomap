import { env } from "cloudflare:workers";
import { dbFromD1 } from "@magomap/db/d1";
import { HttpResponse, http } from "msw";
import { describe, expect, it } from "vitest";
import { call, devLogin } from "./helpers";
import { network } from "./msw";

const REDIRECT = "https://eccgkehfioodkgllihgbgkgfcifmghif.chromiumapp.org/kakao";

/** Kakao, answering only the right code, secret and redirect URI; records what it was sent. */
function mockKakao(kakaoId: number) {
  const seen: { redirectUri: string | null; calls: number } = { redirectUri: null, calls: 0 };
  network.use(
    http.post("https://kauth.kakao.com/oauth/token", async ({ request }) => {
      seen.calls += 1;
      const form = new URLSearchParams(await request.text());
      seen.redirectUri = form.get("redirect_uri");
      if (form.get("code") !== "good-code" || form.get("client_secret") !== "test-client-secret") {
        return HttpResponse.json({ error: "invalid_grant" }, { status: 400 });
      }
      return HttpResponse.json({ access_token: "kakao-access", token_type: "bearer" });
    }),
    http.get("https://kapi.kakao.com/v2/user/me", ({ request }) => {
      if (request.headers.get("authorization") !== "Bearer kakao-access") {
        return HttpResponse.json({}, { status: 401 });
      }
      return HttpResponse.json({ id: kakaoId, properties: { nickname: "지은" } });
    }),
  );
  return seen;
}

const signIn = (body: unknown) =>
  call("/api/auth/kakao/extension", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const pull = (token: string | null, userId: string) =>
  call("/api/sync/pull", {
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      "x-magomap-user": userId,
    },
  });

describe("extension sign-in", () => {
  it("signs in an allowlisted Kakao user and returns a session token", async () => {
    const seen = mockKakao(111);
    const res = await signIn({ code: "good-code", redirectUri: REDIRECT });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      token: string;
      expiresAt: number;
      userId: string;
      kakaoUserId: string;
    };
    expect(body.token.length).toBeGreaterThan(20);
    // Her own Kakao id: the extension names her Kakao default list (folder 0) with it.
    expect(body.kakaoUserId).toBe("111");
    expect(body.userId).toBeTruthy();
    expect(body.expiresAt).toBeGreaterThan(Date.now());
    expect(res.headers.getSetCookie()).toEqual([]);
    expect(seen.redirectUri).toBe(REDIRECT);
  });

  it("refuses a redirect URI not in the allowlist", async () => {
    const seen = mockKakao(111);
    const res = await signIn({ code: "good-code", redirectUri: "https://evil.example/cb" });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid" });
    expect(seen.calls).toBe(0);
  });

  it("refuses someone not on the allowlist", async () => {
    mockKakao(999);
    const res = await signIn({ code: "good-code", redirectUri: REDIRECT });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "not_invited" });
    const db = dbFromD1(env.DB);
    const identity = await db.kysely
      .selectFrom("identities")
      .selectAll()
      .where("provider_user_id", "=", "999")
      .executeTakeFirst();
    expect(identity).toBeUndefined();
  });

  it("answers kakao_unavailable when Kakao refuses the code", async () => {
    mockKakao(111);
    const res = await signIn({ code: "bad-code", redirectUri: REDIRECT });
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({ error: "kakao_unavailable" });
  });

  it("the bearer token opens requireUser routes like the cookie", async () => {
    mockKakao(111);
    const { token, userId } = (await (
      await signIn({ code: "good-code", redirectUri: REDIRECT })
    ).json()) as { token: string; userId: string };
    expect((await pull(token, userId)).status).toBe(200);
    const mismatch = await pull(token, "someone-else");
    expect(mismatch.status).toBe(409);
    expect(await mismatch.json()).toEqual({ error: "account_mismatch" });
    expect((await pull(null, userId)).status).toBe(401);
    expect((await pull("not-a-token", userId)).status).toBe(401);
  });

  it("a bearer wins over the website's cookie for another account in the same browser", async () => {
    mockKakao(111);
    const { token, userId } = (await (
      await signIn({ code: "good-code", redirectUri: REDIRECT })
    ).json()) as { token: string; userId: string };
    // The browser is signed in to magomap's website as someone else.
    const web = await devLogin("222");
    const res = await call("/api/sync/pull", {
      headers: { cookie: web, authorization: `Bearer ${token}`, "x-magomap-user": userId },
    });
    expect(res.status).toBe(200);
  });

  it("logout with a bearer ends that session", async () => {
    mockKakao(111);
    const { token, userId } = (await (
      await signIn({ code: "good-code", redirectUri: REDIRECT })
    ).json()) as { token: string; userId: string };
    const out = await call("/api/auth/logout", {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "x-magomap-user": userId },
    });
    expect(out.status).toBe(204);
    expect((await pull(token, userId)).status).toBe(401);
  });

  it("the extension's sign-in finds the same user as the web sign-in", async () => {
    mockKakao(222);
    const start = await call("/api/auth/kakao/start");
    const state = new URL(start.headers.get("location") ?? "").searchParams.get("state");
    await call(`/api/auth/kakao/callback?code=good-code&state=${state}`, {
      headers: { cookie: `mm_oauth_state=${state}` },
    });
    const db = dbFromD1(env.DB);
    const web = await db.kysely
      .selectFrom("identities")
      .select("user_id")
      .where("provider_user_id", "=", "222")
      .executeTakeFirstOrThrow();
    const res = await signIn({ code: "good-code", redirectUri: REDIRECT });
    expect(((await res.json()) as { userId: string }).userId).toBe(web.user_id);
  });

  it("config exposes the REST key and not the secret", async () => {
    const res = await call("/api/config");
    const text = await res.text();
    expect(JSON.parse(text).kakaoRestKey).toBe("test-rest-key");
    expect(text).not.toContain("test-client-secret");
  });
});
