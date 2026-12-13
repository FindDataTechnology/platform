/**
 * Hover / focus as state.
 *
 * `styles.css` is declarations-only, so `:hover` and `:focus-visible` cannot be
 * expressed there. Components track these two interactions explicitly and swap
 * a variable-backed style. The cost is one boolean per interactive primitive —
 * far cheaper than shipping a stylesheet full of selectors the host must
 * override with `!important`.
 */

import { useCallback, useState } from "react";
import type { FocusEvent, MouseEvent } from "react";

export interface HoverHandlers {
  onMouseEnter: (event: MouseEvent) => void;
  onMouseLeave: (event: MouseEvent) => void;
}

export function useHover(disabled = false): [boolean, HoverHandlers] {
  const [hovered, setHovered] = useState(false);
  const onMouseEnter = useCallback(() => {
    if (!disabled) setHovered(true);
  }, [disabled]);
  const onMouseLeave = useCallback(() => setHovered(false), []);
  return [hovered && !disabled, { onMouseEnter, onMouseLeave }];
}

export interface FocusHandlers {
  onFocus: (event: FocusEvent) => void;
  onBlur: (event: FocusEvent) => void;
}

export function useFocus(): [boolean, FocusHandlers] {
  const [focused, setFocused] = useState(false);
  const onFocus = useCallback(() => setFocused(true), []);
  const onBlur = useCallback(() => setFocused(false), []);
  return [focused, { onFocus, onBlur }];
}

/** `prefers-reduced-motion` respected by our injected keyframes' duration var. */
export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
