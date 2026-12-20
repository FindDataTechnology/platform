#!/usr/bin/env node
// ── needs × artifact pairing (tide-card-flow-pipeline task 3.1) ────────────────
//
// R1 of the spec: a needs edge may declare `via=artifact` and consume the named
// artifact instead of the upstream card's status. The judge lives in the offer
// lane (`withArtifactNeeds` + `offerQueuedCards`), so this suite drives the REAL
// offer lane with real-shaped ledger rows, not a re-typed copy of the predicate.
//
// Red/green pair: a blocked upstream with the artifact present MUST be offered;
// the same edge with the artifact absent MUST stay queued and name the path.
//
// Boundary coverage (AGENTS.md::验证真实性 — a reader that reads the real FS must
// be exercised on a real disk, not only through an injected stub): the last two
// tests write `<repo>/openspec/changes/<change>/<path>` on a temp filesystem and
// drive the PRODUCTION reader `artifactExistsInChangeDir`; neither injects an
// `exists` stub. They prove the path shape (`changeArtifactPath`) as well as the
// release / delete-then-hold pair.
//
//   node --test scripts/test-needs-artifact-pairing.mjs

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

const {
  configureWaveLedgerDb,
  createTask,
  createWave,
  getTask,
  getWaveDb,
  listTaskLedger,
  offerTask,
} = await import("../lib/wave-ledger.js");
const {
  artifactExistsInChangeDir,
  changeArtifactPath,
  makeNeedsSatisfied,
  normalizeArtifactRelPath,
  offerQueuedCards,
  withArtifactNeeds,
  artifactEdgesOf,
} = await import("./tide-run-backlog.mjs");

const UP = "bl-flowpipe--1.1";
const DOWN = "bl-flowpipe--1.2";
const ARTIFACT = "notes/diff.md";

function upstream(over = {}) {
  return {
    taskId: UP,
    status: "blocked",
    changeId: "flowpipe",
    fileWhitelist: [ARTIFACT],
    acceptance: [],
    card: { source: { tide: {} } },
    ...over,
  };
}

function downstream(edge, over = {}) {
  return {
    taskId: DOWN,
    status: "queued",
    changeId: "flowpipe",
    needs: [UP],
    fileWhitelist: ["notes/review.md"],
    acceptance: [],
    card: { source: { tide: { artifactNeeds: edge ? [edge] : [] } } },
    ...over,
  };
}

/** Offer lane with the ledger's own gate shape: needs → queued→offered. */
function runOffer({ up, down, extra = [], exists = () => true, statusByTask = null }) {
  const tasks = [up, ...extra, down];
  const statuses = statusByTask ?? new Map(tasks.map((t) => [t.taskId, t.status]));
  const events = [];
  // The base predicate is deliberately card-only: the artifact read surface is
  // bound per asking card by `withArtifactNeeds`, because a `via=artifact` edge
  // lives on the downstream card while `needsSatisfied(taskId, status)` only
  // sees the upstream id. Passing `artifactExists` here would be ignored — this
  // suite pins that split instead of pretending the base predicate owns it.
  const predicate = makeNeedsSatisfied({
    getTask: (id) => tasks.find((t) => t.taskId === id) ?? null,
    listTaskEvents: () => [],
    latestGateEvent: () => null,
  });
  const result = offerQueuedCards({
    waveId: "wave-1",
    listTaskLedger: () => tasks,
    offerTask: (taskId, { needsSatisfied }) => {
      const t = tasks.find((x) => x.taskId === taskId);
      const pending = t.needs.filter((id) => !needsSatisfied(id, statuses.get(id)));
      if (pending.length) return { ok: false, code: "needs_pending", pending };
      t.status = "offered";
      return { ok: true };
    },
    needsSatisfied: predicate,
    getTask: (id) => tasks.find((t) => t.taskId === id) ?? null,
    artifactExists: (p, task) => exists(p, task),
    recordEvent: (taskId, kind, opts) => events.push({ taskId, kind, ...opts }),
  });
  return { result, down, events, predicate };
}

