// Session runtime unit tests (task 3.1): the token refresher's contract —
// one silent exchange on auth failure (deduped across concurrent callers),
// rebind routes to the pairing screen, a network-blip refresh neither blocks
// nor routes.

import test from "node:test";
import assert from "node:assert/strict";
import { createTokenRefresher, refreshThenReconnect } from "../src/lib/token-refresh.ts";
import { retryOnceAfter401 } from "../src/lib/auth-retry.ts";

function harness(behavior) {
  const calls = [];
  const setTokens = [];
  const rebinds = [];
  const refresher = createTokenRefresher({
    silentLogin: async () => {
      calls.push(calls.length);
      const r = await behavior(calls.length);
      return r;
    },
    setToken: (t) => setTokens.push(t),
    onRebind: () => rebinds.push(true),
  });
  return { refresher, calls, setTokens, rebinds };
}

test("refresh: success stores the new token exactly once for concurrent callers", async () => {
  const { refresher, calls, setTokens } = harness(async () => {
    await new Promise((r) => setTimeout(r, 20));
    return { ok: true, token: "t-new" };
  });
  const [a, b] = await Promise.all([refresher.refreshOnce(), refresher.refreshOnce()]);
  assert.deepEqual([a, b], [{ ok: true, rebind: false }, { ok: true, rebind: false }]);
  assert.equal(calls.length, 1, "concurrent callers share ONE exchange");
  assert.deepEqual(setTokens, ["t-new"]);
});

test("refresh: rebind routes to pairing exactly once; ok stays false", async () => {
  const { refresher, rebinds } = harness(async () => ({ ok: false, rebind: true }));
  const r = await refresher.refreshOnce();
  assert.deepEqual(r, { ok: false, rebind: true });
  assert.equal(rebinds.length, 1);
});

test("refresh: a non-rebind failure is a blip — no token write, no routing", async () => {
  const { refresher, setTokens, rebinds } = harness(async () => {
    throw new Error("network down");
  });
  const r = await refresher.refreshOnce();
  assert.deepEqual(r, { ok: false, rebind: false });
  assert.equal(setTokens.length, 0);
  assert.equal(rebinds.length, 0);
});

test("refresh: after settling, a NEW refresh runs again (not latched)", async () => {
  const { refresher, calls } = harness(async () => ({ ok: true, token: `t-${calls.length}` }));
  await refresher.refreshOnce();
  await refresher.refreshOnce();
  assert.equal(calls.length, 2, "the single-flight slot is released after settle");
});

test("reconnect: mints a token first, redials only after a WINNING refresh", async () => {
  let refreshed = 0;
  let redials = 0;
  await refreshThenReconnect(
    async () => {
      refreshed += 1;
      return { ok: true, rebind: false };
    },
    () => {
      redials += 1;
    },
  );
  assert.deepEqual([refreshed, redials], [1, 1], "refresh happens BEFORE the redial");
});

test("reconnect: a failed non-rebind refresh does NOT redial (blip, no bounce)", async () => {
  let redials = 0;
  await refreshThenReconnect(
    async () => ({ ok: false, rebind: false }),
    () => {
      redials += 1;
    },
  );
  assert.equal(redials, 0);
});

test("reconnect: a rebind refresh does NOT redial (the refresher already routed /pair)", async () => {
  let redials = 0;
  await refreshThenReconnect(
    async () => ({ ok: false, rebind: true }),
    () => {
      redials += 1;
    },
  );
  assert.equal(redials, 0);
});

test("http: a non-401 response is returned without refreshing", async () => {
  const sent = [];
  const refreshed = [];
  const res = await retryOnceAfter401(
    async () => {
      sent.push(sent.length);
      return { status: 200 };
    },
    async () => {
      refreshed.push(true);
      return { ok: true };
    },
  );
  assert.deepEqual([res.status, sent.length, refreshed.length], [200, 1, 0]);
});

test("http: 401 → one refresh → the request replays exactly once", async () => {
  const statuses = [401, 200];
  let sent = 0;
  let refreshed = 0;
  const res = await retryOnceAfter401(
    async () => ({ status: statuses[sent++] }),
    async () => {
      refreshed += 1;
      return { ok: true };
    },
  );
  assert.deepEqual([res.status, sent, refreshed], [200, 2, 1]);
});

test("http: a failed refresh leaves the 401 surfaced, no replay", async () => {
  let sent = 0;
  const res = await retryOnceAfter401(
    async () => {
      sent += 1;
      return { status: 401 };
    },
    async () => ({ ok: false }),
  );
  assert.deepEqual([res.status, sent], [401, 1]);
});

test("http: a second 401 is NOT retried again (exactly one retry)", async () => {
  let sent = 0;
  const res = await retryOnceAfter401(
    async () => {
      sent += 1;
      return { status: 401 };
    },
    async () => ({ ok: true }),
  );
  assert.deepEqual([res.status, sent], [401, 2]);
});
