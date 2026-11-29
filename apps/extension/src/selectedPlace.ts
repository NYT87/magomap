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
}

/**
 * A key the popup can work with: a Kakao place id (digits), or an address favourite's docid
 * (`N…` or `J…`, docs/kakao-map-access.md "Favourite types").
 */
export function isPlaceKey(key: string): boolean {
  return KEY.test(key) || /^[NJ][0-9A-Za-z]{1,40}$/.test(key);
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
 * The first visible link to a place page in the open place's tooltip, else in the map.
 */
export function findSelectedPlaceInPage():
  | { href: string; title: string }
  | { address: string; road: string }
  | null {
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
    return { address: name.textContent?.trim() ?? "", road };
  }
  return null;
}

/** The page's answer, checked: a place-page link gives a place; an address card, its lines. */
export function placeOfPageResult(value: unknown): SelectedPlace | AddressPin | null {
  if (typeof value !== "object" || value === null) return null;
  const { href, title, address, road } = value as Record<string, unknown>;
  if (typeof address === "string") {
    const name = address.trim().slice(0, MAX_TITLE);
    if (!name) return null;
    const roadLine = typeof road === "string" ? road.trim().slice(0, MAX_TITLE) : "";
    return roadLine ? { address: name, road: roadLine } : { address: name };
  }
  if (typeof href !== "string") return null;
  const key = placeKeyFromUrl(href);
  if (!key) return null;
  return { key, title: typeof title === "string" ? title.slice(0, MAX_TITLE) : "" };
}
