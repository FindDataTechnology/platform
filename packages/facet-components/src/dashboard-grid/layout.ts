/**
 * Grid arithmetic and layout persistence.
 *
 * Breakpoints match the spec (1 / 2 / 3 / 4 columns). Reordering is expressed as
 * "move id before id" rather than index shuffling, because a drop target is a
 * widget, not a slot, and drag state must not be trusted to be index-accurate.
 */

export interface LayoutItem {
  id: string;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

/** 1 col < 640px, 2 col 640–1024, 3 col 1024–1440, 4 col ≥ 1440. */
export function gridColumnsFor(width: number): number {
  if (!Number.isFinite(width) || width <= 0) return 1;
  if (width < 640) return 1;
  if (width < 1024) return 2;
  if (width < 1440) return 3;
  return 4;
}

export function normalizeSpan(value: unknown, fallback = 1, max = 4): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(Math.max(1, Math.trunc(numeric)), max);
}

/** Move a widget to an index; out-of-range indices are a no-op. */
export function moveWidget<T extends LayoutItem>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length || to < 0 || to >= next.length || from === to) return next;
  const [moved] = next.splice(from, 1);
  next.splice(to, 0, moved as T);
  return next;
}

/** Drop `dragId` onto `overId`: the dragged widget takes the target's slot. */
export function reorderById<T extends LayoutItem>(
  items: readonly T[],
  dragId: string,
  overId: string
): T[] {
  if (dragId === overId) return [...items];
  const from = items.findIndex((item) => item.id === dragId);
  const to = items.findIndex((item) => item.id === overId);
  if (from < 0 || to < 0) return [...items];
  return moveWidget(items, from, to);
}

/** Apply a persisted id order to a fresh widget list (unknown ids are dropped). */
export function applyOrder<T extends LayoutItem>(items: readonly T[], order: readonly string[]): T[] {
  if (order.length === 0) return [...items];
  const byId = new Map(items.map((item) => [item.id, item]));
  const ordered: T[] = [];
  for (const id of order) {
    const item = byId.get(id);
    if (item) {
      ordered.push(item);
      byId.delete(id);
    }
  }
  for (const item of items) if (byId.has(item.id)) ordered.push(item);
  return ordered;
}

const PREFIX = "fc-dashboard:";

export function loadOrder(storage: StorageLike | null | undefined, key: string | undefined): string[] {
  if (!storage || !key) return [];
  try {
    const raw = storage.getItem(`${PREFIX}${key}`);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === "string") : [];
  } catch {
    return [];
  }
}

export function saveOrder(storage: StorageLike | null | undefined, key: string | undefined, order: readonly string[]): void {
  if (!storage || !key) return;
  try {
    storage.setItem(`${PREFIX}${key}`, JSON.stringify(order));
  } catch {
    /* quota / private mode — layout simply does not persist */
  }
}

/** Browser storage, or `undefined` during SSR. */
export function browserStorage(): StorageLike | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}
