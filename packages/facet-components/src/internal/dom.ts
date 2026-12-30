/**
 * DOM behaviour shared by dialogs, drawers and menus: focus trapping, restore,
 * media queries, outside clicks. Kept framework-thin and SSR-safe — every entry
 * point bails out when `document` is absent.
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { RefObject } from "react";

export const canUseDOM = (): boolean =>
  typeof window !== "undefined" && typeof document !== "undefined";

/** `useLayoutEffect` on the client, `useEffect` on the server (no warning). */
export const useIsoLayoutEffect = canUseDOM() ? useLayoutEffect : useEffect;

/** `matchMedia` as state. Server renders `false` so markup stays list-first. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState<boolean>(() =>
    canUseDOM() && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : false
  );

  useEffect(() => {
    if (!canUseDOM() || typeof window.matchMedia !== "function") return;
    const mql = window.matchMedia(query);
    const onChange = () => setMatches(mql.matches);
    onChange();
    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, [query]);

  return matches;
}

/** Call `handler` on a pointer press outside `ref` (used by menus and popovers). */
export function useClickOutside(
  ref: RefObject<HTMLElement | null>,
  handler: (event: MouseEvent | TouchEvent) => void,
  active = true
): void {
  const latest = useRef(handler);
  latest.current = handler;

  useEffect(() => {
    if (!active || !canUseDOM()) return;
    const onDown = (event: MouseEvent | TouchEvent) => {
      const node = ref.current;
      if (node && !node.contains(event.target as Node)) latest.current(event);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [active, ref]);
}
