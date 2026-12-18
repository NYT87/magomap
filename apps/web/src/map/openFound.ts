import type { NearbyResult } from "@magomap/domain";
import { placeRowId } from "@magomap/domain/ids";
import { setPreview } from "../data/placePreview";
import { switchesPlace } from "../layout/placeRoute";

/** About one Kakao icon (16 px) of ground at this latitude and zoom, within what the server allows. */
export function tapRadiusM(lat: number, zoom: number): number {
  const metresPerPixel = (156543.03 * Math.cos((lat * Math.PI) / 180)) / 2 ** zoom;
  return Math.min(50, Math.max(10, Math.round(16 * metresPerPixel)));
}

/**
 * A place she has opens its page; another opens as a preview, saved only if she then adds it
 * to a list there.
 */
export function openFoundPlace(
  row: NearbyResult,
  saved: boolean,
  navigate: (to: string, o?: { replace?: boolean }) => void,
  location: string,
): void {
  if (!saved) setPreview(row);
  const id = placeRowId(row.result.provider, row.result.externalId);
  navigate(saved ? `/places/${encodeURIComponent(id)}` : "/places/preview", {
    replace: switchesPlace(location),
  });
}
