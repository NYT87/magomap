import "fake-indexeddb/auto";
import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach } from "vitest";

// findBy*/waitFor give up after 1 s by default. A screen's first render waits on IndexedDB
// (fake-indexeddb) and live queries, which can take longer when the gate runs on a busy machine,
// so those waits failed at random. Waiting longer costs nothing when the element appears; a
// test that expects something NOT to appear passes its own short `timeout`.
configure({ asyncUtilTimeout: 5_000 });

afterEach(() => {
  cleanup();
  localStorage.clear();
  setColorScheme("light");
});

/** jsdom's <dialog> has no showModal() or close(): opening and closing just set the open attribute. */
HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) {
  this.setAttribute("open", "");
};
HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) {
  this.removeAttribute("open");
};

/** jsdom has no matchMedia: answer width queries from a settable viewport width. */
let width = 390;
export function setViewportWidth(w: number) {
  width = w;
}

/** ... and prefers-color-scheme from a settable value, telling listeners when it changes. */
let scheme: "light" | "dark" = "light";
const schemeLists = new Set<{ mql: MediaQueryList; listener: (e: MediaQueryListEvent) => void }>();
export function setColorScheme(next: "light" | "dark") {
  if (next === scheme) return;
  scheme = next;
  for (const { mql, listener } of [...schemeLists]) {
    listener({ matches: mql.matches, media: mql.media } as MediaQueryListEvent);
  }
}

window.matchMedia = (query: string) => {
  const min = /min-width:\s*(\d+)px/.exec(query);
  const colour = /prefers-color-scheme:\s*(light|dark)/.exec(query);
  const mql = {
    get matches() {
      if (colour) return scheme === colour[1];
      return min ? width >= Number(min[1]) : false;
    },
    media: query,
    onchange: null,
    addEventListener: (type: string, listener: (e: MediaQueryListEvent) => void) => {
      if (colour && type === "change") schemeLists.add({ mql, listener });
    },
    removeEventListener: (type: string, listener: (e: MediaQueryListEvent) => void) => {
      if (!colour || type !== "change") return;
      for (const entry of schemeLists) if (entry.listener === listener) schemeLists.delete(entry);
    },
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  } as unknown as MediaQueryList;
  return mql;
};
