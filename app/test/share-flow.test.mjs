// Share flow contract (openspec: wire-app-session-sharing, tasks 3.1/3.2):
// creation records a row and hands over an absolute url only after the server
// confirmed; revoke removes only after the DELETE confirmed; any failure is
// reported as an error and leaves the previous list untouched.

import test from "node:test";
import assert from "node:assert/strict";
import {
  absoluteShareUrl,
  createShareFlow,
  EMPTY_SHARE_STATE,
  reduceShares,
} from "../src/lib/share-flow.ts";

const share = (token, createdAt = 1, title = "Report") => ({
  token,
  sessionId: `s-${token}`,
  title,
  createdAt,
});

// --- reducer: list-merge + revoke state -------------------------------------

test("loaded adopts the server set, dedupes tokens and keeps server order", () => {
  const state = reduceShares(
    { shares: [share("stale", 1), share("dup-old", 2)], pending: ["gone-token", "dup-old"] },
    { type: "loaded", shares: [share("dup-old", 5), share("fresh", 6), share("dup-old", 7, "second copy")] },
  );
  assert.deepEqual(
    state.shares?.map((s) => s.token),
    ["dup-old", "fresh"],
    "server rows win, duplicates collapse, vanished rows drop",
  );
  assert.equal(state.shares?.[0].title, "Report", "first occurrence keeps its fields");
  assert.deepEqual(state.pending, ["dup-old"], "a pending revoke survives only while still listed");
});

test("loadFailed keeps the last good list (offline is not a wipe) but marks it stale", () => {
  const before = { shares: [share("a")], pending: ["a"], failed: false };
  assert.deepEqual(reduceShares(before, { type: "loadFailed" }), { ...before, failed: true });
});

test("created prepends the confirmed row and never double-lists a token", () => {
  const before = { shares: [share("a", 1), share("b", 2)], pending: [] };
  const after = reduceShares(before, { type: "created", share: share("b", 9, "fresh title") });
  assert.deepEqual(after.shares?.map((s) => s.token), ["b", "a"], "newest first, same token deduped");
  assert.equal(after.shares?.[0].title, "fresh title");
  assert.deepEqual(after.pending, []);
});

test("created seeds a list when shares were never loaded", () => {
  const after = reduceShares(EMPTY_SHARE_STATE, { type: "created", share: share("a") });
  assert.deepEqual(after.shares?.map((s) => s.token), ["a"]);
});

test("revokeStarted marks pending but does NOT remove the row (no optimism)", () => {
  const before = { shares: [share("a"), share("b")], pending: [] };
  const after = reduceShares(before, { type: "revokeStarted", token: "a" });
  assert.deepEqual(after.shares?.map((s) => s.token), ["a", "b"], "row stays until the server answers");
  assert.deepEqual(after.pending, ["a"]);
  assert.strictEqual(reduceShares(after, { type: "revokeStarted", token: "a" }), after, "duplicate start is a no-op");
});

test("revokeConfirmed removes exactly that row and clears its marker", () => {
  const before = { shares: [share("a"), share("b")], pending: ["a", "b"] };
  const after = reduceShares(before, { type: "revokeConfirmed", token: "a" });
  assert.deepEqual(after.shares?.map((s) => s.token), ["b"]);
  assert.deepEqual(after.pending, ["b"], "other in-flight revokes keep their marker");
});

test("revokeFailed keeps the row and clears the marker", () => {
  const before = { shares: [share("a"), share("b")], pending: ["a"] };
  const after = reduceShares(before, { type: "revokeFailed", token: "a" });
  assert.deepEqual(after.shares?.map((s) => s.token), ["a", "b"]);
  assert.deepEqual(after.pending, []);
});

// --- absolute url -----------------------------------------------------------

test("share urls resolve against the paired instance", () => {
  assert.equal(absoluteShareUrl("/share/tok", "https://fd.example.com"), "https://fd.example.com/share/tok");
  assert.equal(absoluteShareUrl("share/tok", "https://fd.example.com/"), "https://fd.example.com/share/tok");
  assert.equal(absoluteShareUrl("https://other.example/share/tok", "https://fd.example.com"), "https://other.example/share/tok");
  // No paired origin: keep the raw token path rather than invent an origin.
  assert.equal(absoluteShareUrl("/share/tok", null), "/share/tok");
  assert.equal(absoluteShareUrl("/share/tok", ""), "/share/tok");
});

// --- flow: create / refresh / revoke ----------------------------------------

