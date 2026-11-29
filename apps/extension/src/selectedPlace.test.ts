// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { findSelectedPlaceInPage, placeKeyFromUrl, placeOfPageResult } from "./selectedPlace";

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

  it("skips a hidden link", () => {
    document.body.innerHTML = `<div id="view.mapContainer"><div class="head_tooltip">
      <a class="name" style="display:none" href="https://place.map.kakao.com/1">숨김</a></div></div>`;
    visible(document.querySelector("a") as Element);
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

  it("cuts a long title", () => {
    const place = placeOfPageResult({
      href: "https://place.map.kakao.com/1",
      title: "가".repeat(500),
    });
    expect(place?.title.length).toBe(200);
  });
});
