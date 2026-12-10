// ── facet init (facet-init-pack-factory 1.1 / 1.2 / 2.3 stub) ────────────────
//
//   node --test facet/cli/init.test.mjs
//
// Pins what the 1.x slice of `facet init` is allowed to claim:
//   · `--repo` / `--goal` / `--out` / `--factory` parse, and a missing value
//     throws instead of resolving `--repo` to cwd (a silent wrong-repo scan).
//   · the repo argument is a directory AND a git work tree; each failure names
//     the path it is about.
//   · the baseline is the REMOTE main: `fetch origin +…main` runs first, then
//     `rev-parse --verify origin/main`, then the tree is read from that ref.
//     A stale cached origin/main or the local work tree must not be able to
//     answer — the real-git case drives exactly that divergence.
//   · what it WOULD scan = the tracked file count and every openspec root in
//     the baseline tree (pure scanRemoteTree, unit-tested on its own).
//   · 2.3: `--factory` with the 构造师 pack absent is an ERROR before any git
//     work, never a silent "scan only"; the draft list stays empty either way.
//
// The mocked-git tests pin the call contract; the real-git test pins that the
// contract survives contact with an actual repository (a "shape really
// matches" check — a mock can only prove the mock is self-consistent).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const CLI = path.join(import.meta.dirname, "facet.js");
const { parseArgs, initRun, scanRemoteTree, FACTORY_PACKS } = await import(pathToFileURL(CLI).href);
// This suite asserts the Chinese source messages; pin the locale so a CI box
// with LANG=en does not flip them through the en catalog (the i18n test seam).
const { setLocale } = await import(pathToFileURL(path.join(import.meta.dirname, "i18n.mjs")).href);
setLocale("zh-CN");

const SHA = "0123456789abcdef0123456789abcdef01234567";
const PACK_ID = "O30LA92kq1D5uuNIBGKsZQ";

const tmp = (tag) => fs.mkdtempSync(path.join(os.tmpdir(), `facet-init-${tag}-`));
const write = (file, body) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, body);
};
const silent = () => {};
const noInstalls = async () => [];

// ── mocked git: the contract, command by command ────────────────────────────

function mockGit({ sha = SHA, paths = [], probe = "true\n/tmp/mock-repo" } = {}) {
  const calls = [];
  const runGit = async (args) => {
    calls.push(args);
    const cmd = args[0];
    if (cmd === "rev-parse" && args[1] === "--is-inside-work-tree") {
      return { code: 0, stdout: `${probe}\n`, stderr: "" };
    }
    if (cmd === "fetch") return { code: 0, stdout: "", stderr: "" };
    if (cmd === "rev-parse") return { code: 0, stdout: `${sha}\n`, stderr: "" };
    if (cmd === "log") return { code: 0, stdout: "2026-12-01T10:00:00+08:00\u0000feat: baseline\n", stderr: "" };
    if (cmd === "ls-tree") return { code: 0, stdout: `${paths.join("\u0000")}\u0000`, stderr: "" };
    throw new Error(`unexpected git call: ${args.join(" ")}`);
  };
  return { calls, runGit };
}

// ── 1.1: argument parsing ───────────────────────────────────────────────────

test("init flags parse, defaults leave --repo to the caller", () => {
  const bare = parseArgs(["init"]);
  assert.equal(bare.command, "init");
  assert.equal(bare.repo, undefined);
  assert.equal(bare.goal, undefined);
  assert.equal(bare.out, undefined);
  assert.equal(bare.factory, undefined);

  const full = parseArgs(["init", "--repo", "/some/repo", "--goal", "补齐 缺口", "--out", "/drafts", "--factory", "tide"]);
  assert.equal(full.repo, "/some/repo");
  assert.equal(full.goal, "补齐 缺口");
  assert.equal(full.out, "/drafts");
  assert.equal(full.factory, "tide");
  assert.equal(full.packRef, null, "--repo is a flag value, not a packRef");
});

