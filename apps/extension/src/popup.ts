/**
 * The toolbar popup (issue #98): the place open on Kakao Map, its Kakao lists and notes first,
 * then its magomap links and diary notes. It only shows and asks; the background worker does
 * the work (popupJobs.ts), so an edit finishes even after the popup closes. Everything read is
 * set as text, never as HTML. Typed text is kept as a draft per place until it's saved.
 */
import "./popup.css";
import type { AccountAnswer, AccountIssue, EditAnswer, MagomapPart, PopupState } from "./popupJobs";

/** magomap's origin for this build (vite.config.ts `define`, from origins.ts's apiOrigin). */
declare const __MAGOMAP_ORIGIN__: string;

/** Kakao Map's favourite colours by code (the domain's KAKAO_PLACE_COLORS; a test keeps them equal). */
export const COLORS: Record<string, string> = {
  "01": "#f96061",
  "02": "#ffc43b",
  "03": "#ff9340",
  "04": "#96d147",
  "05": "#56c07c",
  "06": "#a088ff",
  "07": "#e879c5",
};

interface KeyValue {
  get: (key: string) => Promise<Record<string, unknown>>;
  set: (items: Record<string, unknown>) => Promise<void>;
  remove: (key: string) => Promise<void>;
}

export interface PopupChrome {
  runtime: { sendMessage: (message: Record<string, unknown>) => Promise<unknown> };
  i18n: { getMessage: (key: string) => string };
  tabs: { query: (q: { active: true; currentWindow: true }) => Promise<{ id?: number }[]> };
  storage: { session: KeyValue };
}

const MAGOMAP = __MAGOMAP_ORIGIN__;
/** A Kakao list note, at most this long in the popup. */
const MAX_NOTE = 50;

/** A small stroked icon, drawn as SVG so it follows the button's text colour. */
function strokeIcon(d: string): SVGSVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "18");
  svg.setAttribute("height", "18");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS(ns, "path");
  path.setAttribute("d", d);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2.5");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.append(path);
  return svg;
}

/** The account icon: a person. */
function accountIcon(): SVGSVGElement {
  return strokeIcon("M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20a7.5 7.5 0 0 1 15 0");
}

/** The + that opens an add form. */
function plusIcon(): SVGSVGElement {
  return strokeIcon("M12 5v14M5 12h14");
}

/** The save icon (a check). */
function saveIcon(): SVGSVGElement {
  return strokeIcon("M5 12.5l4.5 4.5L19 7.5");
}

