// ── tide-regate --ci-snapshot pin tests (gate-snapshot-pin-discipline 2.2) ───
//
// `--ci-snapshot` used to pin the CI judge to ANY snapshot that was green,
// without ever proving the snapshot contains the judged commit. The measured
// 2026-12-12 shape: public snapshot e294591eb names base 2440f93fa, which is an
// ANCESTOR of collection HEAD d764789bf — the green is about an OLDER tree.
// That is `base_of` and must be refused (exit 2, no `task.gate`, no settle),
// while `covers` (J ≤ B) may pass with the four-field `snapshotPin` filed.
//
// Every arm runs the REAL script against a REAL sqlite ledger fixture and the
// repo's REAL git objects — no mocked gate. `TIDE_CI_VERDICT_FILE` plays the
// snapshot's CI run (the probe precedence gateProbesOf already uses); the base
// is given with `--ci-snapshot-base`, so no arm needs `gh` or the network. The
// one arm that must prove "base unreadable" puts a failing `gh` shim first on
// PATH instead of hitting GitHub.
//
// Run: node --test scripts/test-tide-regate-snapshot-pin.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(scriptDir, "..");
const SCRIPT = path.join(scriptDir, "tide-regate.mjs");
const SETTLE = path.join(scriptDir, "settle-collected.mjs");
const LEDGER = path.join(REPO, "lib", "wave-ledger.js");

// Real objects from this repo (same three arms as server/tide-snapshot-pin.test.js):
//   snapshot commit e294591eb  subject: "snapshot: paas gitee/main 2440f93fa"
//   base 2440f93fa             is an ANCESTOR of d764789bf → base_of (refuse)
//   b40ebe6ff                  is an ANCESTOR of 2440f93fa → covers (may pass)
const SNAPSHOT_COMMIT = "e294591eb8865fa440fa1e52aea22d117a08e4fc";
const SNAPSHOT_BASE = "2440f93fa5cc45b991cf1010fdf5e7783d5c86eb";
const JUDGED_HEAD = "d764789bf2c5a49e80551b548ece85b3c5f90981";
const JUDGED_OLD = "b40ebe6ff8cc5e08d37558e700b378c84b693ad3";

// A REAL unrelated pair: the two parents of this branch's merge base commit
// (516985cee = Merge origin/integrate/tide into drive/gate-snapshot-).
//   git merge-base --is-ancestor <A> <B> → rc=1
//   git merge-base --is-ancestor <B> <A> → rc=1
// Both are ancestors of HEAD, so `--merged` accepts either as the judged sha.
const UNRELATED_A = "1dae67adee618b73cc6a32fee6ae569148b97502";
const UNRELATED_B = "9e656d3efd4093be51dceaf146f0c12e818de817";

function hasCommit(sha) {
  return spawnSync("git", ["-C", REPO, "cat-file", "-e", `${sha}^{commit}`], { encoding: "utf8" }).status === 0;
}

const REAL_DATA = hasCommit(SNAPSHOT_BASE) && hasCommit(JUDGED_HEAD) && hasCommit(JUDGED_OLD);
// The snapshot commit e294591eb lives in the PUBLIC repo's snapshot line, not
// in gitee/main's history: a fresh CI checkout of a branch has the base and the
// judged shas above, but not the snapshot object itself. Arms that make git
// canonicalise the snapshot sha locally (or read its subject from the object
// store) therefore need this extra precondition — without it they demanded a
// local commit they never checked for and CI went red on "not a commit" while
// a full dev clone (which also carries github refs) stayed green.
const SNAPSHOT_OBJECT_LOCAL = REAL_DATA && hasCommit(SNAPSHOT_COMMIT);

/**
 * A real ledger (temp file) with one queued implement card. The acceptance
 * criterion is deliberately unsatisfiable: the gate then cannot reach `pass`,
 * so `--dry-run`-free arms write their `task.gate` event and settle nothing —
 * exactly the observable the pin has to show up in.
 */
