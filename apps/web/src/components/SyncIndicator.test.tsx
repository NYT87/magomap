import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeUserDb, openUserDb } from "../data/db";
import type { SyncStatus } from "../data/useSyncStatus";
import i18n from "../i18n";
import { SyncIndicator } from "./SyncIndicator";

const status = vi.hoisted(() => ({
  current: { state: "idle", unsynced: 0, rejected: 0 } as SyncStatus,
}));
vi.mock("../data/useSyncStatus", () => ({ useSyncStatus: () => status.current }));
vi.mock("../data/queries", () => ({ useRejected: () => [], dismissRejected: vi.fn() }));
vi.mock("../import/useOnline", () => ({ useOnline: () => true }));

beforeEach(async () => {
  await i18n.changeLanguage("en");
  status.current = { state: "idle", unsynced: 0, rejected: 0 } as SyncStatus;
});

describe("SyncIndicator, compact", () => {
  it("shows only an icon on phones, named by its status, leading to the Sync page", () => {
    const { container } = render(<SyncIndicator compact />);
    const icon = screen.getByRole("link", { name: "Synced" });
    expect(icon).toHaveClass("mm-sync__icon");
    expect(icon).toHaveAttribute("href", "/sync");
    expect(container.querySelector(".mm-sync__pill")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("marks refused changes on the icon", async () => {
    status.current = { state: "idle", unsynced: 0, rejected: 2 };
    const { container } = render(<SyncIndicator compact />);
    expect(container.querySelector(".mm-sync__icon .mm-sync__dot")).not.toBeNull();
    const icon = screen.getByRole("link", { name: "Synced. 2 changes couldn't be saved" });
    expect(icon).toHaveAttribute("href", "/sync");
    expect(screen.getByRole("status")).toHaveTextContent("Synced. 2 changes couldn't be saved");
  });

  it.each([
    ["needs_signin", true],
    ["error", true],
    ["clock_ahead", true],
    ["offline", false],
    ["idle", false],
    ["syncing", false],
  ] as const)("%s: the icon is %s when it needs her", (state, attention) => {
    status.current = { state, unsynced: 0, rejected: 0 } as SyncStatus;
    render(<SyncIndicator compact />);
    const icon = screen.getByRole("link");
    expect(icon.hasAttribute("data-attention")).toBe(attention);
    if (state === "offline") expect(icon).toHaveAttribute("data-tone", "warn");
  });

  it("shows how many changes are not saved yet, capped at 9+", () => {
    status.current = { state: "offline", unsynced: 3, rejected: 0 };
    const view = render(<SyncIndicator compact />);
    const badge = view.container.querySelector(".mm-sync__count");
    expect(badge).toHaveTextContent("3");
    expect(badge).toHaveAttribute("aria-hidden", "true");
    expect(screen.getByRole("link")).toHaveAccessibleName(
      "Offline — 3 changes saved on this phone",
    );
    status.current = { state: "offline", unsynced: 25, rejected: 0 };
    view.rerender(<SyncIndicator compact />);
    expect(view.container.querySelector(".mm-sync__count")).toHaveTextContent("9+");
    status.current = { state: "idle", unsynced: 0, rejected: 0 };
    view.rerender(<SyncIndicator compact />);
    expect(view.container.querySelector(".mm-sync__count")).toBeNull();
  });

  it("names the waiting count where the sentence has none", () => {
    status.current = { state: "syncing", unsynced: 2, rejected: 0 };
    render(<SyncIndicator compact />);
    const name = screen.getByRole("link").getAttribute("aria-label") ?? "";
    expect(name).toBe("Syncing… 2 changes waiting to sync");
    expect(name).not.toContain("….");
  });

  it("keeps the waiting count out of the live region", () => {
    status.current = { state: "syncing", unsynced: 2, rejected: 0 };
    const view = render(<SyncIndicator compact />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Syncing…$/);
    status.current = { state: "syncing", unsynced: 3, rejected: 0 };
    view.rerender(<SyncIndicator compact />);
    expect(screen.getByRole("status")).toHaveTextContent(/^Syncing…$/);
    status.current = { state: "syncing", unsynced: 3, rejected: 1 };
    view.rerender(<SyncIndicator compact />);
    expect(screen.getByRole("status")).toHaveTextContent("Syncing… 1 change couldn't be saved");
  });

  it("keeps announcing changes", () => {
    const view = render(<SyncIndicator compact />);
    expect(screen.getByRole("status")).toHaveTextContent("Synced");
    status.current = { state: "offline", unsynced: 0, rejected: 0 };
    view.rerender(<SyncIndicator compact />);
    expect(screen.getByRole("status")).toHaveTextContent("Offline");
  });
});

describe("SyncIndicator", () => {
  it("desktop keeps the pills, and the status leads to the Sync page", () => {
    const { container } = render(<SyncIndicator />);
    expect(container.querySelector(".mm-sync__pill")).toHaveTextContent("Synced");
    expect(screen.getByRole("link", { name: "Synced" })).toHaveAttribute("href", "/sync");
    expect(container.querySelector(".mm-sync__icon")).toBeNull();
  });
});

describe("SyncIndicator, signing in again", () => {
  beforeEach(() => {
    status.current = { state: "needs_signin", unsynced: 0, rejected: 0 };
  });
  afterEach(() => closeUserDb());

  it("names the account when signing in again", () => {
    openUserDb("si-named");
    localStorage.setItem("mm.name.si-named", "지은");
    render(<SyncIndicator />);
    expect(screen.getAllByText("Sign in again as 지은 to keep syncing").length).toBeGreaterThan(0);
  });

  it("says plainly to sign in again when the account has no name", () => {
    openUserDb("si-plain");
    render(<SyncIndicator />);
    expect(screen.getAllByText("Sign in again to keep syncing").length).toBeGreaterThan(0);
  });
});
