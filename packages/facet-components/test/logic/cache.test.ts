import assert from "node:assert/strict";
import { test } from "node:test";
import {
  createResourceCache,
  listInsert,
  listPatch,
  listRemove,
  stableKey,
} from "../../src/data-hooks/cache";

function harness(options: { staleTime?: number; retryDelays?: readonly number[] } = {}) {
  let clock = 1_000;
  const sleeps: number[] = [];
  const cache = createResourceCache({
    now: () => clock,
    sleep: async (ms) => {
      sleeps.push(ms);
      clock += ms;
    },
    staleTime: options.staleTime ?? 30_000,
    retryDelays: options.retryDelays ?? [1_000, 2_000, 4_000],
  });
  return {
    cache,
    sleeps,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

test("stableKey is order-sensitive on arrays and stable on strings", () => {
  assert.equal(stableKey("keys"), "keys");
  assert.equal(stableKey(["keys", 1]), '["keys",1]');
  assert.notEqual(stableKey(["a", "b"]), stableKey(["b", "a"]));
});

test("two loads with the same key dedupe into one request", async () => {
  const { cache } = harness();
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return ["row"];
  };
  const [first, second] = await Promise.all([
    cache.load("k", fetcher),
    cache.load("k", fetcher),
  ]);
  assert.equal(calls, 1);
  assert.deepEqual(first, ["row"]);
  assert.deepEqual(second, ["row"]);
  assert.equal(cache.get<string[]>("k").status, "success");
  assert.equal(cache.get("k").fetching, false);
});

test("fresh cache hits do not refetch; stale hits revalidate in the background", async () => {
  const { cache, advance } = harness({ staleTime: 1_000 });
  let calls = 0;
  const fetcher = async () => {
    calls += 1;
    return calls;
  };
  assert.equal(await cache.load("k", fetcher), 1);

  advance(500);
  assert.equal(await cache.load("k", fetcher), 1);
  assert.equal(calls, 1);

  advance(2_000);
  assert.equal(await cache.load("k", fetcher), 1, "stale hit still paints cached data");
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(calls, 2, "stale hit triggered one background request");
  assert.equal(cache.get<number>("k").data, 2);
});

test("a failing fetch retries on 1s/2s/4s and then surfaces the error", async () => {
  const { cache, sleeps } = harness({ retryDelays: [1_000, 2_000, 4_000] });
  let calls = 0;
  const error = new Error("boom");
  const fetcher = async () => {
    calls += 1;
    if (calls < 3) throw error;
    return "ok";
  };
  assert.equal(await cache.load("k", fetcher), "ok");
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [1_000, 2_000]);
});

test("retry exhaustion records the error and rejects", async () => {
  const { cache, sleeps } = harness({ retryDelays: [10, 20] });
  const fetcher = async () => {
    throw new Error("nope");
  };
  await assert.rejects(() => cache.load("k", fetcher), /nope/);
  assert.deepEqual(sleeps, [10, 20]);
  const snapshot = cache.get("k");
  assert.equal(snapshot.status, "error");
  assert.equal(snapshot.fetching, false);
  assert.match(String(snapshot.error), /nope/);
});

test("refetch clears a previous error and reports fetching", async () => {
  const { cache } = harness();
  cache.fail("k", new Error("old"));
  let observed = false;
  const unsubscribe = cache.subscribe("k", () => {
    if (cache.get("k").fetching) observed = true;
  });
  await cache.refetch("k", async () => 42);
  unsubscribe();
  assert.equal(observed, true);
  assert.deepEqual(cache.get("k"), {
    data: 42,
    error: null,
    status: "success",
    updatedAt: 1_000,
    fetching: false,
  });
});

test("optimistic list helpers keep order and ignore unknown ids", () => {
  const rows = [{ id: "1", name: "a" }, { id: "2", name: "b" }];
  assert.deepEqual(listInsert(rows, { id: "0", name: "new" }).map((row) => row.id), ["0", "1", "2"]);
  assert.deepEqual(listPatch(rows, "2", { name: "B" }, (row) => row.id), [
    { id: "1", name: "a" },
    { id: "2", name: "B" },
  ]);
  assert.deepEqual(listPatch(rows, "9", { name: "x" }, (row) => row.id), rows);
  assert.deepEqual(listRemove(rows, "1", (row) => row.id), [{ id: "2", name: "b" }]);
});

test("patchData writes a new snapshot and notifies subscribers", () => {
  const { cache } = harness();
  let notifications = 0;
  cache.subscribe("k", () => {
    notifications += 1;
  });
  cache.setData("k", [{ id: "1", done: false }]);
  cache.patchData<Array<{ id: string; done: boolean }>>("k", (current) =>
    (current ?? []).map((row) => ({ ...row, done: true }))
  );
  assert.equal(notifications, 2);
  assert.deepEqual(cache.get("k").data, [{ id: "1", done: true }]);
});

test("reset and clear drop entries", () => {
  const { cache } = harness();
  cache.setData("a", 1);
  cache.setData("b", 2);
  assert.equal(cache.size(), 2);
  cache.reset("a");
  assert.equal(cache.get("a").status, "idle");
  cache.clear();
  assert.equal(cache.size(), 0);
});
