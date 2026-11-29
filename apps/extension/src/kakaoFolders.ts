/**
 * Which of her Kakao Map folders are hers, by the sync's own rule: a copy of the domain's Kakao
 * Map adapter (`kakaoMapListsToImport`), kept here so the service worker doesn't carry zod.
 * kakaoFolders.test.ts checks the two agree.
 */

export interface FolderView {
  folderId: number;
  name: string;
  /** Hers to edit: not followed (her own public lists count as hers, by the alias). */
  own: boolean;
}

type Raw = Record<string, unknown>;
const MAX_NAME = 300;

const trimmed = (v: unknown): string | undefined =>
  typeof v === "string" ? v.trim() || undefined : undefined;

function flagged(value: unknown): boolean {
  if (value == null || value === false) return false;
  const text = String(value).trim().toLowerCase();
  return text !== "" && text !== "0" && text !== "n" && text !== "false";
}

const ownerOf = (r: Raw): string | undefined =>
  trimmed(r.kakao_map_user_id) ||
  (r.map_user_id && (typeof r.map_user_id === "string" || typeof r.map_user_id === "number")
    ? String(r.map_user_id).trim()
    : undefined) ||
  undefined;

const score = (r: Raw): number =>
  (r.title ? 3 : 0) + (r.favorite_cnt !== undefined ? 2 : 0) + (r.folder_updated_at ? 1 : 0);

/** Her folders in Kakao's order, or null when the read doesn't name one account. */
export function foldersOf(records: unknown[]): FolderView[] | null {
  const byId = new Map<number, Raw>();
  for (const value of records) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const r = value as Raw;
    if (typeof r.folderid !== "number" || r.status === "D") continue;
    const current = byId.get(r.folderid);
    byId.set(r.folderid, !current || score(r) >= score(current) ? r : current);
  }
  const folders = Array.from(byId);
  const own = folders.filter(([, r]) => !flagged(r.subscribe)).map(([, r]) => r);

  const alias = new Map<string, string>();
  for (const r of own) {
    const kakaoId = trimmed(r.kakao_map_user_id);
    const mapId = ownerOf({ map_user_id: r.map_user_id });
    if (!kakaoId || !mapId) continue;
    const seen = alias.get(mapId);
    if (seen !== undefined && seen !== kakaoId) return null;
    alias.set(mapId, kakaoId);
  }
  const accounts = new Set<string>();
  for (const r of own) {
    const kakaoId = trimmed(r.kakao_map_user_id);
    const mapId = ownerOf(r);
    if (kakaoId) accounts.add(kakaoId);
    else if (mapId) accounts.add(alias.get(mapId) ?? mapId);
  }
  if (accounts.size !== 1) return null;

  const ownOwners = new Set(own.flatMap((r) => ownerOf(r) ?? []));
  return folders.flatMap(([folderId, r]) => {
    if (!Number.isSafeInteger(folderId) || folderId < 0 || String(folderId).length > 15) return [];
    const rawOwner = ownerOf(r) ?? "";
    const viaAlias = trimmed(r.kakao_map_user_id) ? undefined : alias.get(rawOwner);
    const followed =
      flagged(r.subscribe) &&
      !ownOwners.has(rawOwner) &&
      !(viaAlias !== undefined && ownOwners.has(viaAlias));
    const title = trimmed(r.title);
    return [
      {
        folderId,
        name: title ? title.slice(0, MAX_NAME) : `Folder ${folderId}`,
        own: !followed,
      },
    ];
  });
}

/** A Kakao list's external id, as the domain's `kakaoListExternalId` makes it. */
export function listExternalId(folderId: number, kakaoUserId: string): string {
  return folderId === 0 ? `0~${kakaoUserId}` : String(folderId);
}
