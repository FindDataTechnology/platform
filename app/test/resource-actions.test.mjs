// Resource row actions (openspec: wire-app-resource-actions).
//
// Two contracts are pinned here:
//   - the availability rules — return-to-session is disabled (never a wrong
//     jump) when the source session is absent or already gone;
//   - the list patches — the row leaves / takes the server's shape ONLY after
//     the server confirmed, and the total follows the delete alone.
//
// The last test is the anti-fake guard: swapping a core endpoint for a local
// fake delete (filtering state without the server) must go red.

import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  afterResourceDelete,
  afterResourceRename,
  normalizeRenameTitle,
  resourceActions,
  returnableSessionId,
  sessionIdSet,
} from "../src/lib/resource-actions.ts";

const row = (id, sessionId = null, title = id) => ({ id, title, sessionId });

const live = (...ids) => new Set(ids);

// ── availability ──────────────────────────────────────────────────────────────

test("return-to-session is available when the source session is still live", () => {
  const r = row("r1", "s1");
  assert.equal(returnableSessionId(r, live("s1")), "s1");
  assert.deepEqual(resourceActions(r, live("s1")), [
    { id: "open_session", enabled: true, reason: null },
    { id: "rename", enabled: true, reason: null },
    { id: "delete", enabled: true, reason: null },
  ]);
});

test("return-to-session is disabled when the resource has no source", () => {
  const actions = resourceActions(row("r1", null), live("s1"));
  assert.equal(returnableSessionId(row("r1", null), live("s1")), null);
  assert.deepEqual(actions[0], { id: "open_session", enabled: false, reason: "no_session" });
  // the other two are independent of provenance
  assert.equal(actions[1].enabled, true);
  assert.equal(actions[2].enabled, true);
});

test("return-to-session is disabled (reason session_gone) when the source left the store", () => {
  const r = row("r1", "s-deleted");
  assert.equal(returnableSessionId(r, live("s1")), null);
  assert.deepEqual(resourceActions(r, live("s1"))[0], {
    id: "open_session",
    enabled: false,
    reason: "session_gone",
  });
});

test("a row without an id cannot be renamed or deleted", () => {
  const actions = resourceActions(row(""), live());
  assert.deepEqual(actions.map((a) => [a.id, a.enabled]), [
    ["open_session", false],
    ["rename", false],
    ["delete", false],
  ]);
  assert.equal(actions[1].reason, "missing_id");
  assert.equal(actions[2].reason, "missing_id");
});

test("sessionIdSet reads the chat store's sessions", () => {
  assert.deepEqual([...sessionIdSet([{ id: "a" }, { id: "b" }])], ["a", "b"]);
  assert.equal(sessionIdSet([]).size, 0);
});

// ── rename input ─────────────────────────────────────────────────────────────

test("rename refuses blank input and an unchanged title", () => {
  assert.equal(normalizeRenameTitle("", "old"), null);
  assert.equal(normalizeRenameTitle("   ", "old"), null);
  assert.equal(normalizeRenameTitle(" old ", "old"), null);
});

test("rename trims the accepted title", () => {
  assert.equal(normalizeRenameTitle("  新名字  ", "old"), "新名字");
});

// ── delete patch ─────────────────────────────────────────────────────────────

test("a confirmed delete removes the row and decrements the total", () => {
  const page = { items: [row("a"), row("b"), row("c")], total: 3 };
  const next = afterResourceDelete(page, "b");
  assert.deepEqual(next.items.map((r) => r.id), ["a", "c"]);
  assert.equal(next.total, 2);
  // the previous page is untouched (state updates stay immutable)
  assert.equal(page.items.length, 3);
  assert.equal(page.total, 3);
});

test("a delete for an id not in the page is a no-op (no invented decrement)", () => {
  const page = { items: [row("a")], total: 9 };
  const next = afterResourceDelete(page, "ghost");
  assert.equal(next, page);
});

test("the total never goes below zero", () => {
  assert.equal(afterResourceDelete({ items: [row("a")], total: 0 }, "a").total, 0);
  assert.equal(afterResourceDelete({ items: [row("a")], total: 1 }, "a").total, 0);
});

// ── rename patch ─────────────────────────────────────────────────────────────

test("a confirmed rename writes the server's row back in place and keeps the total", () => {
  const page = { items: [row("a", null, "A"), row("b", null, "B")], total: 7 };
  const updated = { ...row("b", null, "B 改名"), updatedAt: "2026-12-09T00:00:00Z" };
  const next = afterResourceRename(page, updated);
  assert.deepEqual(next.items.map((r) => r.id), ["a", "b"]);
  assert.equal(next.items[1].title, "B 改名");
  assert.equal(next.items[1].updatedAt, "2026-12-09T00:00:00Z");
  assert.equal(next.total, 7);
  assert.equal(page.items[1].title, "B");
});

test("a rename for an id not in the page is a no-op", () => {
  const page = { items: [row("a")], total: 1 };
  assert.equal(afterResourceRename(page, row("ghost", null, "X")), page);
});

// ── anti-fake guard: mutations go through the shared core endpoints ─────────

test("the screen calls the shared core rename/delete endpoints (not a local fake)", () => {
  const src = readFileSync(
    fileURLToPath(new URL("../src/app/(tabs)/resources.tsx", import.meta.url)),
    "utf8",
  );
  // The endpoints come in as one @platform/core import...
  assert.match(src, /from "@platform\/core"/, "resources.tsx must import from @platform/core");
  assert.match(src, /await renameResource\(/, "rename must await the core endpoint");
  assert.match(src, /await deleteResource\(/, "delete must await the core endpoint");
  // ...and the list is patched from the server's answer, never locally filtered
  // by a fake delete before the request resolves.
  assert.ok(
    !/setPage\(\(prev\) => (prev \? )?\{\s*\.\.\.prev,\s*items:\s*prev\.items\.filter/.test(src),
    "a local fake delete (filtering state without the server) must not exist",
  );
});
