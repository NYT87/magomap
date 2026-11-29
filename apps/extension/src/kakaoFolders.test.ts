// The popup's copy of the sync's folder rule must agree with the domain's Kakao Map adapter
// (the copy keeps zod out of the service worker).
import { kakaoListExternalId } from "@magomap/domain/providers/kakao";
import {
  KakaoAccountUnclearError,
  kakaoMapListsToImport,
} from "@magomap/domain/providers/kakaoMap";
import { describe, expect, it } from "vitest";
import { foldersOf, listExternalId } from "./kakaoFolders";

const reads: Record<string, unknown[]> = {
  "own, followed, own public by alias, deleted, duplicate": [
    {
      folderid: 0,
      title: "기본",
      status: "O",
      subscribe: "N",
      kakao_map_user_id: "km-1",
      map_user_id: "m-1",
    },
    { folderid: 11, title: "제주", status: "O", subscribe: "N", kakao_map_user_id: "km-1" },
    { folderid: 12, title: "남의", status: "O", subscribe: "Y", kakao_map_user_id: "km-2" },
    { folderid: 13, title: "공개", status: "O", subscribe: "1", map_user_id: "m-1" },
    { folderid: 14, title: "지움", status: "D", subscribe: "N", kakao_map_user_id: "km-1" },
    { folderid: 11, status: "O", subscribe: "N", kakao_map_user_id: "km-1" },
    { folderid: 15, subscribe: "Y" },
    { folderid: 16, title: "남의 공개", status: "O", subscribe: "Y", map_user_id: "m-9" },
  ],
  "her public list that names her kakao id": [
    { folderid: 1, title: "a", subscribe: "N", kakao_map_user_id: "km-1" },
    { folderid: 2, title: "b", subscribe: "Y", kakao_map_user_id: "km-1" },
  ],
  "an untitled own folder": [{ folderid: 3, subscribe: "N", kakao_map_user_id: "km-1" }],
};

describe("foldersOf agrees with the domain's Kakao Map adapter", () => {
  for (const [name, folders] of Object.entries(reads)) {
    it(name, () => {
      const domain = kakaoMapListsToImport({ folders, counts: [] }, "login");
      const expected = domain.lists.map((l) => ({
        folderId: l.externalId.startsWith("0~") ? 0 : Number(l.externalId),
        name: l.name,
        own: !l.followed && !domain.bareFolders.has(l.externalId),
      }));
      expect(foldersOf(folders)).toEqual(expected);
    });
  }

  it("an unclear account is null, as the adapter refuses it", () => {
    const folders = [
      { folderid: 1, title: "a", subscribe: "N", kakao_map_user_id: "km-1" },
      { folderid: 2, title: "b", subscribe: "N", kakao_map_user_id: "km-2" },
    ];
    expect(() => kakaoMapListsToImport({ folders, counts: [] }, "login")).toThrow(
      KakaoAccountUnclearError,
    );
    expect(foldersOf(folders)).toBeNull();
  });

  it("names a list the way the adapter does", () => {
    expect(listExternalId(0, "4897793509")).toBe(kakaoListExternalId(0, "4897793509"));
    expect(listExternalId(11, "4897793509")).toBe(kakaoListExternalId(11, "4897793509"));
  });
});
