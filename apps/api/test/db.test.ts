// A request abandoned mid-query (the browser cancelled it) must not wedge the database for every
// later request on the same Worker instance (production, 2026-11-29 08:25: one cancelled
// /sync/pull held Kysely's connection lock, and every request after it failed in ~1 ms).
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { openDb } from "../src/db";

describe("openDb", () => {
  it("a request still reaches the database after an earlier one never released the connection", async () => {
    const first = openDb(env).db;
    // Holds the connection forever, as a request torn down mid-query does.
    void first.kysely.connection().execute(() => new Promise<never>(() => {}));
    const second = openDb(env).db;
    const outcome = await Promise.race([
      second.kysely
        .selectFrom("users")
        .select("id")
        .limit(1)
        .execute()
        .then(() => "answered"),
      new Promise((resolve) => setTimeout(() => resolve("stuck"), 1000)),
    ]);
    expect(outcome).toBe("answered");
  });
});
