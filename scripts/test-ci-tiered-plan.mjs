// scripts/test-ci-tiered-plan.mjs —— ci-path-tiered-gates 1.2 计划脚本红绿对照。
// 验收：plan-from-real-diff（node --test scripts/test-ci-tiered-plan.mjs）。
// 覆盖：纯映射 planForFiles；真 diff（仓库内 6e0d8b4e3 / 30852fe86 两个提交，
// 外加临时真 git 仓兜底，缺历史也不丢真 diff 路径）；--self-check；负例
// （未知路径、混合面、空 diff、git 失败 → fail-closed code 全量）。
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  parseArgs,
  planForFiles,
  readChangedFiles,
} from "./ci-tiered-plan.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(ROOT, "scripts/ci-tiered-plan.mjs");

const EXPECT_DATA = {
  tier: "data",
  suites: ["gates", "pack-contracts"],
  run_unit: ["pack-contracts"],
  run_e2e: false,
  run_gates: true,
};
const EXPECT_DOCS = {
  tier: "docs",
  suites: ["lint"],
  run_unit: [],
  run_e2e: false,
  run_gates: true,
};
const EXPECT_AREA = {
  tier: "area",
  suites: ["gates"],
  run_unit: ["tide-facet"],
  run_e2e: false,
  run_gates: true,
};
const EXPECT_CODE = {
  tier: "code",
  suites: ["all"],
  run_unit: ["all"],
  run_e2e: true,
  run_gates: true,
};

function runCli(args, opts = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: opts.cwd ?? ROOT,
    env: { ...process.env, ...(opts.env ?? {}) },
    encoding: "utf8",
  });
}

function git(args, cwd) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function commitExists(rev) {
  const r = spawnSync("git", ["rev-parse", "--verify", "--quiet", `${rev}^{commit}`], {
    cwd: ROOT,
    encoding: "utf8",
  });
  return r.status === 0;
}

// ── 纯映射 ─────────────────────────────────────────────────────────

test("planForFiles: 3 个白名单 JSON → data + pack-contracts 子集 + e2e skip", () => {
  assert.deepEqual(
    planForFiles([
      "market-catalog.json",
      "packs/knowledge/manifest.json",
      "packs/memory/manifest.json",
    ]),
    EXPECT_DATA,
  );
});

test("planForFiles: .md → docs + 只 gates（lint），unit/e2e skip", () => {
  assert.deepEqual(planForFiles(["docs/runbooks/x.md", "README.md"]), EXPECT_DOCS);
});

test("planForFiles: 源码 → code + 全量", () => {
  assert.deepEqual(planForFiles(["web/src/App.tsx"]), EXPECT_CODE);
});

test("planForFiles 负例：混合面按最重者 → code 全量", () => {
  assert.deepEqual(
    planForFiles(["market-catalog.json", "web/src/App.tsx"]),
    EXPECT_CODE,
  );
  assert.deepEqual(planForFiles(["a.md", "packs/x.json"]), EXPECT_DATA);
});

test("planForFiles: tide/facet 自己的面 → area（tide-facet 子集，e2e skip）", () => {
  // 2026-12-20 巡检 #24 例外热补：area 档——tide/facet 的改动只跑 tide+facet 测试。
  assert.deepEqual(planForFiles(["server/tide-gate.js"]), EXPECT_AREA);
  assert.deepEqual(planForFiles(["scripts/tide-run-backlog.mjs", "facet/cli/init.test.mjs"]), EXPECT_AREA);
  assert.deepEqual(planForFiles(["lib/wave-ledger.js", "openspec/changes/tide-x/tasks.yaml", "openspec/changes/tide-x/proposal.md"]), EXPECT_AREA);
  // 混合面 area + code → 仍按最重者 code 全量。
  assert.deepEqual(planForFiles(["scripts/tide-run-backlog.mjs", "web/src/App.tsx"]), EXPECT_CODE);
});

test("planForFiles 负例：白名单外路径/空输入 → code 不缩面", () => {
  assert.deepEqual(planForFiles(["unknown/new-dir/x.json"]), EXPECT_CODE);
  assert.deepEqual(planForFiles(["server/tide-gate.js", "server/index.js"]), EXPECT_CODE);
  assert.deepEqual(planForFiles([]), EXPECT_CODE);
  assert.deepEqual(planForFiles(null), EXPECT_CODE);
});

// ── 真 diff：今晚的两个真实提交 ──────────────────────────────────────

test("真 diff 6e0d8b4e3（3 JSON）→ data + run_unit 只含 pack-contracts，run_e2e=false", (t) => {
  if (!commitExists("6e0d8b4e3") || !commitExists("6e0d8b4e3^")) {
    t.skip("commit 6e0d8b4e3 (or its parent) not in this clone");
    return;
  }
  const r = runCli(["--base", "6e0d8b4e3^", "--head", "6e0d8b4e3"]);
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout.trim());
  assert.deepEqual(plan, EXPECT_DATA);
  assert.ok(plan.run_unit.includes("pack-contracts"));
  assert.equal(plan.run_e2e, false);
});

