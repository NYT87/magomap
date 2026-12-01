import type { IconName } from "@nyt87/icons";
import sprite from "@nyt87/icons/sprite.svg?url";

/**
 * An icon from the design system (@nyt87/icons), drawn from its sprite: no JavaScript per icon,
 * and the sprite is a hashed asset the service worker keeps for offline use. Always decorative
 * (the button or link around it carries the name) and in the text colour.
 */
export function Icon({
  name,
  size = 20,
  strokeWidth = 1.75,
  className,
}: {
  name: IconName;
  size?: number;
  strokeWidth?: number;
  className?: string;
}) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <use href={`${sprite}#${name}`} />
    </svg>
  );
}
