/**
 * Hover / focus as state.
 *
 * Focus *containment* is not here. Dialog, menu, select and combobox focus
 * scopes, `Esc` handling and focus return are owned by `@base-ui/react` since
 * `component-library-base-ui` (design D2); the only remaining trap is the
 * master-detail drawer in `internal/dom.ts`. What stays in this module is the
 * cheaper half: hover and focus-visibility as a boolean, because `styles.css`
 * is declarations-only and cannot express `:hover` / `:focus-visible`. The cost
 * is one boolean per interactive primitive — far cheaper than shipping a
 * stylesheet full of selectors the host must override with `!important`.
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