test("a flag with no value throws instead of silently becoming cwd/undefined", () => {
  for (const flag of ["--repo", "--goal", "--out", "--factory"]) {
    assert.throws(() => parseArgs(["init", flag]), /需要一个值/, `${flag} must reject a missing value`);
    assert.throws(() => parseArgs(["init", flag, ""]), /需要一个值/, `${flag} must reject an empty value`);
  }
  // `--repo --goal x` must not swallow the next flag as a path: the run would
  // then error about a positional argument, blaming the wrong token.
  assert.throws(() => parseArgs(["init", "--repo", "--goal", "x"]), /下一项是参数「--goal」/);
  // Unknown factory ids are a later, more readable error (initRun lists the
  // accepted grades); parseArgs must not pre-empt it with a generic message.
  assert.equal(parseArgs(["init", "--factory", "bogus"]).factory, "bogus");
});

test("a positional argument is refused — the repo is a flag, not a positional", async () => {
  await assert.rejects(
    initRun({ command: "init", packRef: "/tmp/elsewhere" }, { log: silent, loadInstalled: noInstalls }),
    /不接受位置参数/,
  );
});

// ── 1.2: repo validation (each failure names what it is about) ───────────────

test("repo: missing path, a file, and a non-work-tree each fail with their own message", async () => {
  const base = tmp("validate");
  const missing = path.join(base, "absent");
  await assert.rejects(initRun({ repo: missing }, { log: silent, loadInstalled: noInstalls }), /目标仓不存在/);

  const file = path.join(base, "not-a-dir");
  write(file, "x");
  await assert.rejects(initRun({ repo: file }, { log: silent, loadInstalled: noInstalls }), /不是目录/);

  // A real directory that git itself refuses: the message must say "not a
  // git work tree", not blame the path.
  const plain = path.join(base, "plain");
  fs.mkdirSync(plain, { recursive: true });
  await assert.rejects(
    initRun({ repo: plain }, { log: silent, loadInstalled: noInstalls }),
    (e) => /不是 git 工作树/.test(e.message) && !/不存在|不是目录/.test(e.message),
  );
});

test("repo: a bare repo (is-inside-work-tree=false) is rejected", async () => {
  const base = tmp("bare-probe");
  const dir = path.join(base, "repo");
  fs.mkdirSync(dir, { recursive: true });
  const { runGit } = mockGit({ probe: "false" });
  await assert.rejects(initRun({ repo: dir }, { runGit, log: silent, loadInstalled: noInstalls }), /不是 git 工作树/);
});

// ── 1.2: baseline comes from remote main ────────────────────────────────────

