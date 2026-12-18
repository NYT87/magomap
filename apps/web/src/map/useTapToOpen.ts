import { placeRowId } from "@magomap/domain/ids";
import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { placeStatesOf } from "../data/placeState";
import type { MapAdapter } from "./MapAdapter";
import { fetchNearby } from "./nearby";
import { openFoundPlace, tapRadiusM } from "./openFound";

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

  useEffect(() => {
    if (adapter?.provider !== "kakao") return;
    adapter.onTap((point) => {
      if (!navigator.onLine) return;
      const n = ++latest.current;
      void (async () => {
        try {
          const rows = await fetchNearby(point, tapRadiusM(point.lat, adapter.getZoom()));
          const row = rows[0];
          if (!row) return;
          const id = placeRowId(row.result.provider, row.result.externalId);
          const saved = (await placeStatesOf([id])).get(id)?.saved ?? false;
          if (n !== latest.current || menuOpenRef.current) return;
          openFoundPlace(row, saved, navigateRef.current, locationRef.current);
        } catch {
          // A failed lookup leaves the map as it is.
        }
      })();
    });
  }, [adapter]);
}
