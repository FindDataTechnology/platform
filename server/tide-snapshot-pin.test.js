// ── Snapshot pin predicate tests (gate-snapshot-pin-discipline 2.1) ─────────
//
// Two layers, on purpose:
//
//   1. PURE arms — scripted `isAncestor` oracle. These pin the whole decision
//      table (equal/covers/base_of/unrelated/unproven) with no repo or network,
//      so they run anywhere.
//   2. REAL-DATA arms — real shas, real `git merge-base --is-ancestor` against
//      this repo's own object store. The motivating failure is reproduced here:
//      public snapshot e294591eb names base 2440f93fa, which is an ANCESTOR of
//      collection HEAD d764789bf → `base_of` → must never pass. Measured
//      2026-12-12: `--is-ancestor d764789bf 2440f93fa` rc=1, reverse rc=0.
//      If a shallow CI checkout lacks those objects the arm SKIPS with a named
//      reason instead of faking a verdict. A missing git BINARY is not such a
//      reason: it is asserted red (§2 "a resolvable git binary", §7).
//
// Run: node --test server/tide-snapshot-pin.test.js

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import * as pinApi from "./tide-snapshot-pin.js";

import {
  SNAPSHOT_RELATIONS,
  COVERING_RELATIONS,
  snapshotRelation,
  branchPointProof,
  parseSnapshotBaseFromMessage,
  ciVerdictForRelation,
  makeGitIsAncestor,
  resolveGitBinary,
} from "./tide-snapshot-pin.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Real objects from this repo (2026-12-12, the change's negative control).
const SNAPSHOT_COMMIT = "e294591eb8865fa440fa1e52aea22d117a08e4fc"; // "snapshot: paas gitee/main 2440f93fa"
const SNAPSHOT_BASE = "2440f93fa5cc45b991cf1010fdf5e7783d5c86eb"; // the tree that snapshot passed
const JUDGED_HEAD = "d764789bf2c5a49e80551b548ece85b3c5f90981"; // collection commit (newer)
const JUDGED_OLDER = "b40ebe6ff8cc5e08d37558e700b378c84b693ad3"; // ancestor of the snapshot base

// Scripted oracle: answers only for the pairs it was told about, null otherwise
// (null = "the query could not answer", never coerced to false).
function scriptedOracle(table) {
  const calls = [];
  const oracle = (ancestor, descendant) => {
    const key = `${ancestor}>${descendant}`;
    calls.push(key);
    const answer = table[key];
    return answer === undefined ? null : answer;
  };
  oracle.calls = calls;
  return oracle;
}

// The binary this machine can actually reach. Measured 2026-12-15 in this
// fleet's shell: PATH held a literal `.$PATH` (not an expansion) plus sandbox
// dirs and no /usr/bin, so bare `git` did not spawn at all. That shape was
// invisible here — hasCommit() would answer false and every real-data arm would
// SKIP while the suite still exited 0. Resolve once; section 2 asserts it.
const GIT = resolveGitBinary();

function gitText(...argv) {
  return spawnSync(GIT ?? "git", argv, { cwd: REPO, encoding: "utf8" });
}

function hasCommit(sha) {
  return gitText("cat-file", "-e", `${sha}^{commit}`).status === 0;
}

// ── 1. Pure arms: the whole decision table ─────────────────────────────────

test("relation vocabulary is exactly the five labels, covering ones are equal|covers", () => {
  assert.deepEqual(SNAPSHOT_RELATIONS, ["equal", "covers", "base_of", "unrelated", "unproven"]);
  assert.deepEqual(COVERING_RELATIONS, ["equal", "covers"]);
});

test("equal: identical sha — no oracle needed, may pass", () => {
  const r = snapshotRelation({ judgedSha: SNAPSHOT_BASE, snapshotBaseSha: SNAPSHOT_BASE });
  assert.equal(r.relation, "equal");
  assert.equal(r.ok, true);
});

test("equal: short snapshot sha vs full judged sha — oracle proves both directions", () => {
  const oracle = scriptedOracle({
    "2440f93fa>2440f93fa5cc45b991cf1010fdf5e7783d5c86eb": true,
    "2440f93fa5cc45b991cf1010fdf5e7783d5c86eb>2440f93fa": true,
  });
  const r = snapshotRelation({ judgedSha: SNAPSHOT_BASE, snapshotBaseSha: "2440f93fa", isAncestor: oracle });
  assert.equal(r.relation, "equal");
  assert.equal(r.ok, true);
});

