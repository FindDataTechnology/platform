import assert from "node:assert/strict";
import { test } from "node:test";
import {
  changedKeys,
  createFilterSync,
  defaultsOf,
  filtersToSearch,
  readFilters,
  withFilter,
  type FilterSpec,
  type HistoryLike,
} from "../../src/data-hooks/filter-sync";

const SPECS: FilterSpec[] = [
  { key: "status", kind: "select", defaultValue: "all" },
  { key: "q", kind: "text" },
  { key: "created", kind: "date-range" },
];

function fakeHistory(initial = "") {
  let search = initial;
  const calls: Array<{ mode: "push" | "replace"; search: string }> = [];
  const history: HistoryLike = {
    getSearch: () => search,
    push: (next) => {
      search = next;
      calls.push({ mode: "push", search: next });
    },
    replace: (next) => {
      search = next;
      calls.push({ mode: "replace", search: next });
    },
  };
  return {
    history,
    calls,
    setSearch: (next: string) => {
      search = next;
    },
    get: () => search,
  };
}

test("defaultsOf and readFilters fall back per spec", () => {
  assert.deepEqual(defaultsOf(SPECS), { status: "all", q: undefined, created: undefined });
  assert.deepEqual(readFilters(SPECS, "?status=open&q=abc"), {
    status: "open",
    q: "abc",
    created: undefined,
  });
});

test("filtersToSearch omits defaults and preserves foreign keys", () => {
  const search = filtersToSearch(SPECS, { status: "all", q: "abc" }, "?tab=all&status=open");
  assert.equal(search, "?tab=all&q=abc");
});

test("changedKeys reports only non-default filters", () => {
  assert.deepEqual(changedKeys(SPECS, { status: "all", q: "x", created: { start: "a", end: null } }), [
    "q",
    "created",
  ]);
});

test("withFilter resets to the default when value is undefined", () => {
  assert.deepEqual(withFilter(SPECS, { status: "open" }, "status", undefined), { status: "all" });
});

test("setFilter writes the URL immediately for selects, debounced for text", () => {
  const fake = fakeHistory("");
  const timers: Array<() => void> = [];
  const store = createFilterSync(SPECS, fake.history, {
    debounceMs: 200,
    setTimer: (fn) => {
      timers.push(fn);
      return timers.length - 1;
    },
    clearTimer: (handle) => {
      timers[handle as number] = () => undefined;
    },
  });

  store.setFilter("status", "open");
  assert.equal(fake.get(), "?status=open", "select is not debounced");

  store.setFilter("q", "abc");
  assert.equal(fake.get(), "?status=open", "text waits for the debounce");
  assert.equal(timers.length, 1);
  timers[0]?.();
  assert.equal(fake.get(), "?status=open&q=abc");
});

test("flush writes a pending debounced value once", () => {
  const fake = fakeHistory("");
  let fire: (() => void) | null = null;
  const store = createFilterSync(SPECS, fake.history, {
    debounceMs: 300,
    setTimer: (fn) => {
      fire = fn;
      return 1;
    },
    clearTimer: () => {
      fire = null;
    },
  });
  store.setFilter("q", "typed");
  store.flush();
  assert.equal(fake.get(), "?q=typed");
  assert.equal(fake.calls.length, 1, "flush wrote once and cancelled the timer");
  assert.equal(fire, null);
});

test("syncFromUrl adopts the URL after a popstate (back button)", () => {
  const fake = fakeHistory("?status=open");
  const store = createFilterSync(SPECS, fake.history);
  assert.equal(store.get().status, "open");

  fake.setSearch("?status=archived&q=old");
  store.syncFromUrl();
  assert.deepEqual(store.get(), { status: "archived", q: "old", created: undefined });
});

test("clearFilters resets to defaults and rewrites the URL", () => {
  const fake = fakeHistory("?status=open&q=x&tab=all");
  const store = createFilterSync(SPECS, fake.history);
  store.clearFilters();
  assert.equal(fake.get(), "?tab=all");
  assert.deepEqual(store.get(), { status: "all", q: undefined, created: undefined });
});

test("push mode keeps history entries; replace mode does not", () => {
  const pushFake = fakeHistory("");
  createFilterSync(SPECS, pushFake.history, { syncMode: "push" }).setFilter("status", "x");
  assert.equal(pushFake.calls[0]?.mode, "push");

  const replaceFake = fakeHistory("");
  createFilterSync(SPECS, replaceFake.history, { syncMode: "replace" }).setFilter("status", "x");
  assert.equal(replaceFake.calls[0]?.mode, "replace");
});

test("date range filters round-trip through setFilters", () => {
  const fake = fakeHistory("");
  const store = createFilterSync(SPECS, fake.history);
  store.setFilters({ created: { start: "2026-12-01T00:00:00.000Z", end: null } });
  assert.equal(fake.get(), "?created.start=2026-12-01T00%3A00%3A00.000Z");
  assert.deepEqual(store.get().created, { start: "2026-12-01T00:00:00.000Z", end: null });
});
