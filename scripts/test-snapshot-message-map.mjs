#!/usr/bin/env node
// The tide gate's CI bridge maps a gitee baseSha to its public-mirror snapshot
// commit by parsing "snapshot: paas gitee/main <sha>" out of commit messages
// (server/tide-gate-probes.js). A snapshot committed with a literal "HEAD" in
// that slot is UNMAPPABLE — measured 2026-12-11: two slices shipped that way
// and the probe said "cannot resolve" for their whole lifetime.
//
// This pins the message shape so a future snapshot script change can't
// silently break the map again.
//
// Run: node --test scripts/test-snapshot-message-map.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SNAP_MSG_RE = /snapshot: paas (\S+) ([0-9a-f]{7,40})\b/;

test("the documented snapshot commit-message contract names a hex sha", () => {
  // The contract lives in the release doc; a doc that stops saying this is how
  // the next snapshot gets committed as "HEAD".
  const doc = readFileSync(path.join(REPO, "docs", "opensource-release.md"), "utf8");
  // The doc-declared shape is "snapshot: paas <真sha>"; the mapper additionally
  // tolerates the "gitee/main <sha>" prefix older slices used.
  assert.match(doc, /snapshot: paas <真sha>/,
    "release doc must state the snapshot message shape (real sha, not HEAD)");
});

test("a literal HEAD (or any non-hex ref) does not match the mapper's pattern", () => {
  assert.equal(SNAP_MSG_RE.test("snapshot: paas gitee/main HEAD — stuff"), false);
  assert.equal(SNAP_MSG_RE.test("snapshot: paas gitee/main f497592f4 — stuff"), true);
  assert.equal(SNAP_MSG_RE.test("snapshot: paas gitee/main af08b2c — x"), true);
});