async function makeFixture({ taskId, baseSha }) {
  const dir = mkdtempSync(path.join(tmpdir(), "regate-pin-"));
  const dbFile = path.join(dir, "tide.db");
  const ledger = await import(LEDGER);
  ledger.configureWaveLedgerDb(dbFile);
  const wave = ledger.createWave({ customId: `wave-pin-${taskId}` });
  ledger.createTask({
    taskId,
    waveId: wave.waveId,
    changeId: "gate-snapshot-pin-discipline",
    repo: REPO,
    baseSha,
    branch: "drive/gate-snapshot-",
    fileWhitelist: ["scripts/"],
    acceptance: [{ id: "fixture-red", kind: "file-contains", target: "scripts/tide-regate.mjs", expect: "never-this-token" }],
    kind: "implement",
  });
  ledger.closeWaveDb();
  const verdictFile = path.join(dir, "ci-verdict.json");
  writeFileSync(verdictFile, JSON.stringify({ status: "pass", runId: 1, url: null, reason: "fixture: CI success" }));
  return { dir, dbFile, verdictFile };
}

function runRegate(args, { dir, dbFile, verdictFile }, extraEnv = {}) {
  const res = spawnSync(process.execPath, [SCRIPT, ...args, "--db", dbFile], {
    cwd: dir, // keep the verifier note + openspec root inside the temp fixture
    encoding: "utf8",
    timeout: 120_000,
    env: { ...process.env, TIDE_DB: dbFile, TIDE_CI_VERDICT_FILE: verdictFile, ...extraEnv },
  });
  return { code: res.status, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

function gateEvents(dbFile, taskId) {
  const Database = require("better-sqlite3");
  const db = new Database(dbFile, { readonly: true });
  try {
    return db.prepare("SELECT detail FROM task_events WHERE task_id = ? AND kind = 'task.gate' ORDER BY at").all(taskId)
      .map((r) => JSON.parse(r.detail));
  } finally {
    db.close();
  }
}

/** The task's ledger status — a refused pin must leave it untouched. */
function taskStatus(dbFile, taskId) {
  const Database = require("better-sqlite3");
  const db = new Database(dbFile, { readonly: true });
  try {
    return db.prepare("SELECT status FROM task_ledger WHERE task_id = ?").get(taskId)?.status ?? null;
  } finally {
    db.close();
  }
}

function cleanup(fx) {
  rmSync(fx.dir, { recursive: true, force: true });
}

// ── 1. base_of: the measured failure shape is refused before the gate ───────

test("base_of: older snapshot base is refused with exit 2, both shas named, no task.gate event", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  const fx = await makeFixture({ taskId: "pin-base-of", baseSha: JUDGED_HEAD });
  try {
    const r = runRegate(["pin-base-of", "--merged", JUDGED_HEAD, "--ci-snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base", SNAPSHOT_BASE], fx);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /relation=base_of/);
    // Both shas named in full so an operator can re-run the ancestor query.
    assert.ok(r.out.includes(JUDGED_HEAD), `judged sha missing from refusal:\n${r.out}`);
    assert.ok(r.out.includes(SNAPSHOT_BASE), `snapshot base sha missing from refusal:\n${r.out}`);
    assert.match(r.out, /remedy:/);
    assert.deepEqual(gateEvents(fx.dbFile, "pin-base-of"), [], "a refused pin must not write a task.gate event");
    // Spec delta scenario: "任务状态不变" — the refusal is before any ledger write.
    assert.equal(taskStatus(fx.dbFile, "pin-base-of"), "queued", "a refused pin must leave the task status untouched");
  } finally {
    cleanup(fx);
  }
});

// ── 1b. unrelated: neither is an ancestor — refused, both shas named ───────

const UNRELATED_DATA = hasCommit(UNRELATED_A) && hasCommit(UNRELATED_B);

test("unrelated: a snapshot base that is neither ancestor nor descendant is refused with exit 2", { skip: !UNRELATED_DATA && "repo object store lacks the merge-parent pair" }, async () => {
  // The fixture card is anchored AT the judged commit so the merge diff is
  // empty (a supported fact: baseSha == mergedSha). The arm judges the pin,
  // not the file walk — a cross-merge base would spawn one `git cat-file` per
  // changed file (measured: 57s for this repo's integrate merge).
  const fx = await makeFixture({ taskId: "pin-unrelated", baseSha: UNRELATED_A });
  try {
    const r = runRegate(["pin-unrelated", "--merged", UNRELATED_A, "--ci-snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base", UNRELATED_B], fx);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /relation=unrelated/);
    assert.ok(r.out.includes(UNRELATED_A), `judged sha missing from refusal:\n${r.out}`);
    assert.ok(r.out.includes(UNRELATED_B), `snapshot base sha missing from refusal:\n${r.out}`);
    assert.deepEqual(gateEvents(fx.dbFile, "pin-unrelated"), [], "an unrelated snapshot must not write a task.gate event");
    assert.equal(taskStatus(fx.dbFile, "pin-unrelated"), "queued");
  } finally {
    cleanup(fx);
  }
});

