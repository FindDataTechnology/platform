#!/usr/bin/env node
// Probe: a facet work node's launcher must PIN its delivery switch instead of
// inheriting a stray machine/user environment variable.
//
//   S1  两个启动器变体（bash / 纯 cmd）都显式写 FACET_WORK_GIT_DELIVERY
//   S2  默认关闭（'0'），只有显式 -GitDelivery 1 才打开；打开时对没有远端的目录提前告警
//   S3  为什么必须钉住：交付开关一旦被继承打开，没有 origin 的项目目录会在跑 harness 之前
//       就 GIT_FETCH_FAILED；钉住 0 时同一个目录只是 skipped（卡能正常去跑 harness）
//
// 每条场景打印 `pass <story>.<scenario>`；任一不符退出非零。
// 只读脚本 + 一个临时 git 仓库，不联网、不需要 PowerShell。

import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareGitDeliveryWorkspace } from "../lib/facet-work-git-delivery.js";

const STORY = "us-vs-facet-work-node-env-pinning";
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const SCRIPT = path.join(ROOT, "scripts", "bootstrap-facet-node.ps1");

const failed = [];

function git(cwd, args) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { code: run.status, stdout: String(run.stdout ?? ""), stderr: String(run.stderr ?? "") };
}

function scenario(id, body) {
  const problems = [];
  try {
    body((cond, message) => {
      if (!cond) problems.push(message);
    });
  } catch (err) {
    problems.push(`场景抛异常：${err?.message ?? err}`);
  }
  if (problems.length === 0) {
    console.log(`pass ${STORY}.${id}`);
    return;
  }
  failed.push(id);
  for (const m of problems) console.error(`  ✗ ${id} ${m}`);
}

/** 临时目录里一个就地 init 过的真实仓库（模拟 bootstrap 造出来的节点工作树）。 */
function fixtureWorkTree() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "node-pin-"));
  mkdirSync(path.join(dir, "work"), { recursive: true });
  writeFileSync(path.join(dir, "work", "README.md"), "bootstrap work tree\n");
  git(dir, ["init", "-q"]);
  git(dir, ["add", "-A"]);
  git(dir, ["-c", "user.name=t", "-c", "user.email=t@local", "commit", "-q", "-m", "init"]);
  return dir;
}

const source = readFileSync(SCRIPT, "utf8");
const only = process.argv.includes("--scenario") ? process.argv[process.argv.indexOf("--scenario") + 1] : null;
const skip = (id) => Boolean(only && only !== id);

// ── S1 启动器钉住（两个变体都要） ────────────────────────────────────────
if (!skip("S1")) {
  scenario("S1", (check) => {
    check(/export FACET_WORK_GIT_DELIVERY="/.test(source), "start-node.sh（bash 变体）没有显式 export FACET_WORK_GIT_DELIVERY");
    check(/set "FACET_WORK_GIT_DELIVERY=/.test(source), "start-node.cmd（cmd 变体）没有显式 set FACET_WORK_GIT_DELIVERY");
  });
}

// ── S2 默认关闭 + 打开时提前告警 ─────────────────────────────────────────
if (!skip("S2")) {
  scenario("S2", (check) => {
    check(/\[ValidateSet\('0', '1'\)\]\[string\]\$GitDelivery = '0'/.test(source), "GitDelivery 默认值不是 '0'（或缺少 ValidateSet('0','1')）");
    check(/remote get-url \$remoteName/.test(source), "打开交付时没有检查项目目录是否有远端");
    check(/GIT_FETCH_FAILED/.test(source), "脚本没有说明「没有远端 → 卡片在 harness 之前就 fetch 失败」的后果");
    check(/FACET_WORK_GIT_DELIVERY=' \+ \$GitDelivery/.test(source), "cmd 启动器没有把参数值写进钉住行");
  });
}

// ── S3 继承打开会打死卡，钉住 0 则只是 skipped ───────────────────────────
if (!skip("S3")) {
  scenario("S3", (check) => {
    const dir = fixtureWorkTree();
    // win-xinru2 实测：用户级变量漏进进程，交付被打开，目录没有 origin → 卡在 harness 之前就死。
    const inherited = prepareGitDeliveryWorkspace({ cwd: dir, env: { FACET_WORK_GIT_DELIVERY: "1" } });
    check(inherited.ok === false, "继承打开交付时，没有远端的工作树竟然没失败（与实测不符）");
    check(inherited.code === "GIT_FETCH_FAILED", `预期 GIT_FETCH_FAILED，实际 ${inherited.code ?? "(ok)"}`);
    // 钉住 0 之后同一个目录只是跳过，卡能正常去跑 harness。
    const pinned = prepareGitDeliveryWorkspace({ cwd: dir, env: { FACET_WORK_GIT_DELIVERY: "0" } });
    check(pinned.ok === true && pinned.skipped === true, "钉住 0 时同一个工作树应当是 skipped");
    check(pinned.reason === "git_delivery_disabled", `skipped reason 预期 git_delivery_disabled，实际 ${pinned.reason ?? "(none)"}`);
  });
}

if (failed.length > 0) {
  console.error(`\nFAIL ${STORY}: ${failed.join(", ")}`);
  process.exit(1);
}
