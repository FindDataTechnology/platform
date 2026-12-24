// Trigger-menu behaviour for the generic composer.
//
// The interaction rules follow the mature React chat-composer libraries we
// evaluated (assistant-ui TriggerPopover, anycode-agent AcpInput): recognise
// the token at the caret, filter async/sync sources, keep one highlight across
// sections, and let the textarea own focus while the menu is open.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  applyCompletion,
  buildMenuSections,
  clampHighlight,
  filterMenuItems,
  findTriggerToken,
  moveHighlight,
} from "./composer-trigger.js";
import type {
  ComposerMenuItem,
  ComposerMenuSection,
  ComposerMenuSource,
  ComposerTriggerToken,
} from "./types.js";

export interface UseComposerTriggersOptions {
  text: string;
  caret: number;
  sources: readonly ComposerMenuSource[];
  onTextChange: (nextText: string, nextCaret: number) => void;
  /** Return true when the host handled the pick itself (e.g. local command). */
  onPick?: (item: ComposerMenuItem, token: ComposerTriggerToken) => boolean | undefined;
  /** Heading for items that did not declare a section. */
  defaultSectionLabel?: string;
}

export interface ComposerTriggerMenuState {
  open: boolean;
  token: ComposerTriggerToken | null;
  query: string;
  sections: ComposerMenuSection[];
  flatItems: ComposerMenuItem[];
  highlight: number;
  loading: boolean;
  setHighlight: (index: number) => void;
  pick: (item: ComposerMenuItem) => void;
  dismiss: () => void;
  handleKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => boolean;
}

interface AsyncItemsState {
  key: string;
  items: ComposerMenuItem[];
  loading: boolean;
}

function tokenKey(trigger: string, query: string): string {
  return `${trigger}\u0000${query}`;
}

export function useComposerTriggers(options: UseComposerTriggersOptions): ComposerTriggerMenuState {
  const { text, caret, sources, onTextChange, onPick, defaultSectionLabel } = options;
  const [highlight, setHighlightState] = useState(0);
  const [dismissedKey, setDismissedKey] = useState("");
  const [asyncState, setAsyncState] = useState<AsyncItemsState>({ key: "", items: [], loading: false });

  const triggers = useMemo(() => sources.map((source) => source.trigger), [sources]);
  const token = useMemo(() => findTriggerToken(text, caret, triggers), [text, caret, triggers]);
  const source = useMemo(
    () => (token ? sources.find((candidate) => candidate.trigger === token.trigger) ?? null : null),
    [sources, token],
  );

  // A new token position or query starts a fresh highlight and reopens a
  // previously dismissed menu (derived state adjusted during render).
  const tokenIdentity = token ? `${token.start}\u0000${token.trigger}\u0000${token.query}` : "";
  const [highlightTokenKey, setHighlightTokenKey] = useState(tokenIdentity);
  if (highlightTokenKey !== tokenIdentity) {
    setHighlightTokenKey(tokenIdentity);
    setHighlightState(0);
  }

  useEffect(() => {
    if (!token) setDismissedKey("");
  }, [token]);

  const asyncKey = token && source && typeof source.items === "function" ? tokenKey(token.trigger, token.query) : "";
  const sourceIsAsync = typeof source?.items === "function";

  useEffect(() => {
    if (!token || !source || !sourceIsAsync) return;
    const controller = new AbortController();
    const key = tokenKey(token.trigger, token.query);
    let cancelled = false;
    setAsyncState({ key, items: [], loading: true });
    Promise.resolve()
      .then(() =>
        (source.items as Exclude<ComposerMenuSource["items"], readonly ComposerMenuItem[]>)(token.query, {
          text,
          caret,
          signal: controller.signal,
        }),
      )
      .then((items) => {
        if (cancelled) return;
        setAsyncState({ key, items: Array.isArray(items) ? [...items] : [], loading: false });
      })
      .catch(() => {
        if (cancelled) return;
        setAsyncState({ key, items: [], loading: false });
      });
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [token, source, sourceIsAsync, text, caret]);

  const loading = sourceIsAsync && (asyncState.key !== asyncKey || asyncState.loading);
  const rawItems = useMemo(() => {
    if (!token || !source) return [];
    if (typeof source.items === "function") {
      if (asyncState.key !== asyncKey) return [];
      return asyncState.items;
    }
    return source.items;
  }, [token, source, asyncState.key, asyncState.items, asyncKey]);

  const sections = useMemo(() => {
    if (!token || !source) return [];
    const filtered = filterMenuItems(rawItems, token.query, source);
    return buildMenuSections(filtered, defaultSectionLabel ?? "建议");
  }, [token, source, rawItems, defaultSectionLabel]);

  const flatItems = useMemo(() => sections.flatMap((section) => section.items), [sections]);

  useEffect(() => {
    setHighlightState((current) => clampHighlight(current, flatItems.length));
  }, [flatItems.length]);

  const currentDismissKey = token ? `${token.start}\u0000${token.trigger}` : "";
  const open = Boolean(token && source && dismissedKey !== currentDismissKey);

  const dismiss = useCallback(() => {
    if (token) setDismissedKey(`${token.start}\u0000${token.trigger}`);
  }, [token]);

  const pick = useCallback(
    (item: ComposerMenuItem) => {
      if (!token) return;
      const handled = onPick?.(item, token);
      if (handled !== true) {
        const completed = applyCompletion(text, token, item.label ?? item.title);
        onTextChange(completed.text, completed.caret);
      }
      setDismissedKey("");
      setHighlightState(0);
    },
    [token, onPick, text, onTextChange],
  );

  const setHighlight = useCallback(
    (index: number) => {
      setHighlightState(clampHighlight(index, flatItems.length));
    },
    [flatItems.length],
  );

  const handleKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLElement>): boolean => {
      const native = event.nativeEvent as { isComposing?: boolean; keyCode?: number } | undefined;
      if (event.key === "Process" || native?.isComposing || native?.keyCode === 229) return false;
      if (!open) return false;
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setHighlightState((current) => moveHighlight(current, flatItems.length, 1));
        return true;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setHighlightState((current) => moveHighlight(current, flatItems.length, -1));
        return true;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        dismiss();
        return true;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (loading) {
          event.preventDefault();
          return true;
        }
        if (flatItems.length === 0) return false;
        event.preventDefault();
        const index = clampHighlight(highlight, flatItems.length);
        const item = flatItems[index];
        if (item) pick(item);
        return true;
      }
      return false;
    },
    [open, flatItems, loading, highlight, pick, dismiss],
  );

  return {
    open,
    token,
    query: token?.query ?? "",
    sections,
    flatItems,
    highlight,
    loading,
    setHighlight,
    pick,
    dismiss,
    handleKeyDown,
  };
}