test("blocked upstream + artifact present → downstream offered, paired_by=artifact", () => {
  const up = upstream();
  const down = downstream({ task: UP, via: "artifact", path: ARTIFACT });
  const seen = [];
  const { result, down: row, events } = runOffer({
    up,
    down,
    exists: (p, task) => { seen.push({ p, changeId: task?.changeId }); return true; },
  });
  assert.equal(result.offered.length, 1, "artifact edge must release a blocked upstream");
  assert.equal(row.status, "offered");
  // The reader must receive the downstream's change so the path resolves in its change dir.
  assert.ok(seen.length >= 1);
  assert.ok(seen.every((s) => s.p === ARTIFACT && s.changeId === "flowpipe"));
  const paired = events.find((e) => e.kind === "task.needs_paired_by_artifact");
  assert.ok(paired, "the offer lane must record how the edge was paired");
  assert.equal(paired.detail.needs_paired_by, "artifact");
  assert.equal(paired.detail.pairing, "via=artifact");
  assert.deepEqual(paired.detail.paths, [ARTIFACT]);
});

test("NEGATIVE: artifact missing → stays queued and the event names the path", () => {
  const { result, down, events } = runOffer({
    up: upstream(),
    down: downstream({ task: UP, via: "artifact", path: ARTIFACT }),
    exists: () => false,
  });
  assert.equal(result.offered.length, 0);
  assert.equal(result.pending.length, 1);
  assert.deepEqual(result.pending[0].pending, [UP]);
  assert.equal(down.status, "queued");
  const pending = events.find((e) => e.kind === "task.needs_pending");
  assert.ok(pending, "a missing artifact must not be a silent wait");
  assert.equal(pending.detail.missingArtifacts[0].path, ARTIFACT);
  assert.equal(pending.detail.missingArtifacts[0].reason, "artifact_missing");
});

test("NEGATIVE: no via defaults to card — a present file cannot pass a blocked upstream", () => {
  const { result, down } = runOffer({
    up: upstream(),
    down: downstream({ task: UP, path: ARTIFACT }), // no via field
    exists: () => true,
  });
  assert.equal(result.offered.length, 0);
  assert.equal(down.status, "queued");
});

test("card default still honors done upstream", () => {
  const { result } = runOffer({
    up: upstream({ status: "blocked" }),
    down: downstream(null),
    statusByTask: new Map([[UP, "done"], [DOWN, "queued"]]),
  });
  assert.equal(result.offered.length, 1);
});

test("done upstream + absent artifact → still offered by the card rule (no false artifact_missing)", () => {
  // A `via=artifact` edge is an ALTERNATIVE to the card rule, not a veto:
  // `withArtifactNeeds` documents the fallback as `via=card`, so a done
  // upstream must release the card even when the named file is gone. Holding
  // on `rejected.length` alone regressed this shape: the card stayed `queued`
  // with a false `artifact_missing` pending event.
  const { result, down, events } = runOffer({
    up: upstream({ status: "done" }),
    down: downstream({ task: UP, via: "artifact", path: ARTIFACT }),
    exists: () => false,
  });
  assert.deepEqual(result.offered, [DOWN], "the card rule must still release a done upstream");
  assert.equal(down.status, "offered");
  assert.equal(
    events.some((e) => e.kind === "task.needs_pending"),
    false,
    "a released card must not carry a pending event",
  );
  assert.equal(
    events.some((e) => e.kind === "task.needs_paired_by_artifact"),
    false,
    "the release came from the card rule, not from the artifact",
  );
});

test("NEGATIVE: no artifact reader → held and named artifact_reader_absent, not artifact_missing", () => {
  // `artifactExists` is an injected read surface; absent it, the file was never
  // read. Saying `artifact_missing` would be a false claim about disk state.
  const up = upstream();
  const down = downstream({ task: UP, via: "artifact", path: ARTIFACT });
  const tasks = [up, down];
  const statuses = new Map(tasks.map((t) => [t.taskId, t.status]));
  const events = [];
  const result = offerQueuedCards({
    waveId: "wave-1",
    listTaskLedger: () => tasks,
    offerTask: (taskId, { needsSatisfied }) => {
      const t = tasks.find((x) => x.taskId === taskId);
      const pending = t.needs.filter((id) => !needsSatisfied(id, statuses.get(id)));
      if (pending.length) return { ok: false, code: "needs_pending", pending };
      t.status = "offered";
      return { ok: true };
    },
    needsSatisfied: (_id, status) => status === "done",
    // artifactExists omitted on purpose — the reader is the boundary here.
    recordEvent: (taskId, kind, opts) => events.push({ taskId, kind, ...opts }),
  });
  assert.deepEqual(result.offered, []);
  assert.equal(down.status, "queued");
  assert.deepEqual(result.pending[0].missingArtifacts, [
    { path: ARTIFACT, reason: "artifact_reader_absent" },
  ]);
  assert.equal(
    events.find((e) => e.kind === "task.needs_pending")?.detail.missingArtifacts[0].reason,
    "artifact_reader_absent",
  );
});

