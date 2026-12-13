/**
 * Minimal inline icon set.
 *
 * Open question D1 in the design leaned toward peer-depending on `lucide-react`.
 * We ship nine 16px paths instead: a peer dependency on an icon package would
 * put a second entry in every host's version matrix to save ~2KB, and the
 * components only need chevrons, checks and alert marks. Hosts pass their own
 * nodes through `icon` props wherever a richer glyph is wanted.
 */

import type { ReactNode } from "react";

export type IconName =
  | "chevron-down"
  | "chevron-right"
  | "chevron-left"
  | "check"
  | "close"
  | "plus"
  | "more"
  | "alert"
  | "refresh"
  | "arrow-up"
  | "arrow-down"
  | "search"
  | "inbox"
  | "spinner";

const PATHS: Record<IconName, ReactNode> = {
  "chevron-down": <path d="M4 6l4 4 4-4" />,
  "chevron-right": <path d="M6 4l4 4-4 4" />,
  "chevron-left": <path d="M10 4L6 8l4 4" />,
  check: <path d="M3.5 8.5l3 3 6-6" />,
  close: <path d="M4 4l8 8M12 4l-8 8" />,
  plus: <path d="M8 3.5v9M3.5 8h9" />,
  more: (
    <>
      <circle cx="3.5" cy="8" r="1" />
      <circle cx="8" cy="8" r="1" />
      <circle cx="12.5" cy="8" r="1" />
    </>
  ),
  alert: (
    <>
      <path d="M8 2.5l6 11H2l6-11z" />
      <path d="M8 6.5v3.2M8 11.6v.4" />
    </>
  ),
  refresh: (
    <>
      <path d="M13 8a5 5 0 1 1-1.7-3.8" />
      <path d="M13 2.5V5h-2.5" />
    </>
  ),
  "arrow-up": <path d="M8 13V3.5M4 7l4-3.5L12 7" />,
  "arrow-down": <path d="M8 3v9.5M4 9l4 3.5L12 9" />,
  search: (
    <>
      <circle cx="7" cy="7" r="4" />
      <path d="M10.2 10.2L13.5 13.5" />
    </>
  ),
  inbox: (
    <>
      <path d="M2.5 9.5h3l1 2h3l1-2h3" />
      <path d="M2.5 9.5L4.2 4h7.6l1.7 5.5v2H2.5v-2z" />
    </>
  ),
  spinner: <path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5" />,
};

export interface IconProps {
  name: IconName;
  size?: number | string;
  color?: string;
  strokeWidth?: number;
  /** Set when the icon is the only content of a control. */
  label?: string;
  style?: React.CSSProperties;
}

export function Icon({ name, size = 16, color = "currentColor", strokeWidth = 1.5, label, style }: IconProps) {
  return (
    <svg
      viewBox="0 0 16 16"
      width={size}
      height={size}
      fill="none"
      stroke={color}
      strokeWidth={strokeWidth}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={label ? undefined : true}
      role={label ? "img" : undefined}
      aria-label={label}
      focusable="false"
      style={{ flex: "0 0 auto", ...style }}
    >
      {PATHS[name]}
    </svg>
  );
}

/** Three-dot trigger glyph for row action menus. */
export function MoreIcon(): ReactNode {
  return <Icon name="more" />;
}
