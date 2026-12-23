#!/usr/bin/env node
// ── test-steward-merge-truth: merge 卡必然 blocked 的三个机制缺陷 ──────────────
// 2026-12-23 实测（P1 tide-landing-truthful / P3 tide-merge-queue-preview-ci /
// P4 tide-change-db-first 的 merge 卡各卡 3h+）：
//   ① delta spec 没写 `## Purpose` → archive 写 TBD 占位 → strict validate 判红
//   ② one-shot steward 的脚本输出没有 `eval delta` 段 → eval-delta 永远 unknown
//   ③ merge 卡白名单只有 change 目录 → archive/ 与 openspec/specs/ 被交付提交跳过
// Run: node --test scripts/test-steward-merge-truth.mjs
import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import {
  purposeFromProposal,
  purposeState,
  ensurePurposeInSpec,
  ensureChangePurpose,
} from "./openspec-ensure-purpose.mjs";
import { evalDeltaLines } from "./tide-eval-delta-lines.mjs";
import { parseEvalDelta } from "../server/tide-gate.js";

const REPO = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const mod = await import(path.join(REPO, "scripts/tide-run-backlog.mjs"));
const { stewardOneShotScript, stewardOneShotCall, planDeliveryCommit } = mod;

const PLACEHOLDER = "TBD - created by archiving change tide-demo. Update Purpose after archive.";

test("① proposal 的 `## Why…` 首段成为 Purpose 素材（剥 markdown）", () => {
  const p = purposeFromProposal([
    "# Proposal: tide-demo",
    "",
    "## Why（2026-12-23 实测）",
    "",
    "交付前滚失败（`git worktree` 报 `main` 已占用），merge 卡积压。",
    "第二行同一段。",
    "",
    "- 不是这一条",
  ].join("\n"));
  assert.equal(p, "交付前滚失败（git worktree 报 main 已占用），merge 卡积压。 第二行同一段。");
  assert.equal(purposeFromProposal("# 只有标题\n"), null);
});