// ── 2. covers: proven containment files the four-field pin and may pass ────

test("covers: proven containment writes snapshotPin {snapshotSha,snapshotBaseSha,judgedSha,relation} into ci evidence", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  const fx = await makeFixture({ taskId: "pin-covers", baseSha: JUDGED_OLD });
  try {
    const r = runRegate(["pin-covers", "--merged", JUDGED_OLD, "--ci-snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base", SNAPSHOT_BASE], fx);
    assert.notEqual(r.code, 3, `tool must not crash:\n${r.out}`);
    assert.match(r.out, /relation=covers/);
    const events = gateEvents(fx.dbFile, "pin-covers");
    assert.equal(events.length, 1, "the gate event must be written once");
    const ci = events[0].checks.find((c) => c.id === "ci");
    assert.ok(ci, "ci check present");
    assert.equal(ci.status, "pass");
    assert.deepEqual(ci.evidence.snapshotPin, {
      snapshotSha: SNAPSHOT_COMMIT,
      snapshotBaseSha: SNAPSHOT_BASE,
      judgedSha: JUDGED_OLD,
      relation: "covers",
    });
  } finally {
    cleanup(fx);
  }
});

// ── 3. equal: the snapshot IS the judged commit, same pin shape ─────────────

test("equal: snapshot base == judged commit is adopted with relation equal", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  const fx = await makeFixture({ taskId: "pin-equal", baseSha: JUDGED_OLD });
  try {
    const r = runRegate(["pin-equal", "--merged", SNAPSHOT_BASE, "--ci-snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base", SNAPSHOT_BASE], fx);
    assert.notEqual(r.code, 3, `tool must not crash:\n${r.out}`);
    assert.match(r.out, /relation=equal/);
    const events = gateEvents(fx.dbFile, "pin-equal");
    const ci = events[0]?.checks.find((c) => c.id === "ci");
    assert.equal(ci?.status, "pass");
    assert.equal(ci?.evidence.snapshotPin.relation, "equal");
    assert.equal(ci?.evidence.snapshotPin.snapshotBaseSha, SNAPSHOT_BASE);
  } finally {
    cleanup(fx);
  }
});

// ── 3b. the pin rides EVERY snapshot-based judgement, not only greens ──────
//
// Req 3 of the delta is about the judgement, not about the green: "每条以快照
// CI 为依据的 gate 判定 SHALL 把 snapshotPin 写入". The natural fail-open here is
// a probe that attaches the four fields only when it answers `pass` — the audit
// trail then loses `which tree was weighed` exactly on the runs an auditor has
// to re-examine (`unknown`). A proven relation with a snapshot CI that never
// produced a verdict must therefore still file the full pin.

test("covers proven but the snapshot CI carries no verdict: ci unknown, pin still filed", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  const fx = await makeFixture({ taskId: "pin-covers-nogreen", baseSha: JUDGED_OLD });
  try {
    // The snapshot's run is still queued, so the verdict file carries no
    // pass|fail: buildCiProbe answers `unknown` without inventing a green.
    writeFileSync(fx.verdictFile, JSON.stringify({ status: "queued", runId: null, url: null, reason: "fixture: run still queued" }));
    const r = runRegate(["pin-covers-nogreen", "--merged", JUDGED_OLD, "--ci-snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base", SNAPSHOT_BASE], fx);
    assert.notEqual(r.code, 3, `tool must not crash:\n${r.out}`);
    // The relation is proven, so the pin is not refused — only the CI word is unknown.
    assert.match(r.out, /relation=covers/);
    const events = gateEvents(fx.dbFile, "pin-covers-nogreen");
    assert.equal(events.length, 1, "a proven pin must still run the gate once");
    const ci = events[0].checks.find((c) => c.id === "ci");
    assert.ok(ci, "ci check present");
    assert.equal(ci.status, "unknown", "a snapshot run with no verdict is never a pass");
    assert.deepEqual(ci?.evidence?.snapshotPin, {
      snapshotSha: SNAPSHOT_COMMIT,
      snapshotBaseSha: SNAPSHOT_BASE,
      judgedSha: JUDGED_OLD,
      relation: "covers",
    }, "a non-pass judgement must still name which tree was weighed and which commit was judged");
    assert.equal(taskStatus(fx.dbFile, "pin-covers-nogreen"), "queued", "an unknown ci must not settle the card");
  } finally {
    cleanup(fx);
  }
});

