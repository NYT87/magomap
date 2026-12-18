// @vitest-environment jsdom
import { KAKAO_PLACE_KEY } from "@magomap/domain/providers/kakao";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  findSelectedPlaceInPage,
  isPlaceKey,
  placeKeyFromUrl,
  placeOfPageResult,
  withPanelTitle,
} from "./selectedPlace";

describe("placeKeyFromUrl", () => {
  it("reads the key of a place page", () => {
    expect(placeKeyFromUrl("https://place.map.kakao.com/26338954")).toBe("26338954");
    expect(placeKeyFromUrl("https://place.map.kakao.com/26338954?service=search_pc")).toBe(
      "26338954",
    );
  });

  it("is null for anything else", () => {
    expect(placeKeyFromUrl("https://map.kakao.com/?itemId=26338954")).toBeNull();
    expect(placeKeyFromUrl("https://place.map.kakao.com/")).toBeNull();
    expect(placeKeyFromUrl("https://place.map.kakao.com/0123")).toBeNull();
    expect(placeKeyFromUrl("https://evil.example/place.map.kakao.com/1")).toBeNull();
    expect(placeKeyFromUrl("not a url")).toBeNull();
  });
});

describe("findSelectedPlaceInPage", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  const visible = (el: Element) => {
    el.getBoundingClientRect = () => ({ width: 10, height: 10 }) as DOMRect;
  };

  it("finds the open place's tooltip link", () => {
    document.body.innerHTML = `<div id="view.mapContainer"><div class="head_tooltip"><strong>
      <a class="name" href="https://place.map.kakao.com/26338954">협재 카페</a></strong></div></div>`;
    visible(document.querySelector("a") as Element);
    expect(findSelectedPlaceInPage()).toEqual({
      href: "https://place.map.kakao.com/26338954",
      title: "협재 카페",
    });
  });

  it("finds the place open in the side panel from the map's URL", () => {
    history.replaceState(null, "", "/place/26338954?tab=map");
    expect(findSelectedPlaceInPage()).toEqual({
      href: "https://place.map.kakao.com/26338954",
      title: "",
    });
    document.body.classList.add("place-panel-hidden");
    expect(findSelectedPlaceInPage()).toBeNull();
    document.body.classList.remove("place-panel-hidden");
    history.replaceState(null, "", "/");
  });

  it("skips a hidden link", () => {
    document.body.innerHTML = `<div id="view.mapContainer"><div class="head_tooltip">
      <a class="name" style="display:none" href="https://place.map.kakao.com/1">숨김</a></div></div>`;
    visible(document.querySelector("a") as Element);
    expect(findSelectedPlaceInPage()).toBeNull();
  });

  it("finds an open address card: its lot-number and road addresses", () => {
    document.body.innerHTML = `<div id="view.mapContainer"><div class="AddressInfoWindow InfoWindow">
      <div class="head_tooltip"><strong data-id="name" class="placename">인천 남동구 구월동 1285</strong></div>
      <div class="content"><p data-id="related" class="related new">(도로명)<span class="txt">인천 남동구 호구포로 764</span></p></div>
    </div></div>`;
    visible(document.querySelector(".placename") as Element);
    expect(findSelectedPlaceInPage()).toEqual({
      address: "인천 남동구 구월동 1285",
      road: "인천 남동구 호구포로 764",
    });
  });

  it("adds the clicked address's point from the page's newest address lookup", () => {
    document.body.innerHTML = `<div id="view.mapContainer"><div class="AddressInfoWindow">
      <strong data-id="name" class="placename">인천 남동구 구월동 1285</strong></div></div>`;
    visible(document.querySelector(".placename") as Element);
    const entries = [
      "https://map.kakao.com/etc/areaAddressInfo.json?output=JSON&x=1&y=2",
      "https://map.kakao.com/api/dapi/point/weather?x=9&y=9",
      "https://map.kakao.com/etc/areaAddressInfo.json?output=JSON&inputCoordSystem=WCONGNAMUL&x=437863&y=1097602",
    ].map((name) => ({ name }));
    const spy = vi
      .spyOn(performance, "getEntriesByType")
      .mockReturnValue(entries as unknown as PerformanceEntryList);
    try {
      expect(findSelectedPlaceInPage()).toEqual({
        address: "인천 남동구 구월동 1285",
        road: "",
        x: 437863,
        y: 1097602,
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("skips a hidden address card", () => {
    document.body.innerHTML = `<div id="view.mapContainer"><div class="AddressInfoWindow">
      <strong data-id="name" class="placename" style="display:none">숨김</strong></div></div>`;
    visible(document.querySelector(".placename") as Element);
    expect(findSelectedPlaceInPage()).toBeNull();
  });

  it("is null when no place is open", () => {
    document.body.innerHTML = `<div id="view.mapContainer"></div>`;
    expect(findSelectedPlaceInPage()).toBeNull();
  });
});

describe("placeOfPageResult", () => {
  it("keeps a place-page link's key and title", () => {
    expect(
      placeOfPageResult({ href: "https://place.map.kakao.com/26338954", title: "협재 카페" }),
    ).toEqual({ key: "26338954", title: "협재 카페" });
  });

  it("refuses anything that isn't a place link", () => {
    expect(placeOfPageResult({ href: "https://evil.example/1", title: "x" })).toBeNull();
    expect(placeOfPageResult("nope")).toBeNull();
    expect(placeOfPageResult(null)).toBeNull();
  });

  it("keeps an address card's two lines", () => {
    expect(
      placeOfPageResult({ address: " 인천 남동구 구월동 1285 ", road: "인천 남동구 호구포로 764" }),
    ).toEqual({ address: "인천 남동구 구월동 1285", road: "인천 남동구 호구포로 764" });
    expect(placeOfPageResult({ address: "" })).toBeNull();
    expect(placeOfPageResult({ address: "a", x: 437863, y: 1097602.5 })).toEqual({
      address: "a",
      x: 437863,
      y: 1097602.5,
    });
    expect(placeOfPageResult({ address: "a", x: "1", y: Number.NaN })).toEqual({ address: "a" });
  });

  it("cuts a long title", () => {
    const place = placeOfPageResult({
      href: "https://place.map.kakao.com/1",
      title: "가".repeat(500),
    });
    expect((place as { title?: string } | null)?.title?.length).toBe(200);
  });
});

describe("isPlaceKey", () => {
  it("takes Kakao place ids and address docids", () => {
    expect(isPlaceKey("26338954")).toBe(true);
    expect(isPlaceKey("N34923295")).toBe(true);
    expect(isPlaceKey("J2826012100112850000")).toBe(true);
    expect(isPlaceKey("0123")).toBe(false);
    expect(isPlaceKey("N")).toBe(false);
    expect(isPlaceKey("N12/34")).toBe(false);
    expect(isPlaceKey("x123")).toBe(false);
    // More address docids seen in her lists.
    expect(isPlaceKey("RL78230423")).toBe(true);
    expect(isPlaceKey("L46860250004853524")).toBe(true);
  });

  it("agrees with the domain's KAKAO_PLACE_KEY", () => {
    for (const key of [
      "1",
      "26338954",
      "N34923295",
      "J28A",
      "RL7823",
      "L4686",
      "ABCD1",
      "0",
      "N",
      "N-1",
      "123456789012345678",
      "J".padEnd(42, "1"),
    ]) {
      expect(isPlaceKey(key), key).toBe(KAKAO_PLACE_KEY.test(key));
    }
  });
});

describe("withPanelTitle", () => {
  const top = { href: "https://place.map.kakao.com/26338954", title: "" };

  it("names the map's place from the panel frame showing it", () => {
    const frame = { href: "https://place.map.kakao.com/26338954?service=x", title: "협재 카페" };
    expect(withPanelTitle(top, [null, frame])).toEqual({ ...top, title: "협재 카페" });
  });

  it("keeps the map's answer when no frame shows that place", () => {
    const other = { href: "https://place.map.kakao.com/1", title: "다른 곳" };
    expect(withPanelTitle(top, [other])).toBe(top);
    expect(withPanelTitle(null, [other])).toBeNull();
  });
});