test("covers: J is an ancestor of B — may pass", () => {
  const oracle = scriptedOracle({
    [`${JUDGED_OLDER}>${SNAPSHOT_BASE}`]: true,
    [`${SNAPSHOT_BASE}>${JUDGED_OLDER}`]: false,
  });
  const r = snapshotRelation({ judgedSha: JUDGED_OLDER, snapshotBaseSha: SNAPSHOT_BASE, isAncestor: oracle });
  assert.equal(r.relation, "covers");
  assert.equal(r.ok, true);
});

test("base_of: B is an ancestor of J (the measured 2026-12-12 shape) — must NOT pass", () => {
  const oracle = scriptedOracle({
    [`${JUDGED_HEAD}>${SNAPSHOT_BASE}`]: false,
    [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: true,
  });
  const r = snapshotRelation({ judgedSha: JUDGED_HEAD, snapshotBaseSha: SNAPSHOT_BASE, isAncestor: oracle });
  assert.equal(r.relation, "base_of");
  assert.equal(r.ok, false);
  assert.match(r.reason, /older tree/);
});

test("unrelated: neither is an ancestor — must NOT pass", () => {
  const oracle = scriptedOracle({
    [`${JUDGED_HEAD}>${SNAPSHOT_BASE}`]: false,
    [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: false,
  });
  const r = snapshotRelation({ judgedSha: JUDGED_HEAD, snapshotBaseSha: SNAPSHOT_BASE, isAncestor: oracle });
  assert.equal(r.relation, "unrelated");
  assert.equal(r.ok, false);
});

test("relation reasons name BOTH shas — the spec's SHALL, on the predicate itself", () => {
  // R1: "reason SHALL 同时点名被判 sha 与快照基线 sha" for base_of/unrelated.
  // The verdict layer is pinned elsewhere; this arm pins the predicate's own
  // reason, which is what a refusal path prints verbatim.
  const answers = {
    base_of: {
      [`${JUDGED_HEAD}>${SNAPSHOT_BASE}`]: false,
      [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: true,
    },
    unrelated: {
      [`${JUDGED_HEAD}>${SNAPSHOT_BASE}`]: false,
      [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: false,
    },
  };
  for (const [expected, table] of Object.entries(answers)) {
    const r = snapshotRelation({
      judgedSha: JUDGED_HEAD,
      snapshotBaseSha: SNAPSHOT_BASE,
      isAncestor: scriptedOracle(table),
    });
    assert.equal(r.relation, expected);
    assert.match(r.reason, /2440f93fa/, `${expected} reason must name the snapshot base`);
    assert.match(r.reason, /d764789bf/, `${expected} reason must name the judged sha`);
  }
});

test("unproven: missing sha (either side) or non-hex", () => {
  for (const input of [
    { judgedSha: null, snapshotBaseSha: SNAPSHOT_BASE },
    { judgedSha: JUDGED_HEAD, snapshotBaseSha: undefined },
    { judgedSha: "not-a-sha", snapshotBaseSha: SNAPSHOT_BASE },
    { judgedSha: "abc", snapshotBaseSha: SNAPSHOT_BASE }, // 3 hex chars: too short
    {},
  ]) {
    const r = snapshotRelation(input);
    assert.equal(r.relation, "unproven", JSON.stringify(input));
    assert.equal(r.ok, false, JSON.stringify(input));
  }
});

test("unproven: oracle returns null (object missing / git failed) — never guessed", () => {
  const oracle = scriptedOracle({
    [`${JUDGED_HEAD}>${SNAPSHOT_BASE}`]: null,
  });
  const r = snapshotRelation({ judgedSha: JUDGED_HEAD, snapshotBaseSha: SNAPSHOT_BASE, isAncestor: oracle });
  assert.equal(r.relation, "unproven");
  assert.equal(r.ok, false);
  assert.match(r.reason, /ancestor query unavailable/);
});

test("unproven: oracle throws is treated as unanswerable, not false", () => {
  const oracle = () => {
    throw new Error("git exploded");
  };
  const r = snapshotRelation({ judgedSha: JUDGED_HEAD, snapshotBaseSha: SNAPSHOT_BASE, isAncestor: oracle });
  assert.equal(r.relation, "unproven");
  assert.equal(r.ok, false);
});

test("unproven: no oracle at all", () => {
  const r = snapshotRelation({ judgedSha: JUDGED_HEAD, snapshotBaseSha: SNAPSHOT_BASE });
  assert.equal(r.relation, "unproven");
  assert.equal(r.ok, false);
  assert.match(r.reason, /no ancestor oracle/);
});

test("decision table: all nine oracle answer pairs map to one relation, and ok tracks covering only", () => {
  // The predicate asks up to TWO questions (J ≤ B, then B ≤ J) with three
  // possible answers each (true / false / null). Walk the full 3×3 grid so every
  // branch is pinned, and assert the one invariant a fail-open refactor breaks:
  // ok === (relation ∈ equal|covers). Reasons must exist for every refusal —
  // they are what a refusal path prints verbatim.
  //
  // The grid is deliberately asymmetric, because the spec's proof is one-
  // directional: "J 是 B 的祖先…（等价于 `git merge-base --is-ancestor <J> <B>`
  // 返回 0）". A forward `true` therefore decides the verdict on its own; the
  // reverse query only separates `equal` (same commit, two spellings) from
  // `covers`, and both are covering under the spec's ≤ notation — so an
  // unanswered reverse leaves `covers`, never a degradation to `unproven`.
  // A forward `false`, by contrast, decides nothing: only the reverse answer
  // can tell `base_of` (the measured older-tree shape) from `unrelated`, so a
  // null there is honestly `unproven` — never the invented fact `unrelated`.
  const pair = (answer) => (answer === "null" ? null : answer === "true");
  const expected = {
    "true,true": "equal",
    "true,false": "covers",
    "true,null": "covers",
    "false,true": "base_of",
    "false,false": "unrelated",
    "false,null": "unproven",
    "null,true": "unproven",
    "null,false": "unproven",
    "null,null": "unproven",
  };
  for (const forward of ["true", "false", "null"]) {
    for (const reverse of ["true", "false", "null"]) {
      const key = `${forward},${reverse}`;
      const oracle = scriptedOracle({
        [`${JUDGED_HEAD}>${SNAPSHOT_BASE}`]: pair(forward),
        [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: pair(reverse),
      });
      const r = snapshotRelation({ judgedSha: JUDGED_HEAD, snapshotBaseSha: SNAPSHOT_BASE, isAncestor: oracle });
      assert.equal(r.relation, expected[key], `oracle (${key}) must map to ${expected[key]}`);
      assert.equal(r.ok, COVERING_RELATIONS.includes(r.relation), `ok must be true only for equal|covers (${key})`);
      assert.ok(typeof r.reason === "string" && r.reason.length > 0, `every relation must explain itself (${key})`);
      if (forward === "false" && reverse === "null") {
        // The refusal branch only this grid reaches: a false forward answer plus
        // an unanswerable reverse must not be filed as `unrelated`.
        assert.equal(r.relation, "unproven");
        assert.match(r.reason, /2440f93fa/, `reverse-null reason must name the snapshot base (${key})`);
        assert.match(r.reason, /d764789bf/, `reverse-null reason must name the judged sha (${key})`);
      }
      if (forward === "true" && reverse === "null") {
        // A proven J ≤ B keeps its verdict when only the equality check fails.
        assert.equal(r.ok, true);
        assert.match(r.reason, /2440f93fa/);
        assert.match(r.reason, /d764789bf/);
      }
    }
  }
});

// ── 2. Real-data arms: this repo's object store ────────────────────────────

// FIRST, before any arm that may skip: if no git binary answers, the real-data
// arms below would all skip and this suite would still exit 0 — a criterion that
// never fires. Measured 2026-12-15: the fleet shell's PATH had no git at all.
test("real git: a resolvable git binary answers --version (a broken PATH must be RED, not a skip)", () => {
  assert.ok(GIT, "no git binary resolvable — real-data arms would skip and this suite would exit 0");
  const v = spawnSync(GIT, ["--version"], { encoding: "utf8" });
  assert.equal(v.status, 0, `${GIT} --version must exit 0`);
  assert.match(v.stdout, /git version/);
});

test("real git: the default oracle resolves the binary; an explicitly bogus one stays unanswerable", (t) => {
  const headOut = gitText("rev-parse", "HEAD");
  if (headOut.status !== 0 || !headOut.stdout.trim()) {
    t.skip("git rev-parse HEAD failed in this checkout — real oracle arm not runnable");
    return;
  }
  const sha = headOut.stdout.trim();
  assert.equal(makeGitIsAncestor({ repo: REPO })(sha, sha), true, "the default oracle must reach a real git");
  assert.equal(makeGitIsAncestor({ repo: REPO, git: "/nonexistent/git" })(sha, sha), null);
});


test("real git: snapshot base is an ancestor of HEAD, not the other way (negative control)", (t) => {
  if (!hasCommit(SNAPSHOT_BASE) || !hasCommit(JUDGED_HEAD)) {
    t.skip("objects 2440f93fa/d764789bf absent from this checkout (shallow?) — real arm not runnable");
    return;
  }
  const isAncestor = makeGitIsAncestor({ repo: REPO });
  assert.equal(isAncestor(JUDGED_HEAD, SNAPSHOT_BASE), false, "d764789bf must NOT be an ancestor of 2440f93fa");
  assert.equal(isAncestor(SNAPSHOT_BASE, JUDGED_HEAD), true, "2440f93fa must be an ancestor of d764789bf");
});

test("real git: the measured pin (HEAD vs 2440f93fa) is base_of and must not pass", (t) => {
  if (!hasCommit(SNAPSHOT_BASE) || !hasCommit(JUDGED_HEAD)) {
    t.skip("objects 2440f93fa/d764789bf absent from this checkout (shallow?) — real arm not runnable");
    return;
  }
  const r = snapshotRelation({
    judgedSha: JUDGED_HEAD,
    snapshotBaseSha: SNAPSHOT_BASE,
    isAncestor: makeGitIsAncestor({ repo: REPO }),
  });
  assert.equal(r.relation, "base_of");
  assert.equal(r.ok, false);

  const verdict = ciVerdictForRelation(r, {
    status: "pass", // the snapshot did pass — and that green is about an older tree
    snapshotSha: SNAPSHOT_COMMIT,
    snapshotBaseSha: SNAPSHOT_BASE,
    judgedSha: JUDGED_HEAD,
  });
  assert.equal(verdict.status, "unknown");
});

test("real git: an older commit vs 2440f93fa is covers and may pass", (t) => {
  if (!hasCommit(SNAPSHOT_BASE) || !hasCommit(JUDGED_OLDER)) {
    t.skip("objects 2440f93fa/b40ebe6ff absent from this checkout (shallow?) — real arm not runnable");
    return;
  }
  const r = snapshotRelation({
    judgedSha: JUDGED_OLDER,
    snapshotBaseSha: SNAPSHOT_BASE,
    isAncestor: makeGitIsAncestor({ repo: REPO }),
  });
  assert.equal(r.relation, "covers");
  assert.equal(r.ok, true);

  const verdict = ciVerdictForRelation(r, {
    status: "pass",
    snapshotSha: SNAPSHOT_COMMIT,
    snapshotBaseSha: SNAPSHOT_BASE,
    judgedSha: JUDGED_OLDER,
  });
  assert.equal(verdict.status, "pass");
  assert.equal(verdict.snapshotPin.relation, "covers");
});

test("real git: the snapshot commit's own message parses to its base, which equals the base sha", (t) => {
  if (!hasCommit(SNAPSHOT_COMMIT) || !hasCommit(SNAPSHOT_BASE)) {
    t.skip("snapshot commit e294591eb absent from this checkout — real arm not runnable");
    return;
  }
  const msg = gitText("log", "-1", "--format=%B", SNAPSHOT_COMMIT);
  assert.equal(msg.status, 0);
  assert.equal(parseSnapshotBaseFromMessage(msg.stdout), "2440f93fa");
  const r = snapshotRelation({
    judgedSha: SNAPSHOT_BASE,
    snapshotBaseSha: parseSnapshotBaseFromMessage(msg.stdout),
    isAncestor: makeGitIsAncestor({ repo: REPO }),
  });
  assert.equal(r.relation, "equal");
  assert.equal(r.ok, true);
});

test("real git oracle: unreadable object answers null, not false", () => {
  const isAncestor = makeGitIsAncestor({ repo: REPO });
  assert.equal(isAncestor("0".repeat(40), SNAPSHOT_BASE), null);
  assert.equal(isAncestor("not-a-sha", SNAPSHOT_BASE), null);
});

test("git oracle: a throwing exec (git missing) is unanswerable — null, never false", () => {
  const isAncestor = makeGitIsAncestor({
    repo: REPO,
    exec: () => {
      throw new Error("spawn git ENOENT");
    },
  });
  assert.equal(isAncestor(SNAPSHOT_BASE, JUDGED_HEAD), null);
});

test("git oracle: exit codes other than 0|1 (128 bad object, timeout null) are unanswerable", () => {
  for (const status of [128, 2, null, undefined]) {
    const isAncestor = makeGitIsAncestor({ repo: REPO, exec: () => ({ status }) });
    assert.equal(isAncestor(SNAPSHOT_BASE, JUDGED_HEAD), null, `status ${status} must not answer`);
  }
});

// The measured arms above ride on 2026-12-12 objects. A shallow CI checkout (or
// a later GC) drops them and every one of those arms SKIPS — a criterion that
// can only pass on the author's machine. These two arms need nothing but HEAD
// and its first parent, so "the oracle can answer true" and "the general
// older-tree shape is base_of" stay provable in ANY full clone.

test("real git: a commit is an ancestor of itself — the oracle can answer true, not only false/null", (t) => {
  const head = gitText("rev-parse", "HEAD");
  if (head.status !== 0 || !head.stdout.trim()) {
    t.skip("git rev-parse HEAD failed in this checkout — real oracle arm not runnable");
    return;
  }
  const sha = head.stdout.trim();
  const isAncestor = makeGitIsAncestor({ repo: REPO });
  assert.equal(isAncestor(sha, sha), true, "a commit must be an ancestor of itself");
});

test("real git: HEAD vs its first parent is base_of one way, covers the other — no historical shas needed", (t) => {
  const headOut = gitText("rev-parse", "HEAD");
  const parentOut = gitText("rev-parse", "HEAD^1");
  if (headOut.status !== 0 || parentOut.status !== 0) {
    t.skip("HEAD^1 unreadable in this checkout (shallow or root commit) — geometry arm not runnable");
    return;
  }
  const head = headOut.stdout.trim();
  const parent = parentOut.stdout.trim();
  const isAncestor = makeGitIsAncestor({ repo: REPO });

  // J = parent, B = HEAD: the older commit is covered by the newer tree.
  const older = snapshotRelation({ judgedSha: parent, snapshotBaseSha: head, isAncestor });
  assert.equal(older.relation, "covers");
  assert.equal(older.ok, true);

  // J = HEAD, B = parent: exactly the measured shape, one commit up — the green
  // is about an older tree and must never become a verdict.
  const newer = snapshotRelation({ judgedSha: head, snapshotBaseSha: parent, isAncestor });
  assert.equal(newer.relation, "base_of");
  assert.equal(newer.ok, false);
  const verdict = ciVerdictForRelation(newer, {
    status: "pass",
    snapshotSha: head,
    snapshotBaseSha: parent,
    judgedSha: head,
  });
  assert.equal(verdict.status, "unknown");
});

// ── 3. Message parsing: both real shapes, and the unmappable ones ──────────

test("parse: measured two-token shape (real slice message)", () => {
  assert.equal(parseSnapshotBaseFromMessage("snapshot: paas gitee/main 2440f93fa\n\nbody"), "2440f93fa");
  assert.equal(
    parseSnapshotBaseFromMessage("snapshot: paas origin/main 2440f93fa5cc45b991cf1010fdf5e7783d5c86eb"),
    "2440f93fa5cc45b991cf1010fdf5e7783d5c86eb",
  );
});

test("parse: documented one-token shape (docs/opensource-release.md)", () => {
  assert.equal(parseSnapshotBaseFromMessage("snapshot: paas 2440f93fa"), "2440f93fa");
  assert.equal(parseSnapshotBaseFromMessage("snapshot: paas f497592f4 — 说明"), "f497592f4");
});

test("parse: a hex-looking ref slot is still a ref — the two-token shape wins", () => {
  assert.equal(
    parseSnapshotBaseFromMessage("snapshot: paas deadbeef 2440f93fa5cc45b991cf1010fdf5e7783d5c86eb"),
    "2440f93fa5cc45b991cf1010fdf5e7783d5c86eb",
  );
});

test("parse: HEAD / non-hex / empty / non-string → null (unmappable, never invented)", () => {
  for (const message of [
    "snapshot: paas gitee/main HEAD — stuff",
    "snapshot: paas HEAD",
    "snapshot: paas",
    "snapshot: paas gitee/main",
    "",
    null,
    undefined,
    42,
    {},
  ]) {
    assert.equal(parseSnapshotBaseFromMessage(message), null, String(message));
  }
});

test("parse: only the subject line counts — a body mention is not a snapshot contract", () => {
  assert.equal(parseSnapshotBaseFromMessage("docs: explain\n\nsnapshot: paas gitee/main 2440f93fa"), null);
});

test("parse: CRLF and leading/trailing whitespace tolerated", () => {
  assert.equal(parseSnapshotBaseFromMessage("  snapshot: paas gitee/main 2440f93fa  \r\nbody"), "2440f93fa");
});

// ── 4. Verdict table: what a run may say under each relation ──────────────

const PIN = {
  snapshotSha: SNAPSHOT_COMMIT,
  snapshotBaseSha: SNAPSHOT_BASE,
  judgedSha: JUDGED_HEAD,
};

test("verdict: covering relations pass the run's own verdict through with the four-field pin", () => {
  for (const relation of ["equal", "covers"]) {
    for (const status of ["pass", "fail"]) {
      const v = ciVerdictForRelation(relation, { status, ...PIN });
      assert.equal(v.status, status);
      assert.deepEqual(Object.keys(v.snapshotPin).sort(), [
        "judgedSha",
        "relation",
        "snapshotBaseSha",
        "snapshotSha",
      ]);
      assert.equal(v.snapshotPin.relation, relation);
      assert.equal(v.snapshotPin.snapshotBaseSha, SNAPSHOT_BASE);
      assert.equal(v.snapshotPin.judgedSha, JUDGED_HEAD);
      assert.equal(v.snapshotPin.snapshotSha, SNAPSHOT_COMMIT);
    }
  }
});

test("verdict: non-covering relations NEVER yield pass, and the reason names both shas", () => {
  for (const relation of ["base_of", "unrelated", "unproven", "branch_point", "garbage", undefined]) {
    const v = ciVerdictForRelation(relation, { status: "pass", ...PIN });
    assert.equal(v.status, "unknown", String(relation));
    assert.equal(v.snapshotPin.relation, relation ?? "unproven");
    if (relation === "base_of" || relation === "unrelated") {
      assert.match(v.reason, /2440f93fa/, `reason must name the snapshot base (${relation})`);
      assert.match(v.reason, /d764789bf/, `reason must name the judged sha (${relation})`);
    }
  }
});

test("verdict: branch_point is explained as fork-point, not folded into covers", () => {
  const v = ciVerdictForRelation("branch_point", { status: "pass", ...PIN });
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /fork-point/);
});

test("verdict: covering relation but the run carries no verdict → unknown", () => {
  for (const status of ["unknown", "not_applicable", undefined]) {
    const v = ciVerdictForRelation("covers", { status, ...PIN });
    assert.equal(v.status, "unknown", String(status));
    assert.match(v.reason, /no verdict/);
  }
});

test("verdict: unproven reason names the missing item(s)", () => {
  const v = ciVerdictForRelation("unproven", {
    status: "pass",
    snapshotSha: SNAPSHOT_COMMIT,
    snapshotBaseSha: null,
    judgedSha: null,
  });
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /missing judgedSha and snapshotBaseSha/);
});

test("verdict: unproven with BOTH shas known still names both (spec: unknown names B and J)", () => {
  // The clause is "base_of|unrelated|unproven → unknown, reason names BOTH shas".
  // The arm above only proves the missing-input spelling; here the shas are real
  // and the oracle simply could not answer, so the reason has to carry them.
  const v = ciVerdictForRelation("unproven", { status: "pass", ...PIN });
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /2440f93fa/, "reason must name the snapshot base");
  assert.match(v.reason, /d764789bf/, "reason must name the judged sha");
  assert.doesNotMatch(v.reason, /missing/, "nothing is missing here — the query did not answer");
});

test("verdict: the four-field pin rides along on unknown verdicts, never a partial pin", () => {
  for (const relation of ["base_of", "unrelated", "unproven", "branch_point"]) {
    const v = ciVerdictForRelation(relation, { status: "pass", ...PIN });
    assert.equal(v.status, "unknown", relation);
    assert.deepEqual(Object.keys(v.snapshotPin).sort(), [
      "judgedSha",
      "relation",
      "snapshotBaseSha",
      "snapshotSha",
    ]);
    assert.equal(v.snapshotPin.snapshotBaseSha, SNAPSHOT_BASE);
    assert.equal(v.snapshotPin.judgedSha, JUDGED_HEAD);
    assert.equal(v.snapshotPin.snapshotSha, SNAPSHOT_COMMIT);
  }
});


test("verdict: accepts a snapshotRelation() result object and keeps its reason", () => {
  const r = snapshotRelation({
    judgedSha: JUDGED_HEAD,
    snapshotBaseSha: SNAPSHOT_BASE,
    isAncestor: scriptedOracle({
      [`${JUDGED_HEAD}>${SNAPSHOT_BASE}`]: false,
      [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: true,
    }),
  });
  const v = ciVerdictForRelation(r, { status: "pass", ...PIN });
  assert.equal(v.status, "unknown");
  assert.equal(v.snapshotPin.relation, "base_of");
  // "keeps its reason" is the promise in the name: the predicate's own
  // explanation (why base_of is not a verdict) must survive into the verdict.
  assert.match(v.reason, /older tree/, "the relation object's reason must be carried through");
});

test("verdict: a relation object that disowns its own label (ok:false) can NEVER pass", () => {
  // ciVerdictForRelation accepts a snapshotRelation() result object. Its `ok`
  // is the predicate's own conclusion; {relation:"covers", ok:false} is
  // self-contradictory and the safe reading is the refusal, never the label.
  // Guards the fail-open shape: a future covering label added here while its
  // proof can still be false must not turn into a verdict.
  const v = ciVerdictForRelation(
    { relation: "covers", ok: false, reason: "not proven here" },
    { status: "pass", ...PIN },
  );
  assert.equal(v.status, "unknown");
  assert.match(v.reason, /ok:false|contradicts its own label/);
  assert.equal(v.snapshotPin.relation, "covers");
});

test("verdict: the bare-string path is unaffected — ok is only consulted on objects", () => {
  for (const relation of ["equal", "covers"]) {
    const v = ciVerdictForRelation(relation, { status: "pass", ...PIN });
    assert.equal(v.status, "pass", relation);
  }
});

test("verdict: a PASS with an incomplete pin is refused — a green that cannot name its tree is not evidence", () => {
  // Design Goal 1: an adopted CI conclusion must say which tree went green. The
  // production caller (scripts/tide-regate.mjs snapshotPinnedCiProbe) fills all
  // four fields today, so this is a second gate on the API rather than the live
  // path — but the live path's guarantee is exactly what a future caller breaks
  // by handing over a bare label. Refuse the pass.
  for (const missing of ["snapshotSha", "snapshotBaseSha", "judgedSha"]) {
    const v = ciVerdictForRelation("covers", { status: "pass", ...PIN, [missing]: null });
    assert.equal(v.status, "unknown", `a pass without ${missing} must not be adopted`);
    assert.match(v.reason, new RegExp(missing), "the reason must name the field it cannot fill");
    assert.match(v.reason, /not evidence/);
    assert.equal(v.snapshotPin.relation, "covers", "the pin still reports the claimed relation");
    assert.equal(v.snapshotPin[missing], null);
  }
});

test("verdict: a FAIL keeps its verdict with no pin — refusing to adopt is already the safe direction", () => {
  const v = ciVerdictForRelation("covers", { status: "fail" });
  assert.equal(v.status, "fail");
  assert.equal(v.snapshotPin.relation, "covers");
});

// ── 5. Dispatch fallback predicate: branch_point, never covers ─────────────

test("branch point: pushed base is an ancestor of the judged commit", () => {
  const oracle = scriptedOracle({ [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: true });
  const r = branchPointProof({ baseSha: SNAPSHOT_BASE, judgedSha: JUDGED_HEAD, isAncestor: oracle });
  assert.equal(r.relation, "branch_point");
  assert.equal(r.ok, true);
});

test("branch point: parallel rewrite is unrelated, and never labelled covers", () => {
  const oracle = scriptedOracle({ [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: false });
  const r = branchPointProof({ baseSha: SNAPSHOT_BASE, judgedSha: JUDGED_HEAD, isAncestor: oracle });
  assert.equal(r.relation, "unrelated");
  assert.equal(r.ok, false);
  assert.notEqual(r.relation, "covers");
});

test("branch point: unknown oracle → unproven; missing sha → unproven; equal → branch_point", () => {
  const nullOracle = scriptedOracle({ [`${SNAPSHOT_BASE}>${JUDGED_HEAD}`]: null });
  assert.equal(
    branchPointProof({ baseSha: SNAPSHOT_BASE, judgedSha: JUDGED_HEAD, isAncestor: nullOracle }).relation,
    "unproven",
  );
  assert.equal(branchPointProof({ baseSha: null, judgedSha: JUDGED_HEAD }).relation, "unproven");
  assert.equal(branchPointProof({ baseSha: SNAPSHOT_BASE, judgedSha: SNAPSHOT_BASE }).relation, "branch_point");
});

test("branch point: missing input reason uses the caller's field name (baseSha), not snapshotBaseSha", () => {
  const r = branchPointProof({ baseSha: null, judgedSha: JUDGED_HEAD });
  assert.match(r.reason, /baseSha/);
  assert.doesNotMatch(r.reason, /snapshotBaseSha/);
});

test("branch point: every outcome is labelled branch_point|unrelated|unproven — never covers", () => {
  const outcomes = [
    branchPointProof({ baseSha: SNAPSHOT_BASE, judgedSha: JUDGED_HEAD, isAncestor: () => true }),
    branchPointProof({ baseSha: SNAPSHOT_BASE, judgedSha: JUDGED_HEAD, isAncestor: () => false }),
    branchPointProof({ baseSha: SNAPSHOT_BASE, judgedSha: JUDGED_HEAD, isAncestor: () => null }),
  ];
  for (const r of outcomes) {
    assert.ok(["branch_point", "unrelated", "unproven"].includes(r.relation), r.relation);
  }
});

// ── 6. Consumer import surface: the names already-committed callers ask for ─
//
// scripts/tide-regate.mjs (2.2) and server/tide-gate-probes.js (2.3) are in
// HEAD and import this module by name. This card's acceptance runs ONLY this
// file, so a rename here would stay green for 2.1 and break HEAD's module
// graph for everyone else — the two consumer files are the real contract, so
// read their import statements and check them against this module's exports.

function importedNamesOf(relPath) {
  const source = fs.readFileSync(path.join(REPO, relPath), "utf8");
  const re = /import\s*\{([^}]*)\}\s*from\s*["'][^"']*tide-snapshot-pin\.js["']/g;
  const names = [];
  for (const hit of source.matchAll(re)) {
    for (const clause of hit[1].split(",")) {
      const name = clause.split(/\s+as\s+/)[0].trim();
      if (name) names.push(name);
    }
  }
  return names;
}

test("consumer surface: every name tide-regate.mjs and tide-gate-probes.js import exists here", () => {
  for (const relPath of ["scripts/tide-regate.mjs", "server/tide-gate-probes.js"]) {
    const names = importedNamesOf(relPath);
    assert.ok(names.length > 0, `${relPath} must import something from this module`);
    for (const name of names) {
      assert.ok(name in pinApi, `${relPath} imports ${name}, which this module does not export`);
    }
  }
});

// ── 7. Git binary resolution: an unrunnable proof is named, never quiet ─────
//
// The oracle's contract is true|false|null. `null` is honest about ONE thing: the
// question could not be answered. When the cause is that no git binary exists,
// every pin in the fleet silently becomes `unproven` — the proof stops running
// while the suite stays green. These arms pin the resolution ladder that turns
// that shape into either an answer or a named failure.

test("resolveGitBinary: GIT_BIN override wins when it answers --version", () => {
  const tried = [];
  const exec = (cmd) => {
    tried.push(cmd);
    return { status: cmd === "/custom/git" ? 0 : null };
  };
  assert.equal(resolveGitBinary({ env: { GIT_BIN: " /custom/git " }, exec }), "/custom/git");
  assert.equal(tried[0], "/custom/git", "an explicit override is tried first, and trimmed");
});

test("resolveGitBinary: a broken GIT_BIN still falls back — an override is not a hard requirement", () => {
  const exec = (cmd) => ({ status: cmd === "/usr/local/bin/git" ? 0 : null });
  assert.equal(resolveGitBinary({ env: { GIT_BIN: "/broken/git" }, exec }), "/usr/local/bin/git");
  assert.equal(resolveGitBinary({ env: { GIT_BIN: "" }, exec: () => ({ status: 0 }) }), "git");
});

test("resolveGitBinary: bare `git` that cannot answer falls back to a well-known path", () => {
  const tried = [];
  const exec = (cmd) => {
    tried.push(cmd);
    return { status: cmd === "/usr/bin/git" ? 0 : null };
  };
  assert.equal(resolveGitBinary({ env: {}, exec }), "/usr/bin/git");
  assert.equal(tried[0], "git", "the PATH lookup is tried before absolute locations");
});

test("resolveGitBinary: nothing answers → null, never an invented binary", () => {
  assert.equal(resolveGitBinary({ env: {}, exec: () => ({ status: 1 }) }), null);
  assert.equal(
    resolveGitBinary({
      env: {},
      exec: () => {
        throw new Error("spawn git ENOENT");
      },
    }),
    null,
  );
});

test("resolveGitBinary: real resolution in this checkout — this machine's answer", () => {
  assert.ok(GIT, "no git binary resolvable here");
  const v = spawnSync(GIT, ["--version"], { encoding: "utf8" });
  assert.equal(v.status, 0);
  assert.match(v.stdout, /git version/);
});
