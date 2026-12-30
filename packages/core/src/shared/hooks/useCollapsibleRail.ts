import { useCallback, useEffect, useState } from "react";
import { readRailCollapsed, writeRailCollapsed } from "../lib/rail-storage";

// A rail that can be closed (openspec: shell-space-ownership, D2).
//
// Every page-level auxiliary column — market facets, pack-detail outline,
// knowledge list, studio library — was permanently reserving width. The
// contract is deliberately one hook and not a <Rail> component: the column is
// part of each page's grid definition (`grid-cols-[16rem_1fr]`), so wrapping it
// would turn `columns`/`breakpoint` into props. The hook owns only the
// open/closed state; the page owns the layout.
//
// The key is a page slug, not a route: the market should remember one choice
// across every pack, and `pack-detail` one across every pack detail page.

function defaultStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function useCollapsibleRail(key: string): { collapsed: boolean; toggle: () => void } {
  // Lazy init so the first commit is already in the saved state (no flash) —
  // the same rule the nav rail follows.
  const [collapsed, setCollapsed] = useState<boolean>(() => readRailCollapsed(key, defaultStorage()));

  useEffect(() => {
    writeRailCollapsed(key, collapsed, defaultStorage());
  }, [key, collapsed]);

  const toggle = useCallback(() => setCollapsed((v) => !v), []);
  return { collapsed, toggle };
}