test("NEGATIVE: an undeclared path is not evidence even when the file exists", () => {
  const { result, events } = runOffer({
    up: upstream({ fileWhitelist: ["other.md"] }),
    down: downstream({ task: UP, via: "artifact", path: ARTIFACT }),
    exists: () => true,
  });
  assert.equal(result.offered.length, 0);
  const reason = events.find((e) => e.kind === "task.needs_pending")?.detail.missingArtifacts[0];
  assert.equal(reason?.reason, "undeclared_artifact");
  assert.equal(reason?.path, ARTIFACT);
});

test("downstream acceptance.target alone declares the artifact", () => {
  const { result } = runOffer({
    up: upstream({ fileWhitelist: [] }),
    down: downstream({ task: UP, via: "artifact", path: ARTIFACT }, {
      acceptance: [{ id: "reader", kind: "file-contains", target: ARTIFACT, expect: "diff" }],
    }),
    exists: () => true,
  });
  assert.equal(result.offered.length, 1);
});

test("in-wave upstream declaration is read without an injected getTask", () => {
  // `getTask = null` is the documented default of offerQueuedCards. The
  // upstream row is still in THIS wave's rows, and the declaration gate must
  // use the same in-wave fallback the needs pre-pass and the deferral planner
  // already use (`upstreamOf`). Reading only the injected reader would call a
  // declared edge `undeclared_artifact` and hold a card the artifact released.
  const up = upstream(); // fileWhitelist: [ARTIFACT], status: blocked
  const down = downstream({ task: UP, via: "artifact", path: ARTIFACT });
  const tasks = [up, down];
  const statuses = new Map(tasks.map((t) => [t.taskId, t.status]));
  const events = [];
  const result = offerQueuedCards({
    waveId: "wave-1",
    listTaskLedger: () => tasks,
    offerTask: (taskId, { needsSatisfied }) => {
      const t = tasks.find((x) => x.taskId === taskId);
      const pending = t.needs.filter((id) => !needsSatisfied(id, statuses.get(id)));
      if (pending.length) return { ok: false, code: "needs_pending", pending };
      t.status = "offered";
      return { ok: true };
    },
    // Card-only base predicate: the artifact read surface is bound per asking card.
    needsSatisfied: (_id, status) => status === "done",
    // No getTask on purpose — this is the default signature.
    artifactExists: () => true,
    recordEvent: (taskId, kind, opts) => events.push({ taskId, kind, ...opts }),
  });
  assert.deepEqual(result.offered, [DOWN], "an in-wave upstream declaration must still be read");
  assert.equal(down.status, "offered");
  assert.equal(
    events.find((e) => e.kind === "task.needs_paired_by_artifact")?.detail.needs_paired_by,
    "artifact",
  );
});

test("withArtifactNeeds keeps the 2-arg ledger signature", () => {
  const base = (id) => id === UP;
  const scoped = withArtifactNeeds(base, downstream({ task: UP, via: "artifact", path: ARTIFACT }));
  assert.equal(scoped.length, 2);
  assert.equal(scoped(UP, "blocked"), true); // the wrapper binds downstream context
});

