import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Icon } from "./Icon";

describe("Icon", () => {
  it("draws a design system icon from the sprite, decorative and in the text colour", () => {
    const { container } = render(<Icon name="map" size={22} strokeWidth={1.75} />);
    const svg = container.querySelector("svg");
    expect(svg).toHaveAttribute("aria-hidden", "true");
    expect(svg).toHaveAttribute("width", "22");
    expect(svg).toHaveAttribute("stroke", "currentColor");
    expect(svg).toHaveAttribute("stroke-width", "1.75");
    expect(svg?.querySelector("use")?.getAttribute("href")).toMatch(/#map$/);
  });
});
