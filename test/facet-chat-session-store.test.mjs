// tide-chat-session-continuity 1.3 — the chat session store is global and
// keyed by the normalized workdir; migration must not lose a session id, and a
// session opened in a worktree must leave no state file behind.
//   node --test test/facet-chat-session-store.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  LEGACY_SESSION_FILE,
  chatSessionsStorePath,
  lookupChatSessionId,
  normalizeWorkdir,
  persistChatSessionId,
  readChatSessionsStore,
  resolveChatSessionId,
} from "../facet/chat-sessions.js";

function sandbox(t) {
  const home = mkdtempSync(path.join(os.tmpdir(), "facet-store-home-"));
  const work = mkdtempSync(path.join(os.tmpdir(), "facet-store-work-"));
  t.after(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(work, { recursive: true, force: true });
  });
  return { home, work };
}

const legacyPath = (work) => path.join(work, LEGACY_SESSION_FILE);

test("store lives once per user under ~/.facet, not in the workdir", (t) => {
  const { home } = sandbox(t);
  assert.equal(chatSessionsStorePath(home), path.join(home, ".facet", "chat-sessions.json"));
});

test("persist + --resume last round-trips through the global store", (t) => {
  const { home, work } = sandbox(t);
  assert.equal(persistChatSessionId(work, "sid-1", { home }), true);
  assert.equal(resolveChatSessionId(work, "last", { home }), "sid-1");
  // An explicit id is returned verbatim (never looked up).
  assert.equal(resolveChatSessionId(work, "sid-explicit", { home }), "sid-explicit");
  // No record → null, the caller's "start fresh" signal.
  assert.equal(resolveChatSessionId(path.join(work, "other"), "last", { home }), null);
});

test("the same workdir spelled differently hits one entry (dot segments, symlink)", (t) => {
  const { home, work } = sandbox(t);
  const sub = path.join(work, "repo");
  mkdirSync(sub, { recursive: true });
  persistChatSessionId(sub, "sid-real", { home });

  assert.equal(resolveChatSessionId(path.join(work, "repo", "."), "last", { home }), "sid-real");
  assert.equal(resolveChatSessionId(path.join(work, "repo", "sub", ".."), "last", { home }), "sid-real");

  // A symlinked spelling collapses through realpath to the same key.
  const link = path.join(work, "link");
  try {
    symlinkSync(sub, link, "junction");
    assert.equal(resolveChatSessionId(link, "last", { home }), "sid-real");
    assert.equal(normalizeWorkdir(link), normalizeWorkdir(sub));
  } catch {
    // symlinks unavailable (Windows without privilege): the dot-segment cases
    // above already prove spelling normalization.
  }

  const store = readChatSessionsStore(chatSessionsStorePath(home));
  assert.deepEqual(Object.keys(store.sessions), [normalizeWorkdir(sub)]);
});

test("two worktrees keep two independent session ids", (t) => {
  const { home, work } = sandbox(t);
  const a = path.join(work, "a");
  const b = path.join(work, "b");
  mkdirSync(a, { recursive: true });
  mkdirSync(b, { recursive: true });
  persistChatSessionId(a, "sid-a", { home });
  persistChatSessionId(b, "sid-b", { home });
  assert.equal(resolveChatSessionId(a, "last", { home }), "sid-a");
  assert.equal(resolveChatSessionId(b, "last", { home }), "sid-b");
});

test("persist never creates a state file inside the worktree", (t) => {
  const { home, work } = sandbox(t);
  persistChatSessionId(work, "sid-clean", { home });
  assert.equal(existsSync(legacyPath(work)), false);
  assert.equal(resolveChatSessionId(work, "last", { home }), "sid-clean");
  assert.equal(existsSync(legacyPath(work)), false);
});

test("a legacy cwd store is migrated on first read, once, without losing the id", (t) => {
  const { home, work } = sandbox(t);
  writeFileSync(legacyPath(work), JSON.stringify({ sessionId: "sid-legacy", at: "2026-01-01T00:00:00.000Z" }));

  const first = lookupChatSessionId(work, { home });
  assert.equal(first.sessionId, "sid-legacy");
  assert.equal(first.migrated, true);

  const store = readChatSessionsStore(chatSessionsStorePath(home));
  const entry = store.sessions[normalizeWorkdir(work)];
  assert.equal(entry.sessionId, "sid-legacy");
  assert.equal(entry.migratedFrom, LEGACY_SESSION_FILE);
  // Design D4: the old file is left alone (a user may have edited it).
  assert.equal(existsSync(legacyPath(work)), true);

  // After migration the global store alone answers, even with the old file
  // gone — the worktree is no longer load-bearing.
  unlinkSync(legacyPath(work));
  const second = lookupChatSessionId(work, { home });
  assert.equal(second.sessionId, "sid-legacy");
  assert.equal(second.migrated, false);
});

test("migration is idempotent: a second read does not rewrite the entry", (t) => {
  const { home, work } = sandbox(t);
  writeFileSync(legacyPath(work), JSON.stringify({ sessionId: "sid-legacy" }));
  lookupChatSessionId(work, { home });
  const before = readFileSync(chatSessionsStorePath(home), "utf8");
  lookupChatSessionId(work, { home });
  assert.equal(readFileSync(chatSessionsStorePath(home), "utf8"), before);
});

test("a corrupt store reads as empty and the next persist repairs it", (t) => {
  const { home, work } = sandbox(t);
  const file = chatSessionsStorePath(home);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "{ not json");
  assert.deepEqual(readChatSessionsStore(file).sessions, {});
  assert.equal(resolveChatSessionId(work, "last", { home }), null);
  persistChatSessionId(work, "sid-after-corrupt", { home });
  assert.equal(resolveChatSessionId(work, "last", { home }), "sid-after-corrupt");
});

test("normalizeWorkdir folds case only where the platform's FS does", () => {
  const p = path.join(os.tmpdir(), "CaseProbe", "Repo");
  const lower = p.toLowerCase();
  if (process.platform === "darwin" || process.platform === "win32") {
    assert.equal(normalizeWorkdir(p), normalizeWorkdir(lower));
  } else {
    assert.notEqual(normalizeWorkdir(p), normalizeWorkdir(lower));
  }
});
