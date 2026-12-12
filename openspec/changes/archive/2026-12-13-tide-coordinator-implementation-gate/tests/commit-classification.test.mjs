// tide-coordinator-implementation-gate — 协调者代实施的可判闸（1.1 判据 + 1.2 CLI）
//
// Two evidence layers, both against the REAL code (no re-typed copies):
//   1. the pure classifier: three classes one example each (lane-worker /
//      coordinator-override / orphan) + one mixed range, plus the SCOPE guard
//      (openspec/docs commits are the coordinator's face, never orphans) and the
//      merge rule (a hand-resolved source conflict is shown, never failed);
//   2. the real CLI on a real temp git repo — `--since <ref> --head <ref>` over
//      actual commits: orphan ⇒ exit 1 and the sha named, override ⇒ exit 0 and
//      listed, nothing to judge (empty range) ⇒ exit 2, never a false green.
//
// Run: node --test openspec/changes/tide-coordinator-implementation-gate/tests/commit-classification.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const REPO = path.resolve(HERE, "../../../..");
const PROBE = path.join(REPO, "scripts", "probe-role-dispatch-compliance.mjs");

const {
  classifyCommit,
  classifyRange,
  isSourcePath,
  laneTaskIdOf,
  overrideReasonOfMessage,
  parseGitLog,
} = await import(PROBE);

// ── pure: the three classes, one example each ──────────────────────────────

test("pure: a source commit with tide(<taskId>) is lane-worker, and the id survives", () => {
  const c = classifyCommit({
    sha: "a".repeat(40),
    author: "tide-implementer",
    subject: "tide(t-abc123): tide-coordinator-implementation-gate 交付",
    files: ["scripts/probe-role-dispatch-compliance.mjs"],
  });
  assert.equal(c.kind, "lane-worker");
  assert.equal(c.taskId, "t-abc123");
  assert.deepEqual(c.sourceFiles, ["scripts/probe-role-dispatch-compliance.mjs"]);
});

test("pure: a source commit with a REASONED coordinator-override is allowed and stays listed", () => {
  const c = classifyCommit({
    sha: "b".repeat(40),
    author: "Claude Code",
    subject: "fix(gate): not_applicable 消费侧三联动",
    body: "止血：lane 空位，用户在等。\n\ncoordinator-override: 磁盘事故恢复，无 lane 可派",
    files: ["server/tide-gate.js", "lib/wave-ledger.js"],
  });
  assert.equal(c.kind, "coordinator-override");
  assert.equal(c.reason, "磁盘事故恢复，无 lane 可派");
});

test("pure: a source commit with neither is an orphan (the drift this gate names)", () => {
  const c = classifyCommit({
    sha: "c".repeat(40),
    author: "Claude Code",
    subject: "fix(kernel+cron): paused 行不进 working + resumeJob 写活记录",
    files: ["cron.js", "packages/facet-kernel/src/work.js"],
  });
  assert.equal(c.kind, "orphan");
  assert.match(c.reason, /neither a tide\(<taskId>\) subject nor a coordinator-override reason/);
  assert.deepEqual(c.sourceFiles, ["cron.js", "packages/facet-kernel/src/work.js"]);
});

test("pure: a bare override assertion (no reason / Co-Authored-By only) is still an orphan, and says why", () => {
  const bare = classifyCommit({
    subject: "fix: x",
    body: "coordinator-override:",
    files: ["server/a.js"],
  });
  assert.equal(bare.kind, "orphan");
  assert.match(bare.reason, /WITHOUT a reason/);

  const coAuthor = classifyCommit({ subject: "fix: y", body: "Co-Authored-By: coordinator", files: ["server/a.js"] });
  assert.equal(coAuthor.kind, "orphan");
  assert.match(coAuthor.reason, /WITHOUT a reason/);

  assert.equal(overrideReasonOfMessage("coordinator-override:   "), null, "空白理由不是理由");
  assert.equal(overrideReasonOfMessage("coordinator-override：全角冒号也认"), "全角冒号也认");
});

// ── pure: the scope guard — openspec/docs are the coordinator's face ───────

test("pure: docs-only commits are never orphans (判据面覆盖源码，不是所有提交)", () => {
  assert.equal(isSourcePath("openspec/changes/x/tasks.md"), false);
  assert.equal(isSourcePath("openspec/changes/x/tests/a.test.mjs"), false);
  assert.equal(isSourcePath("docs/registry-maintenance.md"), false);
  assert.equal(isSourcePath("README.md"), false);
  assert.equal(isSourcePath("cron.js"), true);
  assert.equal(isSourcePath("package.json"), true);
  assert.equal(isSourcePath(".githooks/pre-push"), true);

  const c = classifyCommit({
    subject: "docs(openspec): 立项",
    files: ["openspec/changes/tide-coordinator-implementation-gate/proposal.md", "docs/registry-maintenance.md"],
  });
  assert.equal(c.kind, "docs-only");
  assert.deepEqual(c.sourceFiles, []);
});

