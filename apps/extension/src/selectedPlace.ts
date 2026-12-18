/**
 * Which place is open in the active tab (docs/kakao-map-access.md, section 8). Ported from
 * kakao-list's popup: a place page's URL, or else the open place's tooltip link on the map.
 */

/** A selected place: Kakao's place id and the name the page shows. */
export interface SelectedPlace {
  key: string;
  title: string;
}

const KEY = /^[1-9]\d{0,14}$/;
const MAX_TITLE = 200;

/** An open address card (no place id in it): its lot-number address and road address. */
export interface AddressPin {
  address: string;
  road?: string;
  /** The clicked point (Kakao's WCONGNAMUL, as favourites carry it), when the page looked it up. */
  x?: number;
  y?: number;
}

/**
 * A key the popup can work with: a Kakao place id (digits), or an address favourite's docid
 * (one or two capitals and digits: `N…`, `J…`, `L…`, `RL…`; docs/kakao-map-access.md).
 * The domain's KAKAO_PLACE_KEY is the same rule (selectedPlace.test.ts checks).
 */
export function isPlaceKey(key: string): boolean {
  return KEY.test(key) || /^[A-Z]{1,2}\d{1,40}$/.test(key);
}

/** The key of a `https://place.map.kakao.com/<key>` URL, or null. */
export function placeKeyFromUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" || parsed.hostname !== "place.map.kakao.com") return null;
    const key = parsed.pathname.split("/").filter(Boolean)[0] ?? "";
    return KEY.test(key) ? key : null;
  } catch {
    return null;
  }
}

/**
 * Runs in the map.kakao.com page (`executeScript`, serialised: nothing from outside its body).
 * The place open in the side panel (its name comes from the panel's own frame), else the first
 * visible link to a place page in the open place's tooltip, else in the map.
 */
export function findSelectedPlaceInPage():
  | { href: string; title: string }
  | { address: string; road: string; x?: number; y?: number }
  | null {
  // Inside the place panel's frame (a place page): the place and the name its title gives.
  if (location.hostname === "place.map.kakao.com") {
    return { href: location.href, title: document.title.split(" | ")[0]?.trim() ?? "" };
  }
  // Since Dec 2026 a place opens in a side panel, and the map's URL is `/place/<key>` meanwhile.
  const panel = /^\/place\/([A-Za-z0-9]+)\/?$/.exec(location.pathname);
  if (panel && !document.body.classList.contains("place-panel-hidden")) {
    return { href: `https://place.map.kakao.com/${panel[1]}`, title: "" };
  }
  const selectors = [
    '#view\\.mapContainer div.head_tooltip > strong > a.name[href*="place.map.kakao.com/"]',
    '#view\\.mapContainer div.head_tooltip a.name[href*="place.map.kakao.com/"]',
    '#view\\.mapContainer a.name[data-id="name"][href*="place.map.kakao.com/"]',
    '#view\\.mapContainer a[href*="place.map.kakao.com/"]',
  ];
  for (const selector of selectors) {
    for (const anchor of Array.from(document.querySelectorAll<HTMLAnchorElement>(selector))) {
      const style = window.getComputedStyle(anchor);
      const rect = anchor.getBoundingClientRect();
      const shown =
        style.display !== "none" &&
        style.visibility !== "hidden" &&
        rect.width > 0 &&
        rect.height > 0;
      if (shown) {
        return { href: anchor.href, title: anchor.textContent?.trim() || anchor.title || "" };
      }
    }
  }
  // An address (no place page): its card names it, with the road address under it.
  for (const name of Array.from(
    document.querySelectorAll<HTMLElement>(".AddressInfoWindow [data-id='name']"),
  )) {
    const style = window.getComputedStyle(name);
    const rect = name.getBoundingClientRect();
    if (style.display === "none" || style.visibility === "hidden" || rect.width <= 0) continue;
    const card = name.closest(".AddressInfoWindow");
    const road = card?.querySelector("[data-id='related'] .txt")?.textContent?.trim() ?? "";
    // The page looks up the clicked address by its point (`/etc/areaAddressInfo.json?…&x=&y=`);
    // the newest such request is this card's. Kakao's map fills the browser's default 250
    // request records quickly, so keep more for the next time.
    performance.setResourceTimingBufferSize?.(5000);
    const lookups = performance
      .getEntriesByType("resource")
      .map((entry) => entry.name)
      .filter((url) => url.includes("/etc/areaAddressInfo.json"));
    const newest = lookups[lookups.length - 1];
    if (newest) {
      const query = new URL(newest).searchParams;
      const x = Number(query.get("x"));
      const y = Number(query.get("y"));
      if (query.get("x") && query.get("y") && Number.isFinite(x) && Number.isFinite(y)) {
        return { address: name.textContent?.trim() ?? "", road, x, y };
      }
    }
    return { address: name.textContent?.trim() ?? "", road };
  }
  return null;
}

/** The map's answer, named by the place panel's frame when it shows the same place untitled. */
export function withPanelTitle(top: unknown, frames: unknown[]): unknown {
  const found = placeOfPageResult(top);
  if (!found || !("key" in found) || found.title) return top;
  for (const frame of frames) {
    const inFrame = placeOfPageResult(frame);
    if (inFrame && "key" in inFrame && inFrame.key === found.key && inFrame.title) {
      return { href: `https://place.map.kakao.com/${found.key}`, title: inFrame.title };
    }
  }
  return top;
}

/** The page's answer, checked: a place-page link gives a place; an address card, its lines. */
export function placeOfPageResult(value: unknown): SelectedPlace | AddressPin | null {
  if (typeof value !== "object" || value === null) return null;
  const { href, title, address, road, x, y } = value as Record<string, unknown>;
  if (typeof address === "string") {
    const name = address.trim().slice(0, MAX_TITLE);
    if (!name) return null;
    const roadLine = typeof road === "string" ? road.trim().slice(0, MAX_TITLE) : "";
    const point =
      typeof x === "number" && typeof y === "number" && Number.isFinite(x) && Number.isFinite(y)
        ? { x, y }
        : {};
    return { address: name, ...(roadLine ? { road: roadLine } : {}), ...point };
  }
  if (typeof href !== "string") return null;
  const key = placeKeyFromUrl(href);
  if (!key) return null;
  return { key, title: typeof title === "string" ? title.slice(0, MAX_TITLE) : "" };
}
