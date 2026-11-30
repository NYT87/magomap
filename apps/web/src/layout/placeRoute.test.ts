import { describe, expect, it } from "vitest";
import { placeRouteOf, switchesPlace } from "./placeRoute";

describe("placeRouteOf", () => {
  it("reads a place's peek and its details", () => {
    expect(placeRouteOf("/places/p_kakao_1")).toEqual({ id: "p_kakao_1", details: false });
    expect(placeRouteOf("/places/p_kakao_1/details")).toEqual({ id: "p_kakao_1", details: true });
    expect(placeRouteOf("/lists")).toBeNull();
  });

  it("the preview of a place not yet saved is a page, never a place called preview", () => {
    expect(placeRouteOf("/places/preview")).toBeNull();
    expect(switchesPlace("/places/preview")).toBe(false);
  });
});