// ── pure: merges are shown, never failed ───────────────────────────────────

test("pure: a merge that resolved source conflicts is listed but does not fail the range", () => {
  const raw = {
    sha: "d".repeat(40),
    subject: "Merge branch 'tide/x' into integrate/tide",
    parents: ["1".repeat(40), "2".repeat(40)],
    files: ["lib/wave-ledger.js", "openspec/changes/x/tasks.md"],
  };
  assert.equal(classifyCommit(raw).kind, "merge");

  const r = classifyRange([raw]);
  assert.equal(r.verdict, "pass", "合并是协调者本职，不能因为手解冲突就把闸变红");
  assert.equal(r.mergeSourceEdits.length, 1);
  assert.deepEqual(r.mergeSourceEdits[0].sourceFiles, ["lib/wave-ledger.js"]);
});

// ── pure: mixed range ──────────────────────────────────────────────────────

test("pure: mixed range — only the orphan is named, every other class is counted", () => {
  const commits = [
    { sha: "1".repeat(40), author: "tide-implementer", subject: "tide(t-1): a 交付", files: ["server/a.js"] },
    { sha: "2".repeat(40), author: "Claude Code", subject: "fix: b", body: "coordinator-override: hotfix", files: ["lib/b.js"] },
    { sha: "3".repeat(40), author: "Claude Code", subject: "fix: c", files: ["cron.js"] },
    { sha: "4".repeat(40), author: "Claude Code", subject: "docs: d", files: ["openspec/changes/x/tasks.md"] },
    { sha: "5".repeat(40), author: "Claude Code", subject: "Merge branch 'tide/y'", parents: ["6".repeat(40), "7".repeat(40)], files: [] },
  ];
  const r = classifyRange(commits);
  assert.equal(r.verdict, "fail");
  assert.equal(r.total, 5);
  assert.deepEqual(r.laneWorker.map((c) => c.sha), ["1".repeat(40)]);
  assert.deepEqual(r.overrides.map((c) => c.sha), ["2".repeat(40)]);
  assert.deepEqual(r.orphans.map((c) => c.sha), ["3".repeat(40)]);
  assert.equal(r.docsOnly.length, 1);
  assert.equal(r.merges.length, 1);
});

test("pure: an empty range is unknown, never green (mistyped ref must not pass)", () => {
  assert.equal(classifyRange([]).verdict, "unknown");
});

test("pure: lane marker must be a standalone token; prose mentions do not launder a commit", () => {
  assert.equal(laneTaskIdOf("tide(t-9): x 交付"), "t-9");
  assert.equal(laneTaskIdOf("feat(tide): x"), null, "`feat(tide):` 不是标记（今晚 15983e740 的形态）");
  assert.equal(laneTaskIdOf("跟进 tide(t-9): 的结论"), "t-9");
  assert.equal(laneTaskIdOf("tide(): 空 id"), null);
});

test("pure: parseGitLog reads the exact --format the reader emits", () => {
  const raw =
    "\x1e" +
    `${"a".repeat(40)}\x1f${"b".repeat(40)} ${"c".repeat(40)}\x1fClaude Code\x1fMerge branch 'x'\x1f# Conflicts:\n#\tlib/a.js\n\x1f\nlib/a.js\nopenspec/x/tasks.md\n` +
    "\x1e" +
    `${"d".repeat(40)}\x1f${"e".repeat(40)}\x1ftide-implementer\x1ftide(t-7): y 交付\x1fbody line\x1f\nserver/b.js\n`;
  const commits = parseGitLog(raw);
  assert.equal(commits.length, 2);
  assert.equal(commits[0].sha, "a".repeat(40));
  assert.equal(commits[0].parents.length, 2);
  assert.deepEqual(commits[0].files, ["lib/a.js", "openspec/x/tasks.md"], "文件清单只能来自第 6 字段，不能被 body 的 Conflicts 行污染");
  assert.equal(commits[1].author, "tide-implementer");
  assert.deepEqual(commits[1].files, ["server/b.js"]);
});

// ── real boundary: real git commits → real probe process ───────────────────