test("NEGATIVE: withArtifactNeeds requires declaration as well as existence", () => {
  // The judge itself — not just the sweep pre-pass — must refuse an undeclared
  // path: `offerTask` runs the scoped predicate, so existence alone would let
  // any `via=artifact` edge release a blocked upstream on an undeclared file.
  const down = downstream({ task: UP, via: "artifact", path: ARTIFACT });
  const undeclared = withArtifactNeeds(() => false, down, () => true, () => upstream({ fileWhitelist: [] }));
  assert.equal(undeclared(UP, "blocked"), false, "an undeclared path is not evidence");
  const declared = withArtifactNeeds(() => false, down, () => true, () => upstream());
  assert.equal(declared(UP, "blocked"), true, "declared + present must release");
});

test("artifactEdgesOf reads no edges off a legacy card", () => {
  assert.deepEqual(artifactEdgesOf({ card: { source: { tide: {} } } }), []);
  assert.deepEqual(artifactEdgesOf(null), []);
});

// ── Path containment: an artifact is a file INSIDE the change dir ────────────
//
// The spec says the named file must exist "在 change 目录中". A `..`-escaping
// path satisfied the old reader by stat-ing any file on disk, so a card could
// pair on `<change>/../other/notes/diff.md` (or an absolute path) while every
// message said "artifact present". These tests pin the containment rule at all
// three layers: normalization, the real FS reader, and the offer judge.

test("normalizeArtifactRelPath keeps in-change paths and rejects escapes", () => {
  assert.equal(normalizeArtifactRelPath("notes/diff.md"), "notes/diff.md");
  assert.equal(normalizeArtifactRelPath("./notes//diff.md"), "notes/diff.md");
  assert.equal(normalizeArtifactRelPath("notes\\diff.md"), "notes/diff.md");
  // Normalizes back INSIDE the change dir — still an artifact of this change.
  assert.equal(normalizeArtifactRelPath("notes/../diff.md"), "diff.md");
  // Escapes, absolutes, and non-paths are not artifacts.
  assert.equal(normalizeArtifactRelPath("../other/notes/diff.md"), null);
  assert.equal(normalizeArtifactRelPath("notes/../../diff.md"), null);
  assert.equal(normalizeArtifactRelPath("notes/../"), null);
  assert.equal(normalizeArtifactRelPath("/etc/passwd"), null);
  assert.equal(normalizeArtifactRelPath("C:/Windows/win.ini"), null);
  assert.equal(normalizeArtifactRelPath("\\\\server\\share\\x"), null);
  assert.equal(normalizeArtifactRelPath(""), null);
  assert.equal(normalizeArtifactRelPath(null), null);
  assert.equal(normalizeArtifactRelPath("notes/\u0000diff.md"), null);
});

test("declaration compares the same path written two ways (./notes/diff.md ≡ notes/diff.md)", () => {
  const { result } = runOffer({
    up: upstream({ fileWhitelist: [`./${ARTIFACT}`] }),
    down: downstream({ task: UP, via: "artifact", path: ARTIFACT }),
    exists: () => true,
  });
  assert.deepEqual(result.offered, [DOWN], "the same file written differently is still one artifact");
});

test("NEGATIVE: an escaping artifact path is rejected even when whitelisted and the stub says present", () => {
  const ESCAPE = "../other/notes/diff.md";
  const { result, down, events } = runOffer({
    // The upstream whitelist literally contains the escaping string: declaration
    // alone must not launder a path that leaves the change dir.
    up: upstream({ fileWhitelist: [ESCAPE] }),
    down: downstream({ task: UP, via: "artifact", path: ESCAPE }),
    exists: () => true,
  });
  assert.deepEqual(result.offered, [], "a file outside the change dir is not a pairing");
  assert.equal(down.status, "queued");
  assert.deepEqual(result.pending[0].missingArtifacts, [
    { path: ESCAPE, reason: "artifact_path_invalid" },
  ]);
  assert.equal(
    events.find((e) => e.kind === "task.needs_pending")?.detail.missingArtifacts[0].reason,
    "artifact_path_invalid",
  );
});

