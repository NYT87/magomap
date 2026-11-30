import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SyncStatus } from "../data/useSyncStatus";
import i18n from "../i18n";
import { setViewportWidth } from "../test/setup";
import { SyncScreen } from "./SyncScreen";

const status = vi.hoisted(() => ({
  current: { state: "idle", unsynced: 0, rejected: 0 } as SyncStatus,
}));
vi.mock("../data/useSyncStatus", () => ({ useSyncStatus: () => status.current }));
vi.mock("../data/queries", () => ({ useRejected: () => [], dismissRejected: vi.fn() }));
vi.mock("../import/useOnline", () => ({ useOnline: () => true }));
// Its own tests cover it; here it only has to be on the page.
vi.mock("./KakaoMapSyncSection", () => ({
  KakaoMapSyncSection: () => <h2>Sync from Kakao Map</h2>,
}));

const me = { userId: "u1", displayName: "지은", identities: [{ provider: "kakao" as const }] };

beforeEach(async () => {
  await i18n.changeLanguage("en");
  status.current = { state: "idle", unsynced: 0, rejected: 0 } as SyncStatus;
});

describe("SyncScreen", () => {
  it("shows the sync status and syncing from Kakao Map, titled on desktop", () => {
    setViewportWidth(1440);
    render(<SyncScreen me={me} />);
    expect(screen.getByRole("heading", { level: 1, name: "Sync" })).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Synced");
    expect(screen.getByRole("heading", { level: 2, name: "Sync from Kakao Map" })).toBeVisible();
  });

  it("offers signing in again when the session ended", () => {
    status.current = { state: "needs_signin", unsynced: 0, rejected: 0 };
    render(<SyncScreen me={me} />);
    expect(screen.getByRole("status")).toHaveTextContent("Sign in again to keep syncing");
    expect(screen.getByRole("link", { name: /Sign in again/ })).toHaveAttribute(
      "href",
      "/api/auth/kakao/start",
    );
  });

  it("opens the changes that couldn't be saved, and returns focus when they close", async () => {
    status.current = { state: "idle", unsynced: 0, rejected: 2 };
    render(<SyncScreen me={me} />);
    const refused = screen.getByRole("button", { name: "2 changes couldn't be saved" });
    await userEvent.click(refused);
    expect(screen.getByRole("dialog", { name: "Changes that couldn't be saved" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(refused).toHaveFocus();
  });

  it("announces status changes", () => {
    const view = render(<SyncScreen me={me} />);
    expect(screen.getByRole("status")).toHaveTextContent("Synced");
    status.current = { state: "offline", unsynced: 0, rejected: 0 };
    view.rerender(<SyncScreen me={me} />);
    expect(screen.getByRole("status")).toHaveTextContent("Offline");
  });
});
