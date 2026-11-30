import type {
  ListItemRow,
  ListRow,
  PlaceLocationRow,
  PlaceRow,
  UserListRow,
} from "@magomap/domain";
import { SAVED_GROUP } from "../data/queries";
import { KAKAO_PLACE_COLORS } from "./kakaoColors";
import type { MapMarker } from "./MapAdapter";

export const THEME_PRIMARY = "var(--color-pine)";

export interface MarkerInput {
  places: PlaceRow[];
  memberships: ListItemRow[];
  lists: ListRow[];
  locations: PlaceLocationRow[];
  roles: Map<string, UserListRow["role"]>;
  /** Saved places; shown (in the theme colour) when the "Saved, not in a list" group is visible. */
  saved: Set<string>;
  visibleListIds: Set<string>;
  showPrevious: boolean;
  /** The place whose details are open; its saved pin is marked selected. */
  selectedPlaceId?: string;
}

const rank = (list: ListRow, roles: MarkerInput["roles"]) =>
  list.provider === null ? 0 : roles.get(list.id) === "follower" ? 2 : 1;

/**
 * The Kakao colour a membership gives its place, when this app knows its code: the favourite's
 * own colour in a Kakao list, or the colour kept on the item of an own list a Kakao list was
 * copied into.
 */
const kakaoColorOf = (item: ListItemRow, list: ListRow): string | undefined => {
  const code = list.provider !== null ? item.providerColor : item.itemColor;
  return code ? KAKAO_PLACE_COLORS[code]?.value : undefined;
};

/** The colour a membership gives its place: a Kakao colour, else the own list's, else the theme. */
export function membershipColor(item: ListItemRow, list: ListRow): string {
  const kakao = kakaoColorOf(item, list);
  if (kakao) return kakao;
  return list.provider === null && list.color ? list.color : THEME_PRIMARY;
}

export function buildMarkers(input: MarkerInput): MapMarker[] {
  const lists = new Map(input.lists.map((l) => [l.id, l]));
  const byPlace = new Map<string, { item: ListItemRow; list: ListRow }[]>();
  for (const item of input.memberships) {
    const list = lists.get(item.listId);
    if (!list || item.deletedAt != null || item.removedAtProvider != null) continue;
    // The open place keeps its lists, hidden or not: it is always shown, in its own colour.
    if (!input.visibleListIds.has(list.id) && item.placeId !== input.selectedPlaceId) continue;
    const arr = byPlace.get(item.placeId) ?? [];
    arr.push({ item, list });
    byPlace.set(item.placeId, arr);
  }
  const listedAnywhere = new Set(
    input.memberships
      .filter((i) => i.deletedAt == null && i.removedAtProvider == null && lists.has(i.listId))
      .map((i) => i.placeId),
  );
  const showSaved = input.visibleListIds.has(SAVED_GROUP);

  const markers: MapMarker[] = [];
  for (const place of input.places) {
    const ms = byPlace.get(place.id);
    let color: string;
    if (ms && ms.length > 0) {
      // A colour Kakao gave the place wins (in its Kakao list, or kept on the copy in an own list),
      // so a copy of the list never hides it. Then own lists, owned Kakao lists and followed ones.
      const coloured = ms.filter((m) => kakaoColorOf(m.item, m.list) !== undefined);
      const pool = coloured.length > 0 ? coloured : ms;
      pool.sort(
        (a, b) =>
          rank(a.list, input.roles) - rank(b.list, input.roles) ||
          a.list.name.localeCompare(b.list.name),
      );
      const first = pool[0] as { item: ListItemRow; list: ListRow };
      color = membershipColor(first.item, first.list);
    } else if (
      (showSaved && input.saved.has(place.id) && !listedAnywhere.has(place.id)) ||
      place.id === input.selectedPlaceId
    ) {
      color = THEME_PRIMARY;
    } else continue;
    if (place.lat != null && place.lng != null) {
      markers.push({
        id: place.id,
        placeId: place.id,
        position: { lat: place.lat, lng: place.lng },
        color,
        label: place.title,
        kind: "saved",
        ...(place.id === input.selectedPlaceId ? { selected: true } : {}),
      });
    }
    if (!input.showPrevious) continue;
    for (const loc of input.locations) {
      if (loc.placeId !== place.id || loc.deletedAt != null || loc.lat == null || loc.lng == null)
        continue;
      markers.push({
        id: `prev:${loc.id}`,
        placeId: place.id,
        position: { lat: loc.lat, lng: loc.lng },
        color,
        label: place.title,
        kind: "previous",
      });
    }
  }
  return markers;
}