test("REAL ledger: offerTask releases a blocked upstream, and names a missing artifact", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tide-artifact-pairing-"));
  configureWaveLedgerDb(path.join(dir, "fleet.db"));
  const waveId = createWave({
    capacity: 5,
    customId: `artifact-pairing-${process.pid}-${Date.now()}`,
  }).waveId;
  const base = { waveId, repo: "/tmp/repo", baseSha: "abc123", branch: "lane" };
  createTask({
    ...base,
    taskId: UP,
    fileWhitelist: [ARTIFACT],
    acceptance: [{ id: "up", kind: "command-succeeds", command: "true" }],
    card: { source: { tide: {} } },
  });
  // A real blocked row: `done` is the only status the legacy needs gate admits.
  getWaveDb().prepare("UPDATE task_ledger SET status = 'blocked' WHERE task_id = ?").run(UP);
  const downTask = (taskId, p) => createTask({
    ...base,
    taskId,
    needs: [UP],
    fileWhitelist: [],
    acceptance: [{ id: "pair", kind: "file-contains", target: p, expect: "diff" }],
    card: { source: { tide: { artifactNeeds: [{ task: UP, via: "artifact", path: p }] } } },
  });
  downTask(DOWN, ARTIFACT);
  const MISSING = "notes/absent.md";
  const pendingId = "bl-flowpipe--1.3";
  downTask(pendingId, MISSING);

  const exists = (p) => p === ARTIFACT;
  const events = [];
  const result = offerQueuedCards({
    waveId,
    listTaskLedger,
    offerTask,
    needsSatisfied: makeNeedsSatisfied({
      getTask,
      listTaskEvents: () => [],
      latestGateEvent: () => null,
    }),
    getTask,
    artifactExists: exists,
    recordEvent: (taskId, kind, opts) => events.push({ taskId, kind, ...opts }),
  });
  assert.deepEqual(result.offered, [DOWN], "real offerTask must pair the artifact despite a blocked upstream");
  assert.equal(getTask(DOWN).status, "offered");
  assert.equal(getTask(pendingId).status, "queued");
  assert.equal(events.find((e) => e.kind === "task.needs_paired_by_artifact")?.detail.needs_paired_by, "artifact");
  assert.deepEqual(events.find((e) => e.kind === "task.needs_pending")?.detail.missingArtifacts, [
    { path: MISSING, reason: "artifact_missing" },
  ]);
});

test("NEGATIVE: a paired edge that did not yield an offer writes no pairing event", () => {
  const OTHER = "bl-flowpipe--1.0";
  const down = downstream(
    { task: UP, via: "artifact", path: ARTIFACT },
    { needs: [UP, OTHER] },
  );
  const { result, down: row, events } = runOffer({
    up: upstream(),
    down,
    extra: [upstream({ taskId: OTHER })],
  });
  assert.equal(result.offered.length, 0);
  assert.equal(row.status, "queued");
  assert.deepEqual(result.pending[0].pending, [OTHER]);
  assert.equal(
    events.some((e) => e.kind === "task.needs_paired_by_artifact"),
    false,
    "the artifact edge paired, but the card was never offered — the event must equal the ledger transition",
  );
});

// ── Real-disk boundary: the PRODUCTION reader, not an injected stub ──────────
//
// `artifactExistsInChangeDir` is the only reader production injects into
// `offerQueuedCards`. If it resolved the wrong directory shape, every artifact
// edge would read "missing" forever while the stub-driven tests above stayed
// green — the classic stub-hides-the-boundary failure. These two tests write
// real files under a temp repo and drive the real reader.