export async function startPopup(doc: Document, api: PopupChrome): Promise<void> {
  const t = (key: string) => api.i18n.getMessage(key) || key;
  const send = <T>(message: Record<string, unknown>) =>
    api.runtime.sendMessage(message) as Promise<T>;
  // The page's language follows the strings Chrome picked, for screen readers.
  doc.documentElement.lang = t("lang");
  const [tab] = await api.tabs.query({ active: true, currentWindow: true });
  const tabId = tab?.id;

  const el = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Partial<Record<"className" | "id" | "textContent" | "type", string>> = {},
    ...children: (Node | null)[]
  ): HTMLElementTagNameMap[K] => {
    const node = doc.createElement(tag);
    Object.assign(node, props);
    for (const child of children) if (child) node.append(child);
    return node;
  };
  const button = (label: string, onClick: () => void, className = "") => {
    const b = el("button", { type: "button", textContent: label, className });
    b.addEventListener("click", onClick);
    return b;
  };
  const field = (
    label: string,
    input: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  ) => {
    const wrap = el("label", { className: "field" }, el("span", { textContent: label }), input);
    return wrap;
  };

  // The header: what's happening on the left, her account on the right.
  const status = el("p", { className: "status", id: "status" });
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const accountButton = el("button", { type: "button", className: "icon" });
  accountButton.setAttribute("aria-label", t("account"));
  accountButton.title = t("account");
  accountButton.append(accountIcon());
  accountButton.hidden = true;
  accountButton.addEventListener("click", () => void showAccount());
  const main = el("main");
  doc.body.replaceChildren(el("header", { className: "top" }, status, accountButton), main);
  const say = (message: string) => {
    status.textContent = message;
  };

  /** A field whose text is kept per place until it's saved. */
  async function drafted<T extends HTMLInputElement | HTMLTextAreaElement>(
    input: T,
    key: string,
    name: string,
  ): Promise<T> {
    const draftKey = `draft:${key}:${name}`;
    const stored = (await api.storage.session.get(draftKey))[draftKey];
    if (typeof stored === "string") input.value = stored;
    input.addEventListener("input", () => {
      void api.storage.session.set({ [draftKey]: input.value });
    });
    return input;
  }
  const clearDraft = (key: string, name: string) =>
    api.storage.session.remove(`draft:${key}:${name}`);

  function editError(answer: Extract<EditAnswer, { ok: false }>): string {
    switch (answer.error) {
      case "signed_out":
        return t("signInHint");
      case "kakao_account_mismatch":
      case "kakao_account_unconfirmed":
      case "kakao_account_taken":
        return t("accountMismatch");
      case "kakao_signed_out":
        return t("kakaoSignedOut");
      case "note_changed":
        return t("noteChanged");
      case "busy":
        return t("busy");
      default:
        return t("editFailed");
    }
  }

  async function afterEdit(key: string, answer: EditAnswer) {
    if (!answer.ok) {
      // Redrawn first: drawing clears the header's status.
      await render({ refresh: answer.error === "note_changed" });
      say(editError(answer));
      return;
    }
    await render();
    if (answer.synced) {
      say(t("saved"));
    } else if (answer.why === "kakao_account_mismatch") {
      // Saved in Kakao Map; magomap belongs to another Kakao account, so no retry is offered.
      say(t("savedNotLinked"));
    } else {
      say(answer.why === "signed_out" ? t("signInHint") : "");
      showWarning(key);
    }
  }

  function showWarning(key: string) {
    const warning = el(
      "div",
      { className: "warning" },
      el("p", { textContent: t("syncWarning") }),
      button(t("syncPlace"), async () => {
        say(t("saving"));
        const answer = await send<{ ok: boolean; synced: boolean }>({
          type: "popup.syncPlace",
          tabId,
          key,
        });
        if (answer?.synced) {
          warning.remove();
          say(t("synced"));
        } else say(t("syncWarning"));
      }),
    );
    main.prepend(warning);
  }

  async function kakaoSection(state: PopupState, key: string): Promise<HTMLElement> {
    const section = el(
      "section",
      { className: "kakao" },
      el("h2", { textContent: t("yourLists") }),
    );
    const kakao = state.kakao;
    if (!kakao) return section;
    if ("error" in kakao) {
      const message =
        kakao.error === "kakao_signed_out"
          ? t("kakaoSignedOut")
          : kakao.error === "kakao_account_unclear"
            ? t("accountUnclear")
            : t("kakaoUnavailable");
      section.append(
        el("p", { textContent: message }),
        button(t("retry"), () => void render({ refresh: true })),
      );
      return section;
    }
    if (kakao.lists.length === 0)
      section.append(el("p", { className: "muted", textContent: t("notInLists") }));
    const list = el("ul", { className: "lists" });
    for (const item of kakao.lists) {
      const li = el("li");
      li.dataset.folder = String(item.folderId);
      const dot = el("span", { className: "dot" });
      dot.setAttribute("aria-hidden", "true");
      dot.style.backgroundColor = COLORS[item.color] ?? "var(--border)";
      li.append(el("div", { className: "row" }, dot, el("strong", { textContent: item.name })));
      if (!item.own) li.append(el("span", { className: "muted tag", textContent: t("followed") }));
      if (!item.own) {
        li.append(el("p", { className: "memo", textContent: item.memo }));
      } else {
        // The note in a field, saved with the button beside it; clearing it and saving removes
        // it. Her text is kept per list item until saved: the popup closes when she clicks the
        // map, and a failed save (or a note changed in Kakao Map) re-renders the list.
        const draftName = `note:${item.folderId}:${item.seq}`;
        const draftKey = `draft:${key}:${draftName}`;
        const draft = (await api.storage.session.get(draftKey))[draftKey];
        const input = el("input", { type: "text", className: "note" });
        input.maxLength = MAX_NOTE;
        input.value = typeof draft === "string" ? draft : item.memo;
        input.placeholder = t("noteLabel");
        input.setAttribute("aria-label", `${t("noteLabel")}: ${item.name}`);
        const save = el("button", { type: "button", className: "icon primary" });
        save.setAttribute("aria-label", t("save"));
        save.title = t("save");
        save.append(saveIcon());
        const changed = () => {
          save.disabled = input.value === item.memo;
        };
        changed();
        input.addEventListener("input", () => {
          changed();
          void api.storage.session.set({ [draftKey]: input.value });
        });
        save.addEventListener("click", async () => {
          say(t("saving"));
          save.disabled = true;
          const edit = {
            op: "note",
            folderId: item.folderId,
            seq: item.seq,
            note: input.value,
            // The note as Kakao has it now: a newer one there stops the save.
            expected: item.memo,
          };
          const answer = await send<EditAnswer>({ type: "popup.edit", tabId, key, edit });
          if (answer?.ok) await clearDraft(key, draftName);
          await afterEdit(key, answer);
        });
        li.append(el("div", { className: "note-row" }, input, save));
        // Her unsaved text differs from Kakao's note: show what Kakao has now.
        if (typeof draft === "string" && draft !== item.memo && item.memo) {
          li.append(
            el("p", { className: "muted memo", textContent: `${t("kakaoNow")} ${item.memo}` }),
          );
        }
      }
      list.append(li);
    }
    section.append(list);
    if (kakao.candidates.length > 0) {
      // One button; her lists show once she asks, and picking one adds the place to it.
      const add = el("div", { className: "add" });
      const open = button(t("addToList"), () => {
        const picker = el("ul", { className: "picker" });
        for (const c of kakao.candidates) {
          picker.append(
            el(
              "li",
              {},
              button(c.name, async () => {
                say(t("saving"));
                const edit = { op: "add", folderId: c.folderId };
                await afterEdit(
                  key,
                  await send<EditAnswer>({ type: "popup.edit", tabId, key, edit }),
                );
              }),
            ),
          );
        }
        add.replaceChildren(
          picker,
          button(t("cancel"), () => add.replaceChildren(open)),
        );
        picker.querySelector("button")?.focus();
      });
      add.append(open);
      section.append(add);
    }
    return section;
  }

  async function magomapSection(state: PopupState, key: string): Promise<HTMLElement> {
    const section = el(
      "section",
      { className: "magomap" },
      el("h2", { textContent: t("magomapPart") }),
    );
    const loading = () => el("p", { className: "muted", textContent: t("loading") });
    const linksList = el("div", {}, loading());
    const notesList = el("div", {}, loading());

    const url = await drafted(el("input", { type: "url", id: "link-url" }), key, "linkUrl");
    const title = await drafted(el("input", { type: "text", id: "link-title" }), key, "linkTitle");
    const diary = await drafted(el("textarea", { id: "diary-body" }), key, "diary");
    const visited = el("input", { type: "date", id: "visited-on" });
    // Today where she is (toISOString would give the UTC date: yesterday before 09:00 in Korea).
    const today = new Date();
    visited.value = [
      today.getFullYear(),
      String(today.getMonth() + 1).padStart(2, "0"),
      String(today.getDate()).padStart(2, "0"),
    ].join("-");
    const added = async (answer: { ok: boolean; error?: string }, names: string[]) => {
      if (answer?.ok) {
        for (const name of names) await clearDraft(key, name);
        await render();
        say(t("saved"));
      } else {
        say(
          answer?.error === "not_in_magomap"
            ? t("notInList")
            : answer?.error === "invalid"
              ? t("invalid")
              : answer?.error === "signed_out"
                ? t("signInHint")
                : t("magomapUnavailable"),
        );
      }
    };
    const linkForm = el(
      "div",
      { className: "add" },
      field(t("linkUrl"), url),
      field(t("linkTitle"), title),
      button(t("addLink"), async () => {
        say(t("saving"));
        const message = {
          type: "popup.addLink",
          tabId,
          key,
          url: url.value.trim(),
          ...(title.value.trim() ? { title: title.value.trim() } : {}),
        };
        await added(await send(message), ["linkUrl", "linkTitle"]);
      }),
    );
    const noteForm = el(
      "div",
      { className: "add" },
      field(t("diaryBody"), diary),
      field(t("visitedOn"), visited),
      button(t("addNote"), async () => {
        say(t("saving"));
        const message = {
          type: "popup.addNote",
          tabId,
          key,
          body: diary.value,
          ...(visited.value ? { visitedOn: visited.value } : {}),
        };
        await added(await send(message), ["diary"]);
      }),
    );
    /** A part with its title on the left and a + on the right that shows or hides its form. */
    const part = (
      titleKey: string,
      addKey: string,
      list: HTMLElement,
      form: HTMLElement,
      open: boolean,
    ) => {
      const slot = el("div");
      const plus = el("button", { type: "button", className: "icon" });
      plus.setAttribute("aria-label", t(addKey));
      plus.title = t(addKey);
      plus.append(plusIcon());
      const show = (on: boolean, focus: boolean) => {
        plus.setAttribute("aria-expanded", String(on));
        slot.replaceChildren(...(on ? [form] : []));
        if (on && focus) form.querySelector<HTMLElement>("input, textarea")?.focus();
      };
      plus.addEventListener("click", () =>
        show(plus.getAttribute("aria-expanded") !== "true", true),
      );
      // A form she had started typing in opens by itself, so her text is in sight.
      show(open, false);
      return el(
        "div",
        { className: "part" },
        el("div", { className: "section-head" }, el("h3", { textContent: t(titleKey) }), plus),
        list,
        slot,
      );
    };
    section.append(
      part("links", "addLink", linksList, linkForm, Boolean(url.value || title.value)),
      part("diary", "addNote", notesList, noteForm, Boolean(diary.value)),
    );

    void send<MagomapPart>({ type: "popup.magomap", key }).then((part) => {
      if (!part?.ok) {
        linksList.replaceChildren(
          el("p", {
            textContent: part?.error === "signed_out" ? t("signInHint") : t("magomapUnavailable"),
          }),
        );
        notesList.replaceChildren();
        return;
      }
      const links = el("ul", { className: "links" });
      for (const link of part.links) {
        let safe = false;
        try {
          safe = ["http:", "https:"].includes(new URL(link.url).protocol);
        } catch {
          safe = false;
        }
        const label = link.title || link.url;
        if (safe) {
          const a = el("a", { textContent: label });
          a.href = link.url;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          links.append(el("li", {}, a));
        } else links.append(el("li", { textContent: label }));
      }
      const notes = el("ul", { className: "notes" });
      for (const note of part.visitNotes) {
        notes.append(
          el(
            "li",
            {},
            note.visitedOn ? el("span", { className: "muted", textContent: note.visitedOn }) : null,
            el("p", { textContent: note.body }),
          ),
        );
      }
      linksList.replaceChildren(
        part.links.length ? links : el("p", { className: "muted", textContent: t("noLinks") }),
      );
      notesList.replaceChildren(
        part.visitNotes.length ? notes : el("p", { className: "muted", textContent: t("noDiary") }),
      );
    });
    return section;
  }

  async function render(o: { refresh?: boolean } = {}): Promise<void> {
    if (tabId === undefined) {
      main.replaceChildren(el("h1", { textContent: t("noPlace") }));
      return;
    }
    say(t("reading"));
    const state = await send<PopupState>({
      type: "popup.state",
      tabId,
      ...(o.refresh ? { refresh: true } : {}),
    });
    say("");
    accountButton.hidden = !state?.signedIn;
    if (!state?.signedIn) {
      // Sign-in comes first: nothing else is shown until she has signed in.
      main.replaceChildren(
        el("h1", { textContent: "magomap" }),
        el("p", { className: "muted", textContent: t("signInFirst") }),
        button(
          t("signIn"),
          async () => {
            const answer = await send<{ ok: boolean; error?: string }>({ type: "popup.signIn" });
            if (answer?.ok) await render();
            else if (answer?.error === "not_invited") say(t("notInvited"));
            else if (answer?.error !== "cancelled") say(t("magomapUnavailable"));
          },
          "primary",
        ),
      );
      return;
    }
    if (!state?.place && state?.unsaved) {
      main.replaceChildren(
        el("h1", { textContent: state.unsaved }),
        el("p", { className: "muted", textContent: t("notInLists") }),
      );
      return;
    }
    if (!state?.place) {
      main.replaceChildren(
        el("h1", { textContent: t("noPlace") }),
        el("p", { className: "muted", textContent: t("noPlaceHint") }),
      );
      return;
    }
    const key = state.place.key;
    const open = el("a", { textContent: t("openInMagomap") });
    open.href = `${MAGOMAP}/places/p_kakao_${key}`;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    const footer = el(
      "footer",
      {},
      open,
      button(t("refresh"), () => void render({ refresh: true })),
    );
    main.replaceChildren(
      el("h1", { textContent: state.place.title || key }),
      await kakaoSection(state, key),
      await magomapSection(state, key),
      footer,
    );
    if (state.pending) showWarning(key);
    if (state.accountIssue) showAccountIssue(state.accountIssue);
  }

  /**
   * The tab's Kakao Map isn't the one linked to the extension's magomap account: names both,
   * and offers signing the extension in with another Kakao account (Kakao asks which).
   */
  function showAccountIssue(issue: AccountIssue) {
    const named = (a?: { nickname?: string; idTail: string }) =>
      a ? `${a.nickname ? `${a.nickname} ` : ""}(…${a.idTail})` : "";
    const message =
      issue.error === "kakao_account_mismatch"
        ? t("accountMismatchBoth")
            .replace("{map}", named(issue.account))
            .replace("{bound}", named(issue.bound))
        : issue.error === "kakao_account_unconfirmed"
          ? t("accountNotLinked")
          : t("accountTaken");
    main.prepend(
      el(
        "div",
        { className: "warning account-issue" },
        el("p", { textContent: message }),
        button(t("useOtherAccount"), async () => {
          const answer = await send<{ ok: boolean; error?: string }>({
            type: "popup.signIn",
            otherAccount: true,
          });
          if (answer?.ok) await render();
          else if (answer?.error === "not_invited") say(t("notInvited"));
          else if (answer?.error !== "cancelled") say(t("magomapUnavailable"));
        }),
      ),
    );
  }

  /** The account page: who she is, which Kakao account the extension uses, and signing out. */
  async function showAccount(): Promise<void> {
    const answer = await send<AccountAnswer>({ type: "popup.account" });
    const rows = el("dl", { className: "account" });
    const row = (label: string, value: string) =>
      rows.append(el("dt", { textContent: label }), el("dd", { textContent: value }));
    if (answer?.ok) {
      row(t("signedInAs"), answer.name ?? "—");
      if (answer.kakaoTail) row(t("kakaoAccount"), `${t("kakaoEnding")} ${answer.kakaoTail}`);
    }
    row(t("version"), answer?.version ?? "");
    const open = el("a", { textContent: t("openMagomap") });
    open.href = MAGOMAP;
    open.target = "_blank";
    open.rel = "noopener noreferrer";
    main.replaceChildren(
      el("h1", { textContent: t("account") }),
      rows,
      el(
        "footer",
        {},
        open,
        button(t("signOut"), async () => {
          await send({ type: "popup.signOut" });
          await render();
        }),
        button(t("back"), () => void render()),
      ),
    );
  }

  await render();
}

if (typeof chrome !== "undefined" && chrome.runtime?.id && typeof document !== "undefined") {
  void startPopup(document, chrome as unknown as PopupChrome);
}