test("baseline: fetch origin main first, then read origin/main — never the local tree", async () => {
  const base = tmp("baseline");
  const dir = path.join(base, "repo");
  fs.mkdirSync(dir, { recursive: true });
  const paths = ["README.md", "openspec/changes/c1/proposal.md", "openspec/specs/alpha/spec.md"];
  const { calls, runGit } = mockGit({ paths });

  const report = await initRun({ repo: dir }, { runGit, log: silent, loadInstalled: noInstalls });

  assert.equal(report.baseline.ref, "origin/main");
  assert.equal(report.baseline.sha, SHA);
  assert.equal(report.baseline.committedAt, "2026-12-01T10:00:00+08:00");
  assert.equal(report.baseline.subject, "feat: baseline");

  // The fetch refreshes origin/main explicitly (a bare `fetch origin` leaves a
  // single-branch clone's origin/main untouched), and it must run before the
  // baseline is read.
  assert.deepEqual(calls[0], ["rev-parse", "--is-inside-work-tree", "--show-toplevel"]);
  assert.deepEqual(calls[1], ["fetch", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
  assert.deepEqual(calls[2], ["rev-parse", "--verify", "origin/main"]);
  const tree = calls.find((a) => a[0] === "ls-tree");
  assert.ok(tree, "the scan reads a tree");
  assert.equal(tree.at(-1), "origin/main", "the scan target is the remote ref, not HEAD");

  // Nothing may consult the working tree or the index — those are exactly the
  // local opinions D2 forbids.
  const used = calls.map((a) => a[0]);
  for (const forbidden of ["status", "ls-files", "diff", "show", "rev-list", "branch"]) {
    assert.ok(!used.includes(forbidden), `${forbidden} reads the local tree and must not be used`);
  }
  assert.ok(!JSON.stringify(calls).includes("HEAD"), "no call may resolve HEAD");
});

test("baseline: a failed fetch or an unresolvable origin/main refuses to fall back locally", async () => {
  const dir = tmp("baseline-fail");
  const fetchFails = async (args) =>
    args[0] === "fetch"
      ? { code: 1, stdout: "", stderr: "fatal: couldn't find remote ref refs/heads/main\n" }
      : { code: 0, stdout: "true\n/tmp/r\n", stderr: "" };
  await assert.rejects(
    initRun({ repo: dir }, { runGit: fetchFails, log: silent, loadInstalled: noInstalls }),
    (e) => /取远端 main 失败/.test(e.message) && /不在本地树上兜底/.test(e.message),
  );

  const noMain = async (args) => {
    if (args[0] === "rev-parse" && args[1] === "--is-inside-work-tree") return { code: 0, stdout: "true\n/tmp/r\n", stderr: "" };
    if (args[0] === "fetch") return { code: 0, stdout: "", stderr: "" };
    return { code: 128, stdout: "", stderr: "fatal: needed a single revision\n" };
  };
  await assert.rejects(initRun({ repo: dir }, { runGit: noMain, log: silent, loadInstalled: noInstalls }), /基线不可解析/);
});

test("scan: the report counts the baseline tree and names every openspec root", async () => {
  const dir = tmp("scan");
  const paths = [
    "README.md",
    "openspec/changes/c1/proposal.md",
    "openspec/changes/c1/tasks.md",
    "openspec/changes/archive/old-1/proposal.md",
    "openspec/specs/alpha/spec.md",
  ];
  const { runGit } = mockGit({ paths });
  const report = await initRun({ repo: dir, goal: "补齐缺口" }, { runGit, log: silent, loadInstalled: noInstalls });

  assert.equal(report.scan.fileCount, 5);
  assert.deepEqual(report.scan.roots, [
    { root: "openspec", changes: ["c1"], archived: ["old-1"], specs: ["alpha"] },
  ]);
  assert.equal(report.goal, "补齐缺口");
});

test("scanRemoteTree: nested monorepo roots are found; a bare openspec dir is not a root", () => {
  const scan = scanRemoteTree([
    "platform/openspec/specs/x/spec.md",
    "openspec/changes/y/tasks.md",
    "docs/openspec/readme.md", // no changes/ or specs/ under it → not a root
    "openspecx/changes/z/tasks.md", // name prefix, different dir → not a root
    "",
    null,
  ]);
  assert.equal(scan.fileCount, 4, "empty entries are dropped, real paths counted");
  assert.deepEqual(
    scan.roots.map((r) => r.root),
    ["openspec", "platform/openspec"],
  );
  assert.deepEqual(scan.roots[0].changes, ["y"]);
  assert.deepEqual(scan.roots[1].specs, ["x"]);
  assert.deepEqual(scanRemoteTree([]), { fileCount: 0, roots: [] });
});

test("1.x writes nothing: --out is reported, never created; drafted stays empty", async () => {
  const base = tmp("nowrite");
  const repo = path.join(base, "repo");
  fs.mkdirSync(repo, { recursive: true });
  const out = path.join(base, "drafts");
  const { runGit } = mockGit({ paths: ["openspec/specs/a/spec.md"] });

  const report = await initRun({ repo, out }, { runGit, log: silent, loadInstalled: noInstalls });
  assert.equal(report.out, out);
  assert.deepEqual(report.drafted, []);
  assert.equal(fs.existsSync(out), false, "init must not create the draft dir");
});

test("--json is the same report, machine-readable", async () => {
  const repo = tmp("json");
  const { runGit } = mockGit({ paths: ["README.md"] });
  const lines = [];
  const report = await initRun({ repo, json: true }, { runGit, log: (l) => lines.push(l), loadInstalled: noInstalls });
  assert.deepEqual(JSON.parse(lines.join("\n")), report);
});

// ── 2.3: factory pack absent is a hard error, before any git work ───────────

test("factory: no 构造师 pack → clear error, zero git calls, no fallback to scan-only", async () => {
  const repo = tmp("factory-absent");
  const { calls, runGit } = mockGit({ paths: ["README.md"] });

  await assert.rejects(
    initRun({ repo, factory: "tide" }, { runGit, log: silent, loadInstalled: noInstalls }),
    (e) =>
      /factory pack 未安装/.test(e.message) &&
      /requires factory pack/.test(e.message) &&
      e.message.includes(PACK_ID) &&
      /不静默降级/.test(e.message) &&
      /facet install O30LA92kq1D5uuNIBGKsZQ/.test(e.message),
  );
  assert.equal(calls.length, 0, "the gate fires before the fetch — a doomed run spends no network");

  // `default` is a grade of the same crew, so the same pack is required.
  await assert.rejects(initRun({ repo, factory: "default" }, { runGit, log: silent, loadInstalled: noInstalls }), /factory pack 未安装/);
});

test("factory: an unknown grade lists the accepted ones", async () => {
  const repo = tmp("factory-unknown");
  await assert.rejects(
    initRun({ repo, factory: "nvidia" }, { runGit: mockGit().runGit, log: silent, loadInstalled: noInstalls }),
    (e) => /未知 --factory「nvidia」/.test(e.message) && /tide \| default/.test(e.message),
  );
});

test("factory: pack installed → the scan runs, but 2.x drafting still produced nothing", async () => {
  const repo = tmp("factory-installed");
  const { runGit } = mockGit({ paths: ["openspec/changes/c9/tasks.md"] });
  const installed = async () => [{ packId: PACK_ID, version: "7", target: "claude-code", scope: "用户级" }];

  const report = await initRun({ repo, factory: "tide" }, { runGit, log: silent, loadInstalled: installed });
  assert.equal(report.factory.id, "tide");
  assert.equal(report.factory.pack.packId, PACK_ID);
  assert.equal(report.factory.installed, true);
  assert.deepEqual(report.factory.pack.discipline, FACTORY_PACKS.tide.discipline);
  assert.deepEqual(report.drafted, [], "1.x never drafts, even with the pack present");
  assert.match(report.notes.join("\n"), /未接入/);
});

// ── real git: the contract survives a real repository ──────────────────────

function hasGit() {
  try {
    execFileSync("git", ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function runCli(args, env = {}, { cwd } = {}) {
  const clean = { ...process.env };
  for (const key of Object.keys(clean)) if (key.startsWith("FACET_")) delete clean[key];
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...args], { env: { ...clean, ...env }, cwd, timeout: 40000 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === "number" ? err.code : 1) : 0, stdout, stderr });
    });
    child.stdin?.end();
  });
}

