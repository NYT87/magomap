import type { NearbyResult } from "@magomap/domain";
import { placeRowId } from "@magomap/domain/ids";
import { describe, expect, it, vi } from "vitest";
import { readPreview, setPreview } from "../data/placePreview";
import { openFoundPlace, tapRadiusM } from "./openFound";

const row = {
  result: { provider: "kakao", externalId: "123", title: "Cafe", lat: 37.5, lng: 127 },
  distanceM: 5,
} as unknown as NearbyResult;

describe("tapRadiusM", () => {
  it("is about one icon of ground, clamped to 10-50 m", () => {
    expect(tapRadiusM(37.5, 19)).toBe(10);
    expect(tapRadiusM(37.5, 16)).toBe(30);
    expect(tapRadiusM(37.5, 12)).toBe(50);
  });
});

describe("openFoundPlace", () => {
  it("opens an unsaved place as the preview", () => {
    const navigate = vi.fn();
    openFoundPlace(row, false, navigate, "/");
    expect(readPreview()).toEqual(row);
    expect(navigate).toHaveBeenCalledWith("/places/preview", { replace: false });
  });

  it("opens a saved place's page, from a place replacing the route", () => {
    const navigate = vi.fn();
    const other = { ...row, distanceM: 99 } as NearbyResult;
    setPreview(other);
    openFoundPlace(row, true, navigate, "/places/x");
    expect(navigate).toHaveBeenCalledWith(
      `/places/${encodeURIComponent(placeRowId("kakao", "123"))}`,
      { replace: true },
    );
    expect(readPreview()).toEqual(other);
  });
});
