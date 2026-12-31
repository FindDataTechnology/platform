// ── check-snapshot-base-lineage --json 契约单测 ──────────────────────────────
//
// 背景（2026-12-23 实测）：paas_ci_mirror_sync.sh 用
//   `node scripts/check-snapshot-base-lineage.mjs --json ... | JSON.parse(...)`
// 读谱系三态，但本脚本从未实现 --json：stdout 仍是人读行 → JSON.parse 恒失败 →
// 谱系永远被判成 unreadable → 连续 N 拍后带 SNAPSHOT_SKIP_LINEAGE_CHECK=1 降级切，
// 快照提交信息里出现 [lineage-unreadable: lineage probe output unparseable]，
// 连「真断」（code=1）也会被降级跳过。本测钉住：
//   ① --json 时 stdout 只有一行可解析 JSON（{code, why, losses, source}），人读行进 stderr；
//   ② 三态映射不退化：同基线→0、非后代→1、打错 sha→2，且 JSON.code 与退出码一致；
//   ③ 不带 --json 时 stdout 仍是原来的人读行（旧调用方不受影响）。
//
//   node --test scripts/test-check-snapshot-base-lineage-json.mjs

import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = "scripts/check-snapshot-base-lineage.mjs";

function git(args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "lineage-test",
      GIT_AUTHOR_EMAIL: "lineage-test@local",
      GIT_COMMITTER_NAME: "lineage-test",
      GIT_COMMITTER_EMAIL: "lineage-test@local",
    },
  }).trim();
}

function run(args) {
  const r = spawnSync(process.execPath, [SCRIPT, ...args], { cwd: ROOT, encoding: "utf8", timeout: 60_000 });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

function parseSingleJson(stdout) {
  const lines = stdout.trim().split("\n").filter(Boolean);
  assert.equal(lines.length, 1, `--json 的 stdout 必须只有一行 JSON，实际：${JSON.stringify(stdout.slice(0, 300))}`);
  return JSON.parse(lines[0]);
}

test("--json：同基线 → stdout 单行 JSON，code=0，人读行进 stderr", () => {
  const head = git(["rev-parse", "HEAD"]);
  const r = run(["--json", "--deployed", head, "--candidate", head]);
  assert.equal(r.status, 0, r.stderr);
  const v = parseSingleJson(r.stdout);
  assert.equal(v.code, 0);
  assert.match(v.why, /单调前进/);
  assert.equal(v.source, "explicit");
  assert.match(r.stderr, /lineage\s+✓/);
});

test("--json：在役基线不是候选的后代 → code=1（真断不能被读成 unreadable）", () => {
  const head = git(["rev-parse", "HEAD"]);
  // 用一个悬空的 HEAD 子提交当「在役基线」：它存在但不是 HEAD 的祖先。不写任何 ref。
  const child = git(["commit-tree", `${head}^{tree}`, "-p", head, "-m", "lineage-json-test"]);
  const r = run(["--json", "--deployed", child, "--candidate", head]);
  assert.equal(r.status, 1, r.stderr);
  const v = parseSingleJson(r.stdout);
  assert.equal(v.code, 1);
  assert.match(v.why, /不是\*\* 在役基线的后代|不是.*在役基线的后代/);
});

test("--json：打错 sha → code=2（判不出，不是 0 也不是 1）", () => {
  const head = git(["rev-parse", "HEAD"]);
  const r = run(["--json", "--deployed", "deadbeefdeadbeef", "--candidate", head]);
  assert.equal(r.status, 2, r.stderr);
  const v = parseSingleJson(r.stdout);
  assert.equal(v.code, 2);
  assert.match(v.why, /不是一个提交/);
});

test("--json：--deployed-from-pod 缺值 → code=2 JSON，不连 pod", () => {
  const r = run(["--json", "--deployed-from-pod"]);
  assert.equal(r.status, 2, r.stderr);
  const v = parseSingleJson(r.stdout);
  assert.equal(v.code, 2);
  assert.match(v.why, /缺值/);
});

test("不带 --json：stdout 仍是人读行（旧调用方不受影响）", () => {
  const head = git(["rev-parse", "HEAD"]);
  const r = run(["--deployed", head, "--candidate", head]);
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /lineage\s+✓/);
  assert.throws(() => JSON.parse(r.stdout.trim()));
});