function git(repo, args) {
  const res = spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr}`);
  return res.stdout.trim();
}

function initRepo(author = "tide-implementer") {
  const dir = mkdtempSync(path.join(os.tmpdir(), "coord-impl-"));
  git(dir, ["init", "-q", "-b", "main"]);
  git(dir, ["config", "user.email", "lane@example.invalid"]);
  git(dir, ["config", "user.name", author]);
  return dir;
}

function commit(repo, file, content, message) {
  const abs = path.join(repo, file);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  git(repo, ["add", "--", file]);
  git(repo, ["commit", "-q", "-m", message]);
  return git(repo, ["rev-parse", "HEAD"]);
}

function probe(args) {
  try {
    return { code: 0, out: execFileSync(process.execPath, [PROBE, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }) };
  } catch (err) {
    return { code: err.status ?? -1, out: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
}

test("CLI: orphan named + exit 1; override and lane listed, not blocking", () => {
  const repo = initRepo();
  try {
    const base = commit(repo, "openspec/changes/x/tasks.md", "x\n", "docs(openspec): 立项");
    commit(repo, "server/a.js", "a\n", "tide(t-1): x 交付");
    const overrideSha = commit(repo, "lib/b.js", "b\n", "fix: b\n\ncoordinator-override: 磁盘事故止血");
    const orphanSha = commit(repo, "cron.js", "c\n", "fix(kernel): 手改");

    const r = probe(["--since", base, "--head", "HEAD", "--repo", repo, "--json"]);
    assert.equal(r.code, 1, r.out);
    const out = JSON.parse(r.out);
    assert.equal(out.verdict, "fail");
    assert.deepEqual(out.orphans.map((o) => o.sha), [orphanSha], "只点名真孤儿，lane/override 不许误伤");
    assert.deepEqual(out.overrides.map((o) => o.sha), [overrideSha], "override 必须列出（可见即足够）");
    assert.equal(out.overrides[0].reason, "磁盘事故止血");

    // text mode must name the sha and the file, not just say "fail"
    const text = probe(["--since", base, "--head", "HEAD", "--repo", repo]);
    assert.equal(text.code, 1);
    assert.match(text.out, new RegExp(orphanSha.slice(0, 9)));
    assert.match(text.out, /cron\.js/);
    assert.match(text.out, /override: /);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("CLI: override-only range exits 0 and still lists the override", () => {
  const repo = initRepo("Claude Code");
  try {
    const base = commit(repo, "openspec/changes/x/tasks.md", "x\n", "docs(openspec): 立项");
    commit(repo, "lib/b.js", "b\n", "fix: b\n\ncoordinator-override: lane 空位，用户在等");
    const r = probe(["--since", base, "--head", "HEAD", "--repo", repo, "--json"]);
    assert.equal(r.code, 0, r.out);
    const out = JSON.parse(r.out);
    assert.equal(out.verdict, "pass");
    assert.equal(out.overrides.length, 1, "不阻塞 != 不记录");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("CLI: a docs-only range passes and says there was nothing to judge", () => {
  const repo = initRepo("Claude Code");
  try {
    const seed = commit(repo, "openspec/changes/x/tasks.md", "x\n", "docs(openspec): 立项");
    commit(repo, "openspec/changes/x/proposal.md", "y\n", "docs(openspec): 提案");
    const r = probe(["--since", seed, "--head", "HEAD", "--repo", repo]);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /没有源码提交/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("CLI: lane-only range exits 0; an empty range exits 2 (判不出不是通过)", () => {
  const repo = initRepo();
  try {
    const seed = commit(repo, "openspec/changes/x/tasks.md", "x\n", "docs(openspec): 立项");
    commit(repo, "server/a.js", "a\n", "tide(t-2): y 交付");
    assert.equal(probe(["--since", seed, "--head", "HEAD", "--repo", repo, "--json"]).code, 0);
    const empty = probe(["--since", "HEAD", "--head", "HEAD", "--repo", repo, "--json"]);
    assert.equal(empty.code, 2, "空范围必须 unknown");
    assert.equal(JSON.parse(empty.out).verdict, "unknown");
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test("CLI: a real merge that hand-resolved a source conflict is shown, exit stays 0", () => {
  const repo = initRepo("Claude Code");
  try {
    commit(repo, "lib/a.js", "base\n", "feat: base");
    const base = git(repo, ["rev-parse", "HEAD"]);
    git(repo, ["checkout", "-q", "-b", "side"]);
    commit(repo, "lib/a.js", "side\n", "tide(t-3): side 交付");
    git(repo, ["checkout", "-q", "main"]);
    commit(repo, "lib/a.js", "main\n", "tide(t-4): main 交付");
    const merged = spawnSync("git", ["-C", repo, "merge", "side"], { encoding: "utf8" });
    assert.notEqual(merged.status, 0, "fixture must actually conflict");
    writeFileSync(path.join(repo, "lib/a.js"), "resolved by hand\n");
    git(repo, ["add", "--", "lib/a.js"]);
    git(repo, ["commit", "-q", "--no-edit"]);
    const mergeSha = git(repo, ["rev-parse", "HEAD"]);

    const r = probe(["--since", base, "--head", mergeSha, "--repo", repo, "--json"]);
    const out = JSON.parse(r.out);
    assert.equal(r.code, 0, r.out);
    assert.equal(out.verdict, "pass");
    assert.ok(
      out.mergeSourceEdits.some((m) => m.sha === mergeSha && m.sourceFiles.includes("lib/a.js")),
      "手解冲突的源码必须被点名（可见），但不进 orphan",
    );
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
