import type { NearbyResult } from "@magomap/domain";

/**
 * The place found on the map that is open before it's saved (the right-click menu's choice).
 * Kept for the tab, so the preview survives a reload; saving it goes through the list picker.
 */
const KEY = "mm.placePreview";

export function setPreview(found: NearbyResult): void {
  try {
    sessionStorage.setItem(KEY, JSON.stringify(found));
  } catch {
    // Storage off: the preview just isn't kept past this page.
  }
}

/** The previewed place, or null when there is none (or what's kept isn't one). */
export function readPreview(): NearbyResult | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { result } = value as { result?: Record<string, unknown> };
    const ok =
      result &&
      typeof result.title === "string" &&
      typeof result.provider === "string" &&
      typeof result.externalId === "string" &&
      typeof result.lat === "number" &&
      typeof result.lng === "number";
    return ok ? (value as NearbyResult) : null;
  } catch {
    return null;
  }
}
