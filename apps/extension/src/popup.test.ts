// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { KAKAO_PLACE_COLORS } from "@magomap/domain/providers/kakao";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COLORS, type PopupChrome, startPopup } from "./popup";
import type { PopupState } from "./popupJobs";

// Paths, not URLs: under jsdom `URL` is jsdom's, which Node's fs doesn't take.
const here = dirname(fileURLToPath(import.meta.url));
const en = JSON.parse(readFileSync(join(here, "../_locales/en/messages.json"), "utf8"));
const ko = JSON.parse(readFileSync(join(here, "../_locales/ko/messages.json"), "utf8"));
const source = readFileSync(join(here, "popup.ts"), "utf8");

const K = "26338954";
const placeState = (o: Partial<PopupState> = {}): PopupState => ({
  signedIn: true,
  place: { key: K, title: "협재 카페" },
  kakao: {
    readAt: 1,
    lists: [
      { folderId: 11, name: "제주", color: "01", own: true, seq: 1, memo: "창가 자리" },
      { folderId: 12, name: "남의 리스트", color: "03", own: false, seq: 2, memo: "" },
    ],
    candidates: [{ folderId: 14, name: "빈 리스트" }],
  },
  pending: false,
  ...o,
});

function stub(
  answers: Record<string, unknown | ((m: Record<string, unknown>) => unknown)> = {},
  drafts: Record<string, unknown> = {},
) {
  const sent: Record<string, unknown>[] = [];
  const store: Record<string, unknown> = { ...drafts };
  const api: PopupChrome = {
    runtime: {
      sendMessage: vi.fn(async (m: Record<string, unknown>) => {
        sent.push(m);
        const a = answers[m.type as string];
        return typeof a === "function" ? (a as (m: Record<string, unknown>) => unknown)(m) : a;
      }),
    },
    i18n: { getMessage: (key: string) => en[key]?.message ?? "" },
    tabs: { query: async () => [{ id: 7 }] },
    storage: {
      session: {
        get: async (k: string) => (k in store ? { [k]: store[k] } : {}),
        set: async (items: Record<string, unknown>) => {
          Object.assign(store, items);
        },
        remove: async (k: string) => {
          delete store[k];
        },
      },
    },
  };
  return { api, sent, store };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const text = () => document.body.textContent ?? "";
const button = (name: string) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent === name) as
    | HTMLButtonElement
    | undefined;

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the popup", () => {
  it("signed out shows Sign in with Kakao and the Kakao part still shows the place", async () => {
    const { api } = stub({
      "popup.state": placeState({ signedIn: false }),
      "popup.magomap": { ok: false, error: "signed_out" },
    });
    await startPopup(document, api);
    await flush();
    expect(button(en.signIn.message)).toBeTruthy();
    expect(text()).toContain("제주");
    expect(text()).toContain("창가 자리");
  });

  it("no place selected shows the no-place message only", async () => {
    const { api } = stub({
      "popup.state": { signedIn: true, place: null, kakao: null, pending: false },
    });
    await startPopup(document, api);
    await flush();
    expect(text()).toContain(en.noPlace.message);
    expect(document.querySelectorAll("li").length).toBe(0);
  });

  it("shows each list with colour, name and note; followed lists have no edit controls", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: `p_kakao_${K}`, links: [], visitNotes: [] },
    });
    await startPopup(document, api);
    await flush();
    const items = [...document.querySelectorAll<HTMLLIElement>("li[data-folder]")];
    expect(items.map((li) => li.dataset.folder)).toEqual(["11", "12"]);
    const dot = items[0]?.querySelector<HTMLElement>(".dot");
    expect(dot?.style.backgroundColor).toBe("rgb(249, 96, 97)");
    expect(items[0]?.querySelectorAll("button").length).toBeGreaterThan(0);
    expect(items[1]?.querySelectorAll("button").length).toBe(0);
    expect(items[1]?.textContent).toContain(en.followed.message);
  });

  it("the magomap part shows links and notes when they arrive, and a loading line before", async () => {
    let release: (v: unknown) => void = () => {};
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": () => new Promise((r) => (release = r)),
    });
    await startPopup(document, api);
    await flush();
    expect(text()).toContain(en.loading.message);
    release({
      ok: true,
      placeId: `p_kakao_${K}`,
      links: [{ id: "l1", url: "https://blog.example/a", title: "후기", createdAt: 1 }],
      visitNotes: [{ id: "n1", body: "맛있었어요", visitedOn: "2026-11-20", createdAt: 1 }],
    });
    await flush();
    expect(
      document.querySelector<HTMLAnchorElement>("a[href='https://blog.example/a']")?.textContent,
    ).toBe("후기");
    expect(text()).toContain("맛있었어요");
  });

  it("magomap unavailable keeps the Kakao part and says magomap can't be reached", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: false, error: "unavailable" },
    });
    await startPopup(document, api);
    await flush();
    expect(text()).toContain("제주");
    expect(text()).toContain(en.magomapUnavailable.message);
  });

  it("a note edit sends popup.edit with the expected note and shows the warning with Sync this place when synced is false", async () => {
    const { api, sent } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.edit": { ok: true, synced: false },
    });
    await startPopup(document, api);
    await flush();
    button(en.editNote.message)?.click();
    const area = document.querySelector<HTMLTextAreaElement>("li[data-folder='11'] textarea");
    expect(area?.value).toBe("창가 자리");
    if (area) area.value = "바다 보이는 자리";
    button(en.save.message)?.click();
    await flush();
    await flush();
    expect(sent.find((m) => m.type === "popup.edit")).toEqual({
      type: "popup.edit",
      tabId: 7,
      key: K,
      edit: { op: "note", folderId: 11, seq: 1, note: "바다 보이는 자리", expected: "창가 자리" },
    });
    expect(text()).toContain(en.syncWarning.message);
    expect(button(en.syncPlace.message)).toBeTruthy();
  });

  it("a typed note survives closing: the draft is stored and restored for the same place", async () => {
    const first = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, first.api);
    await flush();
    const area = document.querySelector<HTMLTextAreaElement>("#diary-body");
    if (area) {
      area.value = "다음엔 저녁에";
      area.dispatchEvent(new Event("input"));
    }
    await flush();
    document.body.innerHTML = "";
    const second = stub(
      {
        "popup.state": placeState(),
        "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      },
      first.store,
    );
    await startPopup(document, second.api);
    await flush();
    expect(document.querySelector<HTMLTextAreaElement>("#diary-body")?.value).toBe("다음엔 저녁에");
  });

  it("link and note text render as text", async () => {
    const { api } = stub({
      "popup.state": placeState({
        kakao: {
          readAt: 1,
          lists: [
            {
              folderId: 11,
              name: "<b>x</b>",
              color: "01",
              own: true,
              seq: 1,
              memo: "<img src=x onerror=alert(1)>",
            },
          ],
          candidates: [],
        },
      }),
      "popup.magomap": {
        ok: true,
        placeId: `p_kakao_${K}`,
        links: [{ id: "l1", url: "javascript:alert(1)", title: "<i>t</i>", createdAt: 1 }],
        visitNotes: [{ id: "n1", body: "<script>x</script>", visitedOn: null, createdAt: 1 }],
      },
    });
    await startPopup(document, api);
    await flush();
    expect(document.querySelector("img, b, i, script")).toBeNull();
    expect(text()).toContain("<img src=x onerror=alert(1)>");
    expect(document.querySelector("a[href^='javascript']")).toBeNull();
  });

  it("every message key used exists in both ko and en", () => {
    expect(Object.keys(ko).sort()).toEqual(Object.keys(en).sort());
    const used = [...source.matchAll(/\bt\("(\w+)"\)/g)].map((m) => m[1] as string);
    expect(used.length).toBeGreaterThan(10);
    for (const key of used) {
      expect(en[key]?.message, key).toBeTruthy();
      expect(ko[key]?.message, key).toBeTruthy();
    }
  });

  it("buttons have accessible names and the status line is aria-live=polite", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, api);
    await flush();
    for (const b of document.querySelectorAll("button")) {
      expect((b.textContent ?? b.getAttribute("aria-label") ?? "").trim()).not.toBe("");
    }
    expect(document.querySelector("[aria-live='polite']")).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
  });

  it("Kakao's favourite colours match the domain's", () => {
    expect(COLORS).toEqual(
      Object.fromEntries(Object.entries(KAKAO_PLACE_COLORS).map(([k, v]) => [k, v.value])),
    );
  });
});
