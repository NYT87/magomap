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

const noteInput = () => document.querySelector<HTMLInputElement>("li[data-folder='11'] input");
const saveButton = () =>
  document.querySelector<HTMLButtonElement>(
    `li[data-folder='11'] button[aria-label='${en.save.message}']`,
  );
const typeNote = async (value: string) => {
  const input = noteInput();
  if (input) {
    input.value = value;
    input.dispatchEvent(new Event("input"));
  }
  await flush();
};

const accountButton = () =>
  document.querySelector<HTMLButtonElement>(`header button[aria-label='${en.account.message}']`);
const plusButton = (label: string) =>
  document.querySelector<HTMLButtonElement>(`.section-head button[aria-label='${label}']`);

afterEach(() => {
  document.body.innerHTML = "";
});

describe("the popup", () => {
  it("signed out shows only the sign-in screen", async () => {
    const { api, sent } = stub({
      "popup.state": { signedIn: false, place: null, kakao: null, pending: false },
      "popup.signIn": { ok: true },
    });
    await startPopup(document, api);
    await flush();
    expect(button(en.signIn.message)).toBeTruthy();
    expect(text()).toContain(en.signInFirst.message);
    expect(document.querySelectorAll("li[data-folder]").length).toBe(0);
    expect(accountButton()?.hidden).toBe(true);
    button(en.signIn.message)?.click();
    await flush();
    expect(sent.some((m) => m.type === "popup.signIn")).toBe(true);
  });

  it("a Kakao Map not linked to the extension's account shows both, and a way to use another account", async () => {
    const { api, sent } = stub({
      "popup.state": placeState({
        accountIssue: {
          error: "kakao_account_mismatch",
          account: { nickname: "지은", idTail: "ab12" },
          bound: { nickname: "수지", idTail: "cd34" },
        },
      }),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.signIn": { ok: true },
    });
    await startPopup(document, api);
    await flush();
    const warning = document.querySelector(".account-issue")?.textContent ?? "";
    expect(warning).toContain("지은 (…ab12)");
    expect(warning).toContain("수지 (…cd34)");
    button(en.useOtherAccount.message)?.click();
    await flush();
    expect(sent.find((m) => m.type === "popup.signIn")).toEqual({
      type: "popup.signIn",
      otherAccount: true,
    });
  });

  it("a magomap account with no Kakao Map linked yet says to sync once", async () => {
    const { api } = stub({
      "popup.state": placeState({
        accountIssue: { error: "kakao_account_unconfirmed", account: { idTail: "ab12" } },
      }),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, api);
    await flush();
    expect(document.querySelector(".account-issue")?.textContent).toContain(
      en.accountNotLinked.message,
    );
  });

  it("the header has the status on the left and an account button on the right", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, api);
    await flush();
    const header = document.querySelector("header");
    expect(header?.querySelector("[aria-live='polite']")).toBeTruthy();
    expect(accountButton()?.closest("header")).toBe(header);
    expect(accountButton()?.hidden).toBe(false);
  });

  it("the header says when it is reading Kakao Map, and clears once done", async () => {
    let release: (v: unknown) => void = () => {};
    const { api } = stub({
      "popup.state": () => new Promise((r) => (release = r)),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    void startPopup(document, api);
    await flush();
    const status = () => document.querySelector("header [role='status']")?.textContent;
    expect(status()).toBe(en.reading.message);
    release(placeState());
    await flush();
    await flush();
    expect(status()).toBe("");
  });

  it("the account button opens the account page: her name, Kakao account, version, sign out, and back", async () => {
    const { api, sent } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.account": { ok: true, name: "수지", kakaoTail: "3509", version: "0.1.9" },
      "popup.signOut": { ok: true },
    });
    await startPopup(document, api);
    await flush();
    accountButton()?.click();
    await flush();
    expect(document.querySelector("h1")?.textContent).toBe(en.account.message);
    expect(text()).toContain("수지");
    expect(text()).toContain("3509");
    expect(text()).toContain("0.1.9");
    button(en.back.message)?.click();
    await flush();
    expect(document.querySelector("h1")?.textContent).toBe("협재 카페");
    accountButton()?.click();
    await flush();
    button(en.signOut.message)?.click();
    await flush();
    expect(sent.some((m) => m.type === "popup.signOut")).toBe(true);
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

  it("an address in none of her lists shows its name and says so", async () => {
    const { api } = stub({
      "popup.state": {
        signedIn: true,
        place: null,
        unsaved: "인천 남동구 구월동 1285",
        kakao: null,
        pending: false,
      },
    });
    await startPopup(document, api);
    await flush();
    expect(document.querySelector("h1")?.textContent).toBe("인천 남동구 구월동 1285");
    expect(text()).toContain(en.notInLists.message);
    expect(text()).not.toContain(en.noPlace.message);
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
    // Her own list: the note in a field, no separate edit or remove buttons.
    expect(noteInput()?.value).toBe("창가 자리");
    expect(items[0]?.querySelectorAll("button").length).toBe(1);
    expect(items[1]?.querySelectorAll("button, input").length).toBe(0);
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
    await typeNote("바다 보이는 자리");
    saveButton()?.click();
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

  it("the save button is enabled only once the note changes", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, api);
    await flush();
    expect(saveButton()?.disabled).toBe(true);
    await typeNote("창가 자리!");
    expect(saveButton()?.disabled).toBe(false);
    await typeNote("창가 자리");
    expect(saveButton()?.disabled).toBe(true);
  });

  it("the note is at most 50 characters", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, api);
    await flush();
    expect(noteInput()?.maxLength).toBe(50);
  });

  it("clearing the note and saving removes it", async () => {
    const { api, sent } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.edit": { ok: true, synced: true },
    });
    await startPopup(document, api);
    await flush();
    await typeNote("");
    saveButton()?.click();
    await flush();
    expect((sent.find((m) => m.type === "popup.edit")?.edit as { note?: string })?.note).toBe("");
  });

  it("Add to list shows her lists only once clicked, and adds to the one she picks", async () => {
    const { api, sent } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.edit": { ok: true, synced: true },
    });
    await startPopup(document, api);
    await flush();
    expect(text()).not.toContain("빈 리스트");
    button(en.addToList.message)?.click();
    button("빈 리스트")?.click();
    await flush();
    expect(sent.find((m) => m.type === "popup.edit")?.edit).toEqual({ op: "add", folderId: 14 });
  });

  it("saved in Kakao Map but this Kakao account isn't linked: says so, with no retry button", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.edit": { ok: true, synced: false, why: "kakao_account_mismatch" },
    });
    await startPopup(document, api);
    await flush();
    await typeNote("바다");
    saveButton()?.click();
    await flush();
    await flush();
    expect(text()).toContain(en.savedNotLinked.message);
    expect(button(en.syncPlace.message)).toBeUndefined();
  });

  it("a typed note survives closing: the draft is stored and restored for the same place", async () => {
    const first = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, first.api);
    await flush();
    plusButton(en.addNote.message)?.click();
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

  it("the link and note forms show only once their + buttons are clicked", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    });
    await startPopup(document, api);
    await flush();
    expect(document.querySelector("#link-url")).toBeNull();
    expect(document.querySelector("#diary-body")).toBeNull();
    const addLink = plusButton(en.addLink.message);
    expect(addLink?.getAttribute("aria-expanded")).toBe("false");
    addLink?.click();
    expect(document.querySelector("#link-url")).toBeTruthy();
    expect(addLink?.getAttribute("aria-expanded")).toBe("true");
    expect(document.querySelector("#diary-body")).toBeNull();
    // Each section: its title on the left, its + on the right.
    const head = addLink?.closest(".section-head");
    expect(head?.querySelector("h3")?.textContent).toBe(en.links.message);
    plusButton(en.addNote.message)?.click();
    expect(document.querySelector("#diary-body")).toBeTruthy();
    // Clicking + again hides the form.
    addLink?.click();
    expect(document.querySelector("#link-url")).toBeNull();
  });

  it("a form with a kept draft opens by itself", async () => {
    const { api } = stub(
      {
        "popup.state": placeState(),
        "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      },
      { [`draft:${K}:linkUrl`]: "https://blog.example/half" },
    );
    await startPopup(document, api);
    await flush();
    expect(document.querySelector<HTMLInputElement>("#link-url")?.value).toBe(
      "https://blog.example/half",
    );
    expect(document.querySelector("#diary-body")).toBeNull();
  });

  it("a typed list note survives closing", async () => {
    const answers = {
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
    };
    const first = stub(answers);
    await startPopup(document, first.api);
    await flush();
    await typeNote("바다 보이는 자리");
    document.body.innerHTML = "";
    await startPopup(document, stub(answers, first.store).api);
    await flush();
    expect(noteInput()?.value).toBe("바다 보이는 자리");
  });

  it("a failed note save keeps her text", async () => {
    const { api } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.edit": { ok: false, error: "kakao_unavailable" },
    });
    await startPopup(document, api);
    await flush();
    await typeNote("바다 보이는 자리");
    saveButton()?.click();
    await flush();
    await flush();
    expect(noteInput()?.value).toBe("바다 보이는 자리");
    expect(text()).toContain(en.editFailed.message);
  });

  it("a note changed in Kakao Map keeps her text and shows the newer note beside it", async () => {
    let states = 0;
    const newer = placeState();
    if (newer.kakao && "lists" in newer.kakao && newer.kakao.lists[0]) {
      newer.kakao.lists[0].memo = "남편이 바꾼 메모";
    }
    const { api, sent } = stub({
      "popup.state": () => (states++ === 0 ? placeState() : newer),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.edit": { ok: false, error: "note_changed", current: "남편이 바꾼 메모" },
    });
    await startPopup(document, api);
    await flush();
    await typeNote("바다 보이는 자리");
    saveButton()?.click();
    await flush();
    await flush();
    expect(noteInput()?.value).toBe("바다 보이는 자리");
    expect(document.querySelector("li[data-folder='11']")?.textContent).toContain(
      "남편이 바꾼 메모",
    );
    saveButton()?.click();
    await flush();
    const edits = sent.filter((m) => m.type === "popup.edit");
    expect((edits[1]?.edit as { expected?: string } | undefined)?.expected).toBe(
      "남편이 바꾼 메모",
    );
  });

  it("a saved note's draft is cleared", async () => {
    const { api, store } = stub({
      "popup.state": placeState(),
      "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      "popup.edit": { ok: true, synced: true },
    });
    await startPopup(document, api);
    await flush();
    await typeNote("바다 보이는 자리");
    saveButton()?.click();
    await flush();
    await flush();
    expect(Object.keys(store).filter((k) => k.includes(":note:"))).toEqual([]);
  });

  it("the visit date defaults to today where she is, not in UTC", async () => {
    const tz = process.env.TZ;
    process.env.TZ = "Asia/Seoul";
    vi.useFakeTimers({ toFake: ["Date"] });
    // 08:30 in Seoul on the 29th is still the 28th in UTC.
    vi.setSystemTime(new Date("2026-11-28T23:30:00Z"));
    try {
      const { api } = stub({
        "popup.state": placeState(),
        "popup.magomap": { ok: true, placeId: null, links: [], visitNotes: [] },
      });
      await startPopup(document, api);
      await flush();
      plusButton(en.addNote.message)?.click();
      expect(document.querySelector<HTMLInputElement>("#visited-on")?.value).toBe("2026-11-29");
    } finally {
      vi.useRealTimers();
      process.env.TZ = tz;
    }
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
    expect(noteInput()?.value).toBe("<img src=x onerror=alert(1)>");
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
      // Text, or for the icon button its aria-label.
      expect((b.textContent || b.getAttribute("aria-label") || "").trim()).not.toBe("");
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
