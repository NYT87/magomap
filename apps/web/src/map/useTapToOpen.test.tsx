import { placeRowId } from "@magomap/domain/ids";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MapAdapter } from "./MapAdapter";
import { tapRadiusM } from "./openFound";
import { useTapToOpen } from "./useTapToOpen";

const navigate = vi.fn();
vi.mock("wouter", () => ({ useLocation: () => ["/", navigate] }));
const fetchNearby = vi.fn();
vi.mock("./nearby", () => ({ fetchNearby: (...a: unknown[]) => fetchNearby(...a) }));
const placeStatesOf = vi.fn();
vi.mock("../data/placeState", () => ({ placeStatesOf: (...a: unknown[]) => placeStatesOf(...a) }));
const setPreview = vi.fn();
vi.mock("../data/placePreview", () => ({ setPreview: (...a: unknown[]) => setPreview(...a) }));

const point = { lat: 33.46, lng: 126.31 };
const row = (externalId: string) => ({ result: { provider: "kakao", externalId } }) as never;
const id = placeRowId("kakao", "1");

let tap: (p: typeof point) => void;
const adapter = {
  provider: "kakao",
  getZoom: () => 16,
  onTap: (cb: typeof tap) => {
    tap = cb;
  },
} as unknown as MapAdapter;

function Probe({ menuOpen = false }: { menuOpen?: boolean }) {
  useTapToOpen(adapter, menuOpen);
  return null;
}
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(navigator, "onLine", { value: true, configurable: true });
  fetchNearby.mockResolvedValue([row("1")]);
  placeStatesOf.mockResolvedValue(new Map([[id, { saved: false }]]));
});

describe("useTapToOpen", () => {
  it("looks up with the tap radius and previews an unsaved place", async () => {
    render(<Probe />);
    tap(point);
    await settle();
    expect(fetchNearby).toHaveBeenCalledWith(point, tapRadiusM(33.46, 16));
    expect(navigate).toHaveBeenCalledWith("/places/preview", expect.anything());
  });

  it("opens a saved place's page", async () => {
    placeStatesOf.mockResolvedValue(new Map([[id, { saved: true }]]));
    render(<Probe />);
    tap(point);
    await settle();
    expect(navigate).toHaveBeenCalledWith(`/places/${encodeURIComponent(id)}`, expect.anything());
  });

  it("does nothing without rows or when the lookup fails", async () => {
    render(<Probe />);
    fetchNearby.mockResolvedValue([]);
    tap(point);
    fetchNearby.mockRejectedValue(new Error("x"));
    tap(point);
    await settle();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("does not look up offline", async () => {
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    render(<Probe />);
    tap(point);
    await settle();
    expect(fetchNearby).not.toHaveBeenCalled();
  });

  it("drops the first answer when a second tap came after it", async () => {
    let first: (v: unknown) => void = () => {};
    fetchNearby.mockReturnValueOnce(new Promise((r) => (first = r)));
    render(<Probe />);
    tap(point);
    tap(point);
    await settle();
    first([row("1")]);
    await settle();
    expect(navigate).toHaveBeenCalledTimes(1);
  });

  it("does not navigate while the menu is open", async () => {
    render(<Probe menuOpen />);
    tap(point);
    await settle();
    expect(navigate).not.toHaveBeenCalled();
  });
});
