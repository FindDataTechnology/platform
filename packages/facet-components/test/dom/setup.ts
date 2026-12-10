import { cleanup } from "@testing-library/react";
import { afterEach, vi } from "vitest";

/**
 * Node >= 22 exposes a `localStorage` getter on the global object that returns
 * `undefined` unless the process was started with `--localstorage-file`. Vitest
 * populates jsdom onto that same global and skips keys that already exist, so
 * `window.localStorage` stays undefined and jsdom's own Storage is lost. Pin a
 * plain in-memory Storage whenever that happens (Node 22/24/26 all hit it).
 */
if (typeof window.localStorage === "undefined") {
  class MemoryStorage implements Storage {
    private entries = new Map<string, string>();

    get length(): number {
      return this.entries.size;
    }

    clear(): void {
      this.entries.clear();
    }

    getItem(key: string): string | null {
      return this.entries.has(key) ? this.entries.get(key)! : null;
    }

    key(index: number): string | null {
      return [...this.entries.keys()][index] ?? null;
    }

    removeItem(key: string): void {
      this.entries.delete(key);
    }

    setItem(key: string, value: string): void {
      this.entries.set(String(key), String(value));
    }
  }

  Object.defineProperty(window, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
  });
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.history.replaceState(null, "", "/");
});

/** jsdom has no matchMedia; `useMediaQuery` must be able to subscribe. */
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => {
    const listeners = new Set<(event: MediaQueryListEvent) => void>();
    const mql = {
      matches: query.includes("min-width") ? true : false,
      media: query,
      onchange: null,
      addEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.add(listener);
      },
      removeEventListener: (_: string, listener: (event: MediaQueryListEvent) => void) => {
        listeners.delete(listener);
      },
      addListener: (listener: (event: MediaQueryListEvent) => void) => listeners.add(listener),
      removeListener: (listener: (event: MediaQueryListEvent) => void) => listeners.delete(listener),
      dispatchEvent: () => true,
    };
    return mql as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
}

/** jsdom lacks ResizeObserver; tables observe their scroll frame. */
if (!("ResizeObserver" in window)) {
  class MockResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  (window as unknown as { ResizeObserver: unknown }).ResizeObserver = MockResizeObserver;
}

/** Deterministic timers for debounced filters. */
export const flush = async (): Promise<void> => {
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
};

export { vi };
