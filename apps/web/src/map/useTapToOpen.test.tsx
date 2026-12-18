import { placeRowId } from "@magomap/domain/ids";
import { render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPreview } from "../data/placePreview";
import type { MapAdapter } from "./MapAdapter";
import { tapRadiusM } from "./openFound";
import { TAP_MIN_ZOOM, useTapToOpen } from "./useTapToOpen";

const navigate = vi.fn();
let loc = "/";
vi.mock("wouter", () => ({ useLocation: () => [loc, navigate] }));
const fetchNearby = vi.fn();
vi.mock("./nearby", () => ({ fetchNearby: (...a: unknown[]) => fetchNearby(...a) }));
const placeStatesOf = vi.fn();
vi.mock("../data/placeState", () => ({ placeStatesOf: (...a: unknown[]) => placeStatesOf(...a) }));

const point = { lat: 33.46, lng: 126.31 };
const row = (externalId: string) =>
  ({
    result: { provider: "kakao", externalId, title: "Cafe", lat: 33.46, lng: 126.31 },
    distanceM: 5,
  }) as never;
const id = placeRowId("kakao", "1");

let tap: (p: typeof point) => void;
let zoom = 16;
const makeAdapter = () =>
  ({
    provider: "kakao",
    getZoom: () => zoom,
    onTap: (cb: typeof tap) => {
      tap = cb;
    },
  }) as unknown as MapAdapter;
const adapter = makeAdapter();

function Probe({ menuOpen = false, a = adapter }: { menuOpen?: boolean; a?: MapAdapter }) {
  useTapToOpen(a, menuOpen);
  return null;
}
const settle = () => new Promise((r) => setTimeout(r, 0));

afterEach(() => {
  vi.useRealTimers();
});

beforeEach(() => {
  vi.clearAllMocks();
  loc = "/";
  zoom = 16;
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
    expect(readPreview()).toEqual(row("1"));
  });

  it("opens a saved place's page", async () => {
    placeStatesOf.mockResolvedValue(new Map([[id, { saved: true }]]));
    render(<Probe />);
    tap(point);
    await settle();
    expect(navigate).toHaveBeenCalledWith(`/places/${encodeURIComponent(id)}`, expect.anything());
  });

  it("does nothing when there are no rows", async () => {
    fetchNearby.mockResolvedValue([]);
    render(<Probe />);
    tap(point);
    await settle();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("does nothing when the lookup fails", async () => {
    fetchNearby.mockRejectedValue(new Error("x"));
    render(<Probe />);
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

  it("drops the answer when she navigated meanwhile", async () => {
    let answer: (v: unknown) => void = () => {};
    fetchNearby.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const { rerender } = render(<Probe />);
    tap(point);
    loc = "/lists";
    rerender(<Probe />);
    answer([row("1")]);
    await settle();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("drops the answer after unmount or an adapter swap", async () => {
    let answer: (v: unknown) => void = () => {};
    fetchNearby.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const { rerender, unmount } = render(<Probe />);
    tap(point);
    rerender(<Probe a={makeAdapter()} />);
    answer([row("1")]);
    await settle();
    expect(navigate).not.toHaveBeenCalled();

    fetchNearby.mockReturnValueOnce(new Promise((r) => (answer = r)));
    tap(point);
    unmount();
    answer([row("1")]);
    await settle();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("an offline tap invalidates an earlier in-flight lookup", async () => {
    let answer: (v: unknown) => void = () => {};
    fetchNearby.mockReturnValueOnce(new Promise((r) => (answer = r)));
    render(<Probe />);
    tap(point);
    Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
    tap(point);
    answer([row("1")]);
    await settle();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("drops an answer when the menu opens mid-lookup", async () => {
    let answer: (v: unknown) => void = () => {};
    fetchNearby.mockReturnValueOnce(new Promise((r) => (answer = r)));
    const { rerender } = render(<Probe />);
    tap(point);
    rerender(<Probe menuOpen />);
    rerender(<Probe />);
    answer([row("1")]);
    await settle();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("does not send a lookup while the menu is open", async () => {
    render(<Probe menuOpen />);
    tap(point);
    await settle();
    expect(fetchNearby).not.toHaveBeenCalled();
  });

  it("ignores a tap within 400 ms of the menu closing, not after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { rerender } = render(<Probe menuOpen />);
    rerender(<Probe />);
    vi.advanceTimersByTime(399);
    tap(point);
    expect(fetchNearby).not.toHaveBeenCalled();
    vi.advanceTimersByTime(2);
    tap(point);
    expect(fetchNearby).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
    await settle();
  });

  it("skips the lookup when zoomed out", async () => {
    zoom = TAP_MIN_ZOOM - 1;
    render(<Probe />);
    tap(point);
    expect(fetchNearby).not.toHaveBeenCalled();
    zoom = TAP_MIN_ZOOM;
    tap(point);
    expect(fetchNearby).toHaveBeenCalledTimes(1);
    await settle();
  });
});
