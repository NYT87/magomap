import { placeRowId } from "@magomap/domain/ids";
import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { placeStatesOf } from "../data/placeState";
import type { MapAdapter } from "./MapAdapter";
import { fetchNearby } from "./nearby";
import { openFoundPlace, tapRadiusM } from "./openFound";

/** Below this zoom one icon is over 50 m wide, so the nearest place may not be one she can see. */
export const TAP_MIN_ZOOM = 16;
/** The desktop menu closes on pointerdown, so the click that closed it still reaches the map. */
const MENU_CLOSE_GRACE_MS = 400;

/** A plain tap on a Kakao map opens the nearest place there; a long press still opens the menu. */
export function useTapToOpen(adapter: MapAdapter | null, menuOpen: boolean): void {
  const [location, navigate] = useLocation();
  // The tap callback is set once per adapter, so it reads these when the answer arrives.
  const locationRef = useRef(location);
  locationRef.current = location;
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  const menuOpenRef = useRef(menuOpen);
  menuOpenRef.current = menuOpen;
  const latest = useRef(0);
  const menuClosedAt = useRef(0);
  const wasOpen = useRef(false);

  useEffect(() => {
    // A lookup begun before the menu opened is stale.
    if (menuOpen) latest.current++;
    else if (wasOpen.current) menuClosedAt.current = Date.now();
    wasOpen.current = menuOpen;
  }, [menuOpen]);

  useEffect(() => {
    if (adapter?.provider !== "kakao") return;
    adapter.onTap((point) => {
      const n = ++latest.current;
      if (!navigator.onLine || menuOpenRef.current || adapter.getZoom() < TAP_MIN_ZOOM) return;
      if (Date.now() - menuClosedAt.current < MENU_CLOSE_GRACE_MS) return;
      const at = locationRef.current;
      void (async () => {
        try {
          const rows = await fetchNearby(point, tapRadiusM(point.lat, adapter.getZoom()));
          const row = rows[0];
          if (!row) return;
          const id = placeRowId(row.result.provider, row.result.externalId);
          const saved = (await placeStatesOf([id])).get(id)?.saved ?? false;
          if (n !== latest.current || at !== locationRef.current) return;
          openFoundPlace(row, saved, navigateRef.current, locationRef.current);
        } catch {
          // A failed lookup leaves the map as it is.
        }
      })();
    });
    return () => {
      latest.current++; // drop an answer that arrives after unmount or an adapter swap
    };
  }, [adapter]);
}