test("① 缺 Purpose 插在 H1 后；TBD 占位被替换；已有真 Purpose 原样（幂等）", () => {
  const delta = "# tide-demo\n\n## ADDED Requirements\n\n### Requirement: x\n";
  assert.equal(purposeState(delta), "missing");
  const added = ensurePurposeInSpec(delta, "真的 Purpose。");
  assert.equal(added.changed, true);
  assert.match(added.text, /^# tide-demo\n\n## Purpose\n\n真的 Purpose。\n\n## ADDED Requirements/);
  assert.equal(purposeState(added.text), "ok");

  const placeholderSpec = `# tide-demo Specification\n\n## Purpose\n${PLACEHOLDER}\n\n## Requirements\n`;
  assert.equal(purposeState(placeholderSpec), "placeholder");
  const fixed = ensurePurposeInSpec(placeholderSpec, "真的 Purpose。");
  assert.equal(fixed.changed, true);
  assert.match(fixed.text, /## Purpose\n\n真的 Purpose。\n\n## Requirements/);
  assert.ok(!/TBD - created/.test(fixed.text));

  const again = ensurePurposeInSpec(fixed.text, "换个说法");
  assert.equal(again.changed, false);
  assert.equal(again.text, fixed.text);
});

test("① ensureChangePurpose 真写盘 + 幂等（第二次不再改）", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tide-purpose-"));
  const changeDir = path.join(root, "openspec", "changes", "tide-demo");
  const specDir = path.join(changeDir, "specs", "tide-demo");
  fs.mkdirSync(specDir, { recursive: true });
  fs.writeFileSync(path.join(changeDir, "proposal.md"), "# Proposal: tide-demo\n\n## Why（实测）\n\n让合并能落地。\n");
  fs.writeFileSync(path.join(specDir, "spec.md"), "# tide-demo\n\n## ADDED Requirements\n\n### Requirement: x\n");
  const r1 = ensureChangePurpose({ root, changeId: "tide-demo" });
  assert.equal(r1.results.length, 1);
  assert.equal(r1.results[0].changed, true);
  const body = fs.readFileSync(path.join(specDir, "spec.md"), "utf8");
  assert.match(body, /## Purpose\n\n让合并能落地。/);
  const r2 = ensureChangePurpose({ root, changeId: "tide-demo" });
  assert.equal(r2.results[0].changed, false);
  assert.throws(() => ensureChangePurpose({ root, changeId: "nope" }), /change directory missing/);
});

test("② evalDeltaLines 产出 ≥2 项指标且被 gate 的 parseEvalDelta 接受", () => {
  const report = {
    days: [
      { done_cards: 5, done_cards_aligned: 3, gate_pass: 8, gate_total: 10, gate_infra_red: 2, harness_minutes: 1200 },
      { done_cards: 5, done_cards_aligned: 4, gate_pass: 9, gate_total: 10, gate_infra_red: 1, harness_minutes: 1800 },
    ],
  };
  const lines = evalDeltaLines(report);
  assert.match(lines, /^eval delta:\n/);
  assert.match(lines, /done_cards_aligned: 7/);
  assert.match(lines, /gate_pass_code: 100%/);
  assert.match(lines, /slot_hours_per_card: 5 h\/卡/);
  const parsed = parseEvalDelta(lines);
  assert.ok(parsed, "gate 必须能从这段文本里读出 eval delta");
  assert.ok(Object.keys(parsed).length >= 2);
  assert.throws(() => evalDeltaLines({ days: [] }), /no day buckets/);
});

test("②③ steward 一次 Bash 脚本：先补 Purpose → validate → 写 notes(含 eval delta) → archive → 归档后补 admit 行", () => {
  const script = stewardOneShotScript({ change: "tide-demo", repo: "/tmp/r", worktree: "/tmp/w", branch: "drive/tide-demo", mergeTaskId: "bl-tide-demo--merge" });
  const purposeAt = script.indexOf("openspec-ensure-purpose.mjs");
  const validateAt = script.indexOf('openspec validate "$CH" --strict');
  const evalAt = script.indexOf("tide-eval-delta-lines.mjs");
  const archiveAt = script.indexOf("openspec archive");
  assert.ok(purposeAt > 0 && purposeAt < validateAt, "Purpose 必须在 validate/archive 之前补");
  assert.ok(evalAt > 0 && evalAt < archiveAt, "eval delta 必须在归档（notes 落盘）之前写");
  assert.match(script, /ARCHDIR=/);
  assert.match(script, /notes\/steward-merge\.md/);
  const parsed = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(parsed.status, 0, parsed.stderr);
  const call = stewardOneShotCall(script);
  assert.ok(call.startsWith("bash -c '"));
});

test("③ merge 回合的交付白名单覆盖 archive/ 与 openspec/specs/（旧白名单会跳过）", () => {
  const dirty = [
    "openspec/changes/tide-demo/proposal.md",
    "openspec/changes/archive/2026-12-23-tide-demo/proposal.md",
    "openspec/changes/archive/2026-12-23-tide-demo/notes/steward-merge.md",
    "openspec/specs/tide-demo/spec.md",
  ];
  const widened = planDeliveryCommit({
    dirty,
    baseline: [],
    whitelist: ["openspec/changes/tide-demo/", "openspec/changes/archive/", "openspec/specs/"],
    changeId: "tide-demo",
    taskId: "bl-tide-demo--merge",
  });
  assert.deepEqual(widened.files.sort(), [...dirty].sort());
  assert.equal(widened.skipped.length, 0);

  const old = planDeliveryCommit({
    dirty,
    baseline: [],
    whitelist: ["openspec/changes/tide-demo/"],
    changeId: "tide-demo",
    taskId: "bl-tide-demo--merge",
  });
  assert.deepEqual(old.files, ["openspec/changes/tide-demo/proposal.md"]);
  assert.ok(old.skipped.some((s) => s.why === "outside_whitelist"), "旧白名单把 archive/spec 记为 outside_whitelist（红对照）");
});

test("④ step3 真把 $BR 合进 origin/main（不再自合并 no-op）；step7 push 带 --no-verify", () => {
  const script = stewardOneShotScript({
    change: "tide-demo",
    repo: "/tmp/r",
    worktree: "/tmp/w",
    branch: "drive/tide-demo",
    mergeTaskId: "bl-tide-demo--merge",
  });
  // 2026-12-23 实证：`git -C "$REPO" merge --no-ff "$BR"` 在签出 $BR 的 worktree
  // 里是自合并（Already up to date）→ main 只拿到 openspec 文档，实现留在 drive。
  assert.ok(!/git -C "\$REPO" merge --no-ff "\$BR"/.test(script), "不得回到自合并 no-op");
  assert.match(script, /worktree add --detach "\$MERGE_WT" origin\/main/);
  assert.match(script, /git -C "\$MERGE_WT" merge --no-ff "\$BR"/);
  assert.match(script, /git -C "\$MERGE_WT" push origin HEAD:refs\/heads\/main/);
  // 7/8：freshStart 的 merge commit 上 lint-changed 兜底会误拒 pre-push（P3 实证）。
  assert.match(script, /git -C "\$REPO" push --no-verify origin "\$BR"/);
  const parsed = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(parsed.status, 0, parsed.stderr);
});
test("⑤ 已归档再入幂等：$CHDIR 不存在时跳过 validate/notes/archive，不再 STOP(strict_failed)", () => {
  const script = stewardOneShotScript({
    change: "tide-demo",
    repo: "/tmp/r",
    worktree: "/tmp/w",
    branch: "drive/tide-demo",
    mergeTaskId: "bl-tide-demo--merge",
  });
  // 2026-12-23 19:14 实证：交付提交已把 change 移进 archive/ 后，再跑 4/8
  // `openspec validate tide-demo --strict` 必然失败 → exit 6，只差 push/admit 的
  // merge 卡永远收不了口。validate/archive 必须包在 `if [ -d "$CHDIR" ]` 里。
  const guardAt = script.indexOf('if [ -d "$CHDIR" ]; then');
  const ensureAt = script.indexOf("openspec-ensure-purpose.mjs");
  const archiveAt = script.indexOf("openspec archive");
  const elseAt = script.indexOf("已归档：$CHDIR 不存在");
  const fiAt = script.indexOf("\nfi\n", elseAt);
  assert.ok(guardAt > 0, "必须有 [ -d \"$CHDIR\" ] 守卫");
  assert.ok(guardAt < ensureAt && ensureAt < archiveAt, "ensure-purpose / validate / archive 都在守卫内");
  assert.ok(elseAt > archiveAt, "已归档分支在 archive 之后");
  assert.ok(fiAt > elseAt, "if 块要闭合");
  assert.ok(script.indexOf("7/8 push") > fiAt, "7/8 push 在 if 块之后，两态都跑");
  const parsed = spawnSync("bash", ["-n"], { input: script, encoding: "utf8" });
  assert.equal(parsed.status, 0, parsed.stderr);
});

test("⑥ 已归档再入分支也回显 eval delta（否则 archived 的 merge 卡 eval-delta 永远 unknown）", () => {
  const script = stewardOneShotScript({
    change: "tide-demo",
    repo: "/tmp/r",
    worktree: "/tmp/w",
    branch: "drive/tide-demo",
    mergeTaskId: "bl-tide-demo--merge",
  });
  const elseAt = script.indexOf("已归档：$CHDIR 不存在");
  const fiAt = script.indexOf("\nfi\n", elseAt);
  assert.ok(elseAt > 0 && fiAt > elseAt);
  const archivedBranch = script.slice(elseAt, fiAt);
  // 2026-12-23 20:05 实测：归档后 notes/steward-merge.md 早已随 main 走了，changedFiles
  // 里没有 .md → gate 的 evalDeltaFromEvidence 只能读回合输出；archived 分支不回显
  // eval delta，P1 的 merge 卡就永远停在 missing:["ci","eval-delta"]。
  assert.match(archivedBranch, /eval delta/);
  assert.match(archivedBranch, /tide-eval-delta-lines\.mjs/);
  // 回显文本必须真能被 gate 的 parseEvalDelta 解析（同一条规则的端到端断言）。
  const sample = ["eval delta (archived re-entry):", "eval delta:", "done_cards_aligned: 1", "gate_pass_code: 90%"].join("\n");
  assert.ok(parseEvalDelta(sample), "gate 必须能从 archived 回显文本里抽出 eval delta");
});

test("⑦ resolvePlanPathFor：已归档 change 只有 steward 回合能找回 archive 里的 tasks.yaml", () => {
  const { resolvePlanPathFor } = mod;
  assert.equal(typeof resolvePlanPathFor, "function");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "plan-path-"));
  const mk = (rel, body = "") => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };
  try {
    mk("openspec/changes/active-demo/tasks.yaml", "tasks: []\n");
    mk("openspec/changes/archive/2026-12-23-archived-demo/tasks.yaml", "tasks: []\n");
    // active：两岗都直达 changes/<id>/tasks.yaml
    const active = resolvePlanPathFor({ change: "active-demo", openspecRoot: "openspec", planRootRepo: root, repoRoot: root, role: "steward" });
    assert.equal(active, path.join(root, "openspec/changes/active-demo/tasks.yaml"));
    const activeImpl = resolvePlanPathFor({ change: "active-demo", openspecRoot: "openspec", planRootRepo: root, repoRoot: root, role: "implementer" });
    assert.equal(activeImpl, path.join(root, "openspec/changes/active-demo/tasks.yaml"));
    // archived：steward 找回 archive 计划；implementer 不得复活归档 change
    const arch = resolvePlanPathFor({ change: "archived-demo", openspecRoot: "openspec", planRootRepo: root, repoRoot: root, role: "steward" });
    assert.equal(arch, path.join(root, "openspec/changes/archive/2026-12-23-archived-demo/tasks.yaml"));
    assert.equal(resolvePlanPathFor({ change: "archived-demo", openspecRoot: "openspec", planRootRepo: root, repoRoot: root, role: "implementer" }), null);
    // 红对照：没有任何 archive 的未知 change → null
    assert.equal(resolvePlanPathFor({ change: "ghost-demo", openspecRoot: "openspec", planRootRepo: root, repoRoot: root, role: "steward" }), null);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
