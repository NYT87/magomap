import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { openUserDb } from "../data/db";
import i18n from "../i18n";
import { Links } from "./Links";
import { PLACE } from "./testData";

let n = 0;
beforeEach(async () => {
  n += 1;
  await i18n.changeLanguage("en");
});

describe("Links", () => {
  it("adds from a + icon beside the title, which opens and closes the form", async () => {
    const db = openUserDb(`links${n}`);
    await db.places.put(PLACE);
    const user = userEvent.setup();
    render(<Links placeId={PLACE.id} />);
    const add = await screen.findByRole("button", { name: "Add link" });
    expect(add.textContent?.trim()).toBe("");
    expect(add).toHaveClass("ds-btn--icon-only");
    expect(add).toHaveAttribute("aria-expanded", "false");
    await user.click(add);
    expect(add).toHaveAttribute("aria-expanded", "true");
    expect(screen.getAllByRole("textbox").length).toBeGreaterThan(0);
    await user.click(add);
    expect(screen.queryAllByRole("textbox")).toHaveLength(0);
  });
});