function harness(overrides = {}) {
  let state = { shares: [], pending: [], failed: false };
  const calls = [];
  const notes = [];
  const copied = [];
  const api = {
    createShare: async (id) => {
      calls.push(["create", id]);
      return { token: "tok-new", url: "/share/tok-new" };
    },
    listShares: async () => {
      calls.push(["list"]);
      return [share("tok-a", 2), share("tok-b", 1)];
    },
    revokeShare: async (token) => {
      calls.push(["revoke", token]);
    },
    ...(overrides.api ?? {}),
  };
  const flow = createShareFlow({
    api,
    origin: () => overrides.origin ?? "https://inst.example.com",
    copyLink: async (url) => {
      copied.push(url);
      if (overrides.copyFails) throw new Error("clipboard denied");
    },
    messages: {
      copied: (url) => `copied ${url}`,
      createFailed: (reason) => `create-failed ${reason}`,
      copyFailed: (url) => `copy-failed ${url}`,
      loadFailed: (reason) => `load-failed ${reason}`,
      revoked: () => "revoked",
      revokeFailed: (reason) => `revoke-failed ${reason}`,
    },
    notify: (message, tone) => notes.push({ message, tone }),
    dispatch: (event) => {
      state = reduceShares(state, event);
    },
    now: () => 1234,
  });
  return { flow, calls, notes, copied, getState: () => state, setState: (next) => (state = next) };
}

test("share calls createShare with the session id, copies the absolute url, records the row", async () => {
  const h = harness();
  const ok = await h.flow.share({ id: "sess-1", title: "Weekly report" });
  assert.equal(ok, true);
  assert.deepEqual(h.calls, [["create", "sess-1"]]);
  assert.deepEqual(h.copied, ["https://inst.example.com/share/tok-new"]);
  assert.deepEqual(h.getState().shares, [
    { token: "tok-new", sessionId: "sess-1", title: "Weekly report", createdAt: 1234 },
  ]);
  assert.deepEqual(h.notes, [{ message: "copied https://inst.example.com/share/tok-new", tone: "ok" }]);
});

test("create failure is honest: no row, no clipboard write, error toast", async () => {
  const h = harness({
    api: {
      createShare: async () => {
        throw new Error("HTTP 504");
      },
    },
  });
  const ok = await h.flow.share({ id: "sess-1" });
  assert.equal(ok, false);
  assert.deepEqual(h.getState(), { shares: [], pending: [], failed: false }, "no phantom row");
  assert.deepEqual(h.copied, [], "the user gets no link because none exists");
  assert.deepEqual(h.notes, [{ message: "create-failed HTTP 504", tone: "error" }]);
});

test("clipboard failure still records the confirmed share and reports the url", async () => {
  const h = harness({ copyFails: true });
  assert.equal(await h.flow.share({ id: "sess-1", title: "T" }), true);
  assert.deepEqual(h.getState().shares?.map((s) => s.token), ["tok-new"], "the token exists server-side");
  assert.deepEqual(h.notes, [{ message: "copy-failed https://inst.example.com/share/tok-new", tone: "error" }]);
});

test("refresh adopts the server list", async () => {
  const h = harness();
  h.setState({ shares: null, pending: [], failed: true });
  await h.flow.refresh();
  assert.deepEqual(h.getState().shares?.map((s) => s.token), ["tok-a", "tok-b"]);
  assert.equal(h.getState().failed, false, "a successful fetch clears the stale marker");
  assert.deepEqual(h.notes, []);
});

test("refresh failure keeps the previous list and reports (unless quiet)", async () => {
  const h = harness({
    api: {
      listShares: async () => {
        throw new Error("offline");
      },
    },
  });
  h.setState({ shares: [share("old", 1)], pending: [], failed: false });
  await h.flow.refresh(true);
  assert.deepEqual(h.getState().shares?.map((s) => s.token), ["old"], "offline keeps the last good list");
  assert.equal(h.getState().failed, true, "the list is marked stale, not wiped");
  assert.deepEqual(h.notes, [], "quiet refresh stays quiet");
  await h.flow.refresh();
  assert.deepEqual(h.notes, [{ message: "load-failed offline", tone: "error" }]);
});

test("revoke success calls revokeShare then removes the row", async () => {
  const h = harness();
  h.setState({ shares: [share("tok-a", 2), share("tok-b", 1)], pending: [], failed: false });
  await h.flow.revoke("tok-a");
  assert.deepEqual(h.calls, [["revoke", "tok-a"]]);
  assert.deepEqual(h.getState().shares?.map((s) => s.token), ["tok-b"]);
  assert.deepEqual(h.getState().pending, []);
  assert.deepEqual(h.notes, [{ message: "revoked", tone: "ok" }]);
});

test("revoke failure keeps the row, clears the pending marker, reports the error", async () => {
  const h = harness({
    api: {
      revokeShare: async () => {
        throw new Error("HTTP 404");
      },
    },
  });
  h.setState({ shares: [share("tok-a", 2)], pending: [], failed: false });
  await h.flow.revoke("tok-a");
  assert.deepEqual(h.getState().shares?.map((s) => s.token), ["tok-a"], "failed revoke must not disappear");
  assert.deepEqual(h.getState().pending, []);
  assert.deepEqual(h.notes, [{ message: "revoke-failed HTTP 404", tone: "error" }]);
});
