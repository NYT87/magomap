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
export function findSelectedPlaceInPage(): { href: string; title: string } | null {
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
  return null;
}

/** The page's answer, checked: only a place-page link gives a place. */
export function placeOfPageResult(value: unknown): SelectedPlace | null {
  if (typeof value !== "object" || value === null) return null;
  const { href, title } = value as { href?: unknown; title?: unknown };
  if (typeof href !== "string") return null;
  const key = placeKeyFromUrl(href);
  if (!key) return null;
  return { key, title: typeof title === "string" ? title.slice(0, MAX_TITLE) : "" };
}