test("真 diff 30852fe86（web/src/App.tsx）→ code + 全量（位置参数形式）", (t) => {
  if (!commitExists("30852fe86") || !commitExists("30852fe86^")) {
    t.skip("commit 30852fe86 (or its parent) not in this clone");
    return;
  }
  const r = runCli(["30852fe86^", "30852fe86"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), EXPECT_CODE);
});

// ── 真 diff：临时真 git 仓（不依赖本仓历史长度）──────────────────────

test("真 git 仓：data 提交 → data；后续 web 提交 → code", () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "ci-tiered-plan-"));
  try {
    git(["init", "-q"], tmp);
    git(["config", "user.email", "test@example.com"], tmp);
    git(["config", "user.name", "test"], tmp);
    git(["config", "commit.gpgsign", "false"], tmp);

    writeFileSync(path.join(tmp, "README.md"), "# tmp\n");
    git(["add", "README.md"], tmp);
    git(["commit", "-q", "-m", "init"], tmp);

    writeFileSync(path.join(tmp, "market-catalog.json"), "{}\n");
    mkdirSync(path.join(tmp, "packs", "memory"), { recursive: true });
    writeFileSync(path.join(tmp, "packs", "memory", "manifest.json"), "{}\n");
    git(["add", "market-catalog.json", "packs/memory/manifest.json"], tmp);
    git(["commit", "-q", "-m", "data"], tmp);
    const dataSha = git(["rev-parse", "HEAD"], tmp);

    mkdirSync(path.join(tmp, "web", "src"), { recursive: true });
    writeFileSync(path.join(tmp, "web", "src", "App.tsx"), "export {};\n");
    git(["add", "web/src/App.tsx"], tmp);
    git(["commit", "-q", "-m", "code"], tmp);
    const codeSha = git(["rev-parse", "HEAD"], tmp);

    const dataRun = runCli(["--repo", tmp, "--base", `${dataSha}^`, "--head", dataSha]);
    assert.equal(dataRun.status, 0, dataRun.stderr);
    assert.deepEqual(JSON.parse(dataRun.stdout.trim()), EXPECT_DATA);

    const codeRun = runCli(["--repo", tmp, "--base", `${codeSha}^`, "--head", codeSha]);
    assert.equal(codeRun.status, 0, codeRun.stderr);
    assert.deepEqual(JSON.parse(codeRun.stdout.trim()), EXPECT_CODE);

    // 空 diff（base == head）→ fail-closed code 全量，不缩面。
    const emptyRun = runCli(["--repo", tmp, "--base", codeSha, "--head", codeSha]);
    assert.equal(emptyRun.status, 0, emptyRun.stderr);
    assert.deepEqual(JSON.parse(emptyRun.stdout.trim()), EXPECT_CODE);

    // readChangedFiles 返回真实文件清单。
    const { files, error } = readChangedFiles({
      base: `${dataSha}^`,
      head: dataSha,
      repo: tmp,
    });
    assert.equal(error, null);
    assert.deepEqual(files.sort(), [
      "market-catalog.json",
      "packs/memory/manifest.json",
    ]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── 负例：git 失败 / 参数 / 自检 ────────────────────────────────────

test("负例：无效 base ref → fail-closed code 全量，仍退出 0", () => {
  const r = runCli(["--base", "no-such-ref-xyz", "--head", "HEAD"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), EXPECT_CODE);
  assert.match(r.stderr, /fail-closed to code/);
});

test("负例：以 - 开头的 ref 不被当成 git 选项 → fail-closed code", () => {
  const r = runCli(["--base", "--stat", "--head", "HEAD"]);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout.trim()), EXPECT_CODE);
  assert.match(r.stderr, /fail-closed to code/);

  const r2 = runCli(["--base=--stat", "--head", "HEAD"]);
  assert.equal(r2.status, 0, r2.stderr);
  assert.deepEqual(JSON.parse(r2.stdout.trim()), EXPECT_CODE);
  assert.match(r2.stderr, /fail-closed to code/);
});

test("--self-check 无 git 依赖，退出 0 且 selfCheck=ok", () => {
  const r = runCli(["--self-check"]);
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim());
  assert.equal(out.selfCheck, "ok");
  assert.ok(out.checks >= 6);
});

test("parseArgs 环境变量兜底与错误输入", () => {
  assert.deepEqual(parseArgs([], { CI_TIERED_BASE: "b1", CI_TIERED_HEAD: "h1" }), {
    base: "b1",
    head: "h1",
    repo: null,
    selfCheck: false,
    error: null,
  });
  assert.equal(parseArgs(["--wat"], {}).error, "unknown option: --wat");
  assert.equal(parseArgs(["--base"], {}).error, "--base requires a value");
});