/** work → bare; then `other` pushes one more commit; then work drifts locally. */
function divergedRepo() {
  const base = tmp("real");
  const bare = path.join(base, "remote.git");
  const work = path.join(base, "work");
  const other = path.join(base, "other");
  git(["init", "-q", "--bare", "-b", "main", bare], base);
  git(["init", "-q", "-b", "main", work], base);
  git(["config", "user.email", "t@example.test"], work);
  git(["config", "user.name", "T"], work);
  write(path.join(work, "README.md"), "# r\n");
  write(path.join(work, "openspec/changes/c1/proposal.md"), "# c1\n");
  write(path.join(work, "openspec/specs/alpha/spec.md"), "# alpha\n");
  git(["add", "."], work);
  git(["commit", "-q", "-m", "base"], work);
  git(["remote", "add", "origin", bare], work);
  git(["push", "-q", "-u", "origin", "main"], work);

  git(["clone", "-q", bare, other], base);
  git(["config", "user.email", "o@example.test"], other);
  git(["config", "user.name", "O"], other);
  write(path.join(other, "NEW.md"), "# new upstream\n");
  git(["add", "."], other);
  git(["commit", "-q", "-m", "upstream moves"], other);
  git(["push", "-q", "origin", "main"], other);

  // Local divergence AFTER the remote moved: a commit that deletes a file the
  // remote still has, plus an untracked file the remote never saw. Both are
  // local-only opinions; neither may reach the report.
  git(["rm", "-q", "openspec/changes/c1/proposal.md"], work);
  git(["commit", "-q", "-m", "local drift"], work);
  write(path.join(work, "local-only.txt"), "not committed\n");

  const upstreamHead = git(["rev-parse", "main"], bare);
  const staleLocalView = git(["rev-parse", "origin/main"], work);
  return { base, bare, work, upstreamHead, staleLocalView };
}