test("REAL FS: artifactExistsInChangeDir resolves <repo>/openspec/changes/<change>/<path>", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tide-artifact-fs-"));
  try {
    const changeDir = path.join(repo, "openspec", "changes", "flowpipe");
    assert.equal(
      changeArtifactPath({ changeId: "flowpipe", path: ARTIFACT, repo }),
      path.join(changeDir, ARTIFACT),
    );
    // An absent change dir is a negative fact, not an exception.
    assert.equal(artifactExistsInChangeDir(ARTIFACT, { changeId: "flowpipe", repo }), false);
    fs.mkdirSync(path.join(changeDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(changeDir, ARTIFACT), "diff --git a/x b/x\n");
    assert.equal(artifactExistsInChangeDir(ARTIFACT, { changeId: "flowpipe", repo }), true);
    // A directory named like the artifact path is not an artifact.
    fs.mkdirSync(path.join(changeDir, "notes", "dir.md"));
    assert.equal(artifactExistsInChangeDir("notes/dir.md", { changeId: "flowpipe", repo }), false);
    // The file cannot be borrowed across change dirs or repos.
    assert.equal(artifactExistsInChangeDir(ARTIFACT, { changeId: "other", repo }), false);
    assert.equal(
      artifactExistsInChangeDir(ARTIFACT, { changeId: "flowpipe", repo: path.join(repo, "other-repo") }),
      false,
    );
    // No change id = no resolvable path (legacy row).
    assert.equal(artifactExistsInChangeDir(ARTIFACT, { repo }), false);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("REAL FS: a path escaping the change dir never counts, even when the file really exists", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "tide-artifact-escape-"));
  try {
    const changeDir = path.join(repo, "openspec", "changes", "flowpipe");
    // A REAL file one change dir away — the old reader would stat it and say present.
    const sibling = path.join(repo, "openspec", "changes", "other", "notes", "diff.md");
    fs.mkdirSync(path.dirname(sibling), { recursive: true });
    fs.writeFileSync(sibling, "diff --git a/y b/y\n");

    const ESCAPE = "../other/notes/diff.md";
    assert.equal(changeArtifactPath({ changeId: "flowpipe", path: ESCAPE, repo }), null);
    assert.equal(artifactExistsInChangeDir(ESCAPE, { changeId: "flowpipe", repo }), false);
    // An absolute path is not a change-relative artifact either.
    assert.equal(artifactExistsInChangeDir(sibling, { changeId: "flowpipe", repo }), false);
    // The change id itself is one directory segment, never a traversal.
    assert.equal(changeArtifactPath({ changeId: "../flowpipe", path: ARTIFACT, repo }), null);
    assert.equal(artifactExistsInChangeDir(ARTIFACT, { changeId: "../flowpipe", repo }), false);

    // Control: the same reader still releases a file that IS inside the change dir.
    fs.mkdirSync(path.join(changeDir, "notes"), { recursive: true });
    fs.writeFileSync(path.join(changeDir, ARTIFACT), "diff --git a/x b/x\n");
    assert.equal(artifactExistsInChangeDir(ARTIFACT, { changeId: "flowpipe", repo }), true);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("REAL ledger + REAL disk: production reader releases, deleting the file holds it queued", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-artifact-e2e-"));
  try {
    const repo = path.join(root, "repo");
    const abs = changeArtifactPath({ changeId: "flowpipe", path: ARTIFACT, repo });
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, "diff --git a/x b/x\n");

    configureWaveLedgerDb(path.join(root, "fleet.db"));
    const waveId = createWave({
      capacity: 5,
      customId: `artifact-e2e-${process.pid}-${Date.now()}`,
    }).waveId;
    const base = { waveId, repo, baseSha: "abc123", branch: "lane", changeId: "flowpipe" };
    createTask({
      ...base,
      taskId: UP,
      fileWhitelist: [ARTIFACT],
      acceptance: [{ id: "up", kind: "command-succeeds", command: "true" }],
      card: { source: { tide: {} } },
    });
    getWaveDb().prepare("UPDATE task_ledger SET status = 'blocked' WHERE task_id = ?").run(UP);
    const downId = "bl-flowpipe--1.2";
    createTask({
      ...base,
      taskId: downId,
      needs: [UP],
      fileWhitelist: [],
      acceptance: [{ id: "pair", kind: "file-contains", target: ARTIFACT, expect: "diff" }],
      card: { source: { tide: { artifactNeeds: [{ task: UP, via: "artifact", path: ARTIFACT }] } } },
    });

    const events = [];
    const sweep = () => offerQueuedCards({
      waveId,
      listTaskLedger,
      offerTask,
      // Production's own composition: base card predicate, artifact edges
      // bound per asking card, and the REAL filesystem reader as the oracle.
      needsSatisfied: makeNeedsSatisfied({ getTask, listTaskEvents: () => [], latestGateEvent: () => null }),
      getTask,
      artifactExists: artifactExistsInChangeDir,
      recordEvent: (taskId, kind, opts) => events.push({ taskId, kind, ...opts }),
    });

    const first = sweep();
    assert.deepEqual(first.offered, [downId], "the file on the real disk must release the blocked upstream");
    assert.equal(getTask(downId).status, "offered");
    assert.equal(
      events.find((e) => e.kind === "task.needs_paired_by_artifact" && e.taskId === downId)?.detail.paths[0],
      ARTIFACT,
    );

    // Same row, same reader, one real delete: the artifact is now gone.
    getWaveDb().prepare("UPDATE task_ledger SET status = 'queued' WHERE task_id = ?").run(downId);
    fs.rmSync(abs);
    const second = sweep();
    assert.deepEqual(second.offered, []);
    assert.equal(getTask(downId).status, "queued");
    assert.deepEqual(second.pending.find((p) => p.taskId === downId)?.missingArtifacts, [
      { path: ARTIFACT, reason: "artifact_missing" },
    ]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// ── Production wiring (card gate `artifact-reader-wired`) ─────────────────────
// The card's second judge is a `file-contains` on the literal `via=artifact`.
// That string lives in prose: of six hits in `scripts/tide-run-backlog.mjs`,
// four are comments. The gate would therefore stay green if the production call
// site stopped passing the reader and the whole artifact branch became dead
// code. This test pins the CALL SITE instead of the prose: the one sweep the
// scheduler runs every round must bind the real disk reader.
//
// Pure over the source text, so the negative case below can hand it a mutated
// block and watch the same predicate fire red.

/** Drop full-line comments: a comment that mentions the binding is not a binding. */
function codeOnly(block) {
  return block.split("\n").filter((line) => !line.trim().startsWith("//")).join("\n");
}

/** Does this `offerQueuedCards({...})` block bind the production reader in code? */
function bindsRealReader(block) {
  return /artifactExists\s*:\s*artifactExistsInChangeDir\b/.test(codeOnly(block));
}

/**
 * All `offerQueuedCards({` CALL argument blocks, brace-balanced from the opening
 * `{`. The declaration (`export function offerQueuedCards({`) matches the same
 * needle and is skipped by look-behind: it has no caller and therefore no
 * `artifactExists` binding to check.
 */
function offerCallBlocks(source) {
  const needle = "offerQueuedCards({";
  const blocks = [];
  let at = source.indexOf(needle);
  while (at !== -1) {
    const open = source.indexOf("{", at);
    let depth = 0;
    let i = open;
    for (; i < source.length; i += 1) {
      if (source[i] === "{") depth += 1;
      else if (source[i] === "}") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    if (!/function\s+$/.test(source.slice(Math.max(0, at - 24), at))) {
      blocks.push(source.slice(open, i + 1));
    }
    at = source.indexOf(needle, i + 1);
  }
  return blocks;
}

test("WIRING: the round sweep passes artifactExistsInChangeDir into offerQueuedCards", () => {
  const source = fs.readFileSync(new URL("./tide-run-backlog.mjs", import.meta.url), "utf8");
  const blocks = offerCallBlocks(source);
  assert.equal(
    blocks.length,
    1,
    "exactly one offerQueuedCards call site in the scheduler — a second, unbound one would be a silent bypass",
  );
  const [block] = blocks;
  assert.equal(bindsRealReader(block), true, "the sweep must bind the REAL disk reader, not a stub or a comment");
  assert.match(codeOnly(block), /\bgetTask\b/, "upstream rows must be readable for the declaration check");
  assert.match(codeOnly(block), /recordEvent:/, "a held card must leave a ledger event, not a silent wait");

  // NEGATIVE: the same predicate on a block with the binding removed goes red.
  // Without this, the assertion above could be a tautology over a comment.
  const broken = block.replace("artifactExists: artifactExistsInChangeDir", "artifactExists: null");
  assert.notEqual(broken, block, "the mutation must actually change the block");
  assert.equal(bindsRealReader(broken), false, "a null reader must not pass the wiring check");

  // NEGATIVE: a comment naming the binding is not a binding (the old file-contains
  // gate's blind spot, exercised on the same predicate).
  const commented = "{\n  // artifactExists: artifactExistsInChangeDir\n  needsSatisfied,\n}";
  assert.equal(bindsRealReader(commented), false, "prose must not satisfy the wiring check");
});