// ── 4. unproven: unreadable base refuses, never guesses a baseline ──────────

test("unproven: an unreadable snapshot subject refuses (exit 2) and points at --ci-snapshot-base", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  const fx = await makeFixture({ taskId: "pin-unproven", baseSha: JUDGED_OLD });
  try {
    // A failing `gh` first on PATH: the read fails exactly like an offline host.
    const shimDir = path.join(fx.dir, "bin");
    execFileSync("mkdir", ["-p", shimDir]);
    writeFileSync(path.join(shimDir, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const r = runRegate(["pin-unproven", "--merged", JUDGED_OLD, "--ci-snapshot", SNAPSHOT_COMMIT], fx, {
      PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ""}`,
    });
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /snapshot base unproven/);
    assert.match(r.out, /--ci-snapshot-base/);
    assert.ok(r.out.includes(JUDGED_OLD), `judged sha missing from refusal:\n${r.out}`);
    assert.deepEqual(gateEvents(fx.dbFile, "pin-unproven"), []);
    assert.equal(taskStatus(fx.dbFile, "pin-unproven"), "queued", "an unproven base must leave the task status untouched");
  } finally {
    cleanup(fx);
  }
});

// ── 6b. the pin filed into a permanent event must name EXACT commits ────────
//
// Req 3 of the delta: an audit reader must be able to tell WHICH tree went
// green. A 9-character spelling copied from the command line into the event is
// not that handle — the same prefix can name a different commit in another
// clone (called out in server/tide-snapshot-pin.js), and a ref (`HEAD`,
// `gitee/main`) is exactly the moving target this change pins down. Every sha
// that participates in the relation query runs against THIS repo's object
// store, so each one is canonicalised from a real git object or refused.

test("short sha spellings are canonicalised from local git objects before the pin is filed", { skip: !SNAPSHOT_OBJECT_LOCAL && "this clone lacks the public snapshot object e294591eb (it is not on gitee/main)" }, async () => {
  const fx = await makeFixture({ taskId: "pin-short-sha", baseSha: JUDGED_OLD });
  try {
    // Offline on purpose: with `gh` failing, the ONLY way to canonicalise is a
    // real local git object — which is also the store the relation is judged in.
    const shimDir = path.join(fx.dir, "bin");
    execFileSync("mkdir", ["-p", shimDir]);
    writeFileSync(path.join(shimDir, "gh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const r = runRegate(
      ["pin-short-sha", "--merged", JUDGED_OLD.slice(0, 9), "--ci-snapshot", SNAPSHOT_COMMIT.slice(0, 9), "--ci-snapshot-base", SNAPSHOT_BASE.slice(0, 9)],
      fx,
      { PATH: `${shimDir}${path.delimiter}${process.env.PATH ?? ""}` },
    );
    assert.notEqual(r.code, 3, `tool must not crash:\n${r.out}`);
    assert.match(r.out, /relation=covers/);
    const ci = gateEvents(fx.dbFile, "pin-short-sha")[0]?.checks.find((c) => c.id === "ci");
    assert.equal(ci?.status, "pass");
    // The four fields are full 40-char shas, never the 9-char text typed here.
    assert.deepEqual(ci?.evidence?.snapshotPin, {
      snapshotSha: SNAPSHOT_COMMIT,
      snapshotBaseSha: SNAPSHOT_BASE,
      judgedSha: JUDGED_OLD,
      relation: "covers",
    }, "a permanent gate event must name exact commits");
  } finally {
    cleanup(fx);
  }
});

test("a base that is not one exact commit here is refused, naming the value as typed", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  // Two real shapes of "not an exact commit": a well-formed sha whose object is
  // absent, and a ref that resolves to a commit but moves under the reader.
  const NO_OBJECT = "0000000000000000000000000000000000000000";
  for (const bad of [NO_OBJECT, "HEAD"]) {
    const fx = await makeFixture({ taskId: "pin-bad-base", baseSha: JUDGED_OLD });
    try {
      const r = runRegate(["pin-bad-base", "--merged", JUDGED_OLD, "--ci-snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base", bad], fx);
      assert.equal(r.code, 2, `--ci-snapshot-base ${bad} must be refused:\n${r.out}`);
      assert.ok(r.out.includes(bad), `refusal must name the rejected value (base=${bad}):\n${r.out}`);
      assert.match(r.out, /not a commit/, `refusal must say the object is unreadable, not blame coverage:\n${r.out}`);
      assert.deepEqual(gateEvents(fx.dbFile, "pin-bad-base"), [], `a refused base must not write a task.gate event (base=${bad})`);
      assert.equal(taskStatus(fx.dbFile, "pin-bad-base"), "queued");
    } finally {
      cleanup(fx);
    }
  }
});

// ── 6c. an explicit base cannot relabel the tree the snapshot really has ────
//
// `--ci-snapshot-base` is a CALLER claim about which tree went green, and
// settle-collected forwards ONE base to a whole batch — the exact shape where
// the snapshot moves on and the base stays behind. When the snapshot commit is
// itself readable here, its subject is authoritative: a base that disagrees
// would file a green for a tree the snapshot never contained, so the pin must
// refuse rather than record the caller's tree as the audit handle.

test("an explicit --ci-snapshot-base that disagrees with the snapshot's own subject is refused", { skip: !SNAPSHOT_OBJECT_LOCAL && "this clone lacks the public snapshot object e294591eb (its subject is unreadable here)" }, async () => {
  const fx = await makeFixture({ taskId: "pin-base-lie", baseSha: JUDGED_OLD });
  try {
    // e294591eb's subject names 2440f93fa. b40ebe6ff is a DIFFERENT commit that
    // happens to cover the judged sha, so before this guard the run answered
    // relation=equal and filed snapshotBaseSha=b40ebe6ff — a pin naming a tree
    // the snapshot does not contain, i.e. an unreproducible green.
    const r = runRegate(["pin-base-lie", "--merged", JUDGED_OLD, "--ci-snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base", JUDGED_OLD], fx);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /snapshot base disagrees/, `the refusal must say the base contradicts the snapshot:\n${r.out}`);
    assert.ok(r.out.includes(SNAPSHOT_BASE), `the snapshot's own base missing from refusal:\n${r.out}`);
    assert.ok(r.out.includes(JUDGED_OLD), `the stated base missing from refusal:\n${r.out}`);
    assert.match(r.out, /remedy:/);
    assert.deepEqual(gateEvents(fx.dbFile, "pin-base-lie"), [], "a contradictory base must not write a task.gate event");
    assert.equal(taskStatus(fx.dbFile, "pin-base-lie"), "queued");
  } finally {
    cleanup(fx);
  }
});

test("a snapshot absent from this repo still takes an explicit base (offline mirror is not overblocked)", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  const FOREIGN = "cd".repeat(20); // 40-char sha no local object backs
  assert.equal(hasCommit(FOREIGN), false, "fixture drifted: the foreign sha is expected to be absent locally");
  const fx = await makeFixture({ taskId: "pin-foreign-snapshot", baseSha: JUDGED_OLD });
  try {
    // No readable subject ⇒ no claim to contradict. The relation is still
    // proven against a real local base, so an offline settle keeps working.
    const r = runRegate(["pin-foreign-snapshot", "--merged", JUDGED_OLD, "--ci-snapshot", FOREIGN, "--ci-snapshot-base", SNAPSHOT_BASE], fx);
    assert.notEqual(r.code, 3, `tool must not crash:\n${r.out}`);
    assert.match(r.out, /relation=covers/);
    const ci = gateEvents(fx.dbFile, "pin-foreign-snapshot")[0]?.checks.find((c) => c.id === "ci");
    assert.equal(ci?.status, "pass");
    assert.equal(ci?.evidence?.snapshotPin?.snapshotSha, FOREIGN);
    assert.equal(ci?.evidence?.snapshotPin?.snapshotBaseSha, SNAPSHOT_BASE);
  } finally {
    cleanup(fx);
  }
});

// ── 7. flag hygiene: the base flag cannot pretend to move the judge ─────────

test("--ci-snapshot-base without --ci-snapshot is refused, not silently ignored", async () => {
  const fx = await makeFixture({ taskId: "pin-orphan-base", baseSha: JUDGED_OLD });
  try {
    const r = runRegate(["pin-orphan-base", "--merged", JUDGED_OLD, "--ci-snapshot-base", SNAPSHOT_BASE], fx);
    assert.equal(r.code, 2, r.out);
    assert.match(r.out, /--ci-snapshot-base requires --ci-snapshot/);
    assert.deepEqual(gateEvents(fx.dbFile, "pin-orphan-base"), []);
  } finally {
    cleanup(fx);
  }
});

// ── 6. batch settle forwards the base (wiring, not a claim about GitHub) ────

test("settle-collected forwards --ci-snapshot-base to every regate it launches", () => {
  // Comment lines are stripped first: a prose mention of the flag must not
  // satisfy a wiring check (the includes-shape criterion is satisfied by the
  // docs written next to it).
  const src = readFileSync(SETTLE, "utf8").replace(/^\s*\/\/.*$/gm, "");
  assert.match(src, /arg\("ci-snapshot-base", null\)/, "the batch must read the base flag");
  assert.match(src, /args\.push\("--ci-snapshot-base", ciSnapshotBase\)/, "the base must reach tide-regate's argv");
  // Still pinned per task: the forwarded flag must ride the same argv as the
  // snapshot pin itself, or a batch could pin one and base the other.
  const pin = src.indexOf('"--ci-snapshot", snapshotFull');
  const base = src.indexOf('args.push("--ci-snapshot-base", ciSnapshotBase)');
  assert.ok(pin > 0 && base > pin, "base forwarding sits after the pin in the same argv build");
});

// ── 8. a pin flag with NO value cannot silently unpin ──────────────────────
//
// `--ci-snapshot "$SNAP"` with SNAP unset expands to a bare flag at argv end
// (or to an empty token). `arg()` then reads null/"" and the `if (ciSnapshot)`
// block is skipped ENTIRELY: the CI judge drops back to the moving gitee/main
// fallback while the command still looks pinned — a green from a DIFFERENT
// tree, adopted without any relation proof. The pin is a hard argument: refuse
// (exit 2) before the ledger is touched, and name the flag.

test("--ci-snapshot with no value is refused, not silently dropped to the moving fallback", { skip: !REAL_DATA && "repo object store lacks the 2026-12-12 shas" }, async () => {
  const fx = await makeFixture({ taskId: "pin-empty-snapshot", baseSha: JUDGED_OLD });
  try {
    // The `$SNAP`-unset shape really trails argv, so this arm is spawned raw:
    // runRegate appends `--db`, which would otherwise become the flag's "value".
    const trailing = spawnSync(process.execPath, [SCRIPT, "pin-empty-snapshot", "--merged", JUDGED_OLD, "--ci-snapshot"], {
      cwd: fx.dir,
      encoding: "utf8",
      timeout: 120_000,
      env: { ...process.env, TIDE_DB: fx.dbFile, TIDE_CI_VERDICT_FILE: fx.verdictFile },
    });
    const arms = [
      { label: "trailing (shell var unset)", code: trailing.status, out: `${trailing.stdout ?? ""}${trailing.stderr ?? ""}` },
      { label: "empty token", ...runRegate(["pin-empty-snapshot", "--merged", JUDGED_OLD, "--ci-snapshot", ""], fx) },
      { label: "next flag swallowed", ...runRegate(["pin-empty-snapshot", "--merged", JUDGED_OLD, "--ci-snapshot", "--dry-run"], fx) },
    ];
    for (const arm of arms) {
      assert.equal(arm.code, 2, `--ci-snapshot with no value (${arm.label}) must be refused, not unpinned:\n${arm.out}`);
      assert.match(arm.out, /--ci-snapshot: missing value/, `the refusal must name the flag (${arm.label}):\n${arm.out}`);
    }
    assert.deepEqual(gateEvents(fx.dbFile, "pin-empty-snapshot"), [], "a valueless pin flag must not run the gate at all");
    assert.equal(taskStatus(fx.dbFile, "pin-empty-snapshot"), "queued");
  } finally {
    cleanup(fx);
  }
});

test("settle-collected refuses --ci-snapshot-base with no value instead of settling with an unstated base", () => {
  // Trailing flag: before the guard the batch read null, proceeded to query the
  // snapshot's CI, and every regate silently re-derived the base (or refused
  // per task) — the operator's stated base vanished without a word.
  const res = spawnSync(process.execPath, [SETTLE, "--snapshot", SNAPSHOT_COMMIT, "--ci-snapshot-base"], {
    encoding: "utf8",
    timeout: 30_000,
  });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  assert.equal(res.status, 2, out);
  assert.match(out, /--ci-snapshot-base: missing value/, out);
});