test("real git: a stale origin/main is refreshed and the diverged local tree is ignored", (t) => {
  if (!hasGit()) return t.skip("git is not on PATH");
  const { bare, work, upstreamHead, staleLocalView } = divergedRepo();
  assert.notEqual(staleLocalView, upstreamHead, "precondition: the cached origin/main IS stale");

  const env = { FACET_HOME: path.join(tmp("home"), ".facet") };
  return runCli(["init", "--repo", work, "--json"], env).then((res) => {
    assert.equal(res.code, 0, res.stderr);
    const report = JSON.parse(res.stdout);
    assert.equal(report.repo, fs.realpathSync(work), "the work-tree root is reported");
    assert.equal(report.baseline.ref, "origin/main");
    assert.equal(report.baseline.sha, upstreamHead, "baseline is the remote head, not the stale cache");
    assert.equal(report.baseline.subject, "upstream moves");
    // 4 = README + c1 proposal + alpha spec + NEW.md. The local tree holds 2
    // tracked files + 1 untracked; a local count would be 2 or 3.
    assert.equal(report.scan.fileCount, 4);
    assert.deepEqual(report.scan.roots, [{ root: "openspec", changes: ["c1"], archived: [], specs: ["alpha"] }]);
    assert.deepEqual(report.drafted, []);
    assert.equal(report.out, null);
    // And evidence that the fetch did move the ref in the real repo, not just
    // in the mocked contract: the cache was stale before, current after.
    assert.equal(git(["rev-parse", "origin/main"], work), upstreamHead);
    // The bare remote is untouched — init never pushes, never approves.
    assert.equal(git(["rev-parse", "main"], bare), upstreamHead);
  });
});

test("real git: text output carries the baseline line and exits 0", (t) => {
  if (!hasGit()) return t.skip("git is not on PATH");
  const { work, upstreamHead } = divergedRepo();
  const env = { FACET_HOME: path.join(tmp("home2"), ".facet") };
  return runCli(["init", "--repo", work], env).then((res) => {
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /扫仓基线（对远端 main，不信本地树）/);
    assert.match(res.stdout, new RegExp(`origin/main @ ${upstreamHead.slice(0, 10)}`));
    assert.match(res.stdout, /文件\s+4（/);
    assert.match(res.stdout, /openspec\s+1 个根/);
    assert.match(res.stdout, /本次零草稿产出/);
  });
});

test("real git: --repo omitted means the current directory", (t) => {
  if (!hasGit()) return t.skip("git is not on PATH");
  const { work } = divergedRepo();
  const env = { FACET_HOME: path.join(tmp("home4"), ".facet") };
  return runCli(["init", "--json"], env, { cwd: work }).then((res) => {
    assert.equal(res.code, 0, res.stderr);
    assert.equal(JSON.parse(res.stdout).repo, fs.realpathSync(work));
  });
});

test("real git: `--factory tide` with no pack errors out and exits 1", (t) => {
  if (!hasGit()) return t.skip("git is not on PATH");
  const { work } = divergedRepo();
  const env = { FACET_HOME: path.join(tmp("home3"), ".facet") };
  return runCli(["init", "--repo", work, "--factory", "tide"], env).then((res) => {
    assert.equal(res.code, 1);
    assert.match(res.stderr, /factory pack 未安装/);
    assert.match(res.stderr, new RegExp(PACK_ID));
    assert.doesNotMatch(res.stdout, /基线 @/, "no half report when the prerequisite is missing");
  });
});
