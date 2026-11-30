import type { NearbyResult } from "@magomap/domain";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setPreview } from "../data/placePreview";
import i18n from "../i18n";
import { MapStageProvider, useMapStage } from "../map/MapStage";
import { PlacePreview } from "./PlacePreview";

const found: NearbyResult = {
  result: {
    provider: "kakao",
    externalId: "26338954",
    title: "몽여해변",
    address: "인천 중구 무의동",
    roadAddress: null,
    category: "여행 > 관광,명소 > 해수욕장,해변",
    phone: "032-000-0000",
    lat: 37.38,
    lng: 126.42,
    signedAt: 1_764_000_000_000,
    signature: "sig",
  },
  distanceM: 7,
};

/** Stands in for the map: records what the list picker is opened for. */
function FakeMap({ onSave }: { onSave: (f: NearbyResult, at: { x: number; y: number }) => void }) {
  const stage = useMapStage();
  useEffect(() => {
    stage.saveFound.current = onSave;
  }, [stage, onSave]);
  return null;
}

function renderPreview(onSave = vi.fn()) {
  render(
    <MapStageProvider>
      <FakeMap onSave={onSave} />
      <PlacePreview />
    </MapStageProvider>,
  );
  return onSave;
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
});
afterEach(() => sessionStorage.clear());

describe("PlacePreview", () => {
  it("shows the place before it is saved: name, category, address, phone and Kakao Map", () => {
    setPreview(found);
    renderPreview();
    expect(screen.getByRole("heading", { level: 1, name: "몽여해변" })).toBeInTheDocument();
    expect(screen.getByText("해수욕장,해변")).toBeInTheDocument();
    expect(screen.getByText("인천 중구 무의동")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Call" })).toHaveAttribute("href", "tel:032-000-0000");
    expect(screen.getByRole("link", { name: "Open in Kakao Map" }).getAttribute("href")).toContain(
      "26338954",
    );
    expect(screen.getByText("Not saved yet. Add it to a list to keep it.")).toBeInTheDocument();
  });

  it("its + opens the list picker for this place, where saving happens", async () => {
    setPreview(found);
    const onSave = renderPreview();
    await userEvent.click(screen.getByRole("button", { name: "Add to list" }));
    expect(onSave).toHaveBeenCalledWith(found, expect.objectContaining({ x: expect.any(Number) }));
  });

  it("says the place isn't there when nothing is being previewed", () => {
    renderPreview();
    expect(
      screen.getByText("Nothing to show here. Right-click the map to see the places there."),
    ).toBeInTheDocument();
  });
});
