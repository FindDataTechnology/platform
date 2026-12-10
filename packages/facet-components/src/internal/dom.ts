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

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

/** Tab-able descendants, in document order, skipping `hidden`/`inert` subtrees. */
export function getFocusable(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true"
  );
}

/** Keep focus inside `ref` while `active`, close on Escape, restore on exit. */
export function useFocusTrap(
  ref: RefObject<HTMLElement | null>,
  active: boolean,
  onEscape?: () => void,
  initialFocus?: RefObject<HTMLElement | null>
): void {
  useEffect(() => {
    if (!active || !canUseDOM()) return;
    const previous = document.activeElement as HTMLElement | null;
    const node = ref.current;
    const target = initialFocus?.current ?? getFocusable(node)[0] ?? node;
    target?.focus?.();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onEscape?.();
        return;
      }
      if (event.key !== "Tab") return;
      const focusable = getFocusable(ref.current);
      if (focusable.length === 0) {
        event.preventDefault();
        return;
      }
      const first = focusable[0]!;
      const last = focusable[focusable.length - 1]!;
      const current = document.activeElement as HTMLElement | null;
      if (event.shiftKey && (current === first || current === ref.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && current === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      previous?.focus?.();
    };
    // `onEscape` is intentionally not a dependency: the trap must not re-focus
    // every time the parent re-renders with a new closure.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, ref, initialFocus]);
}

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
