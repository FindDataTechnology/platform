#!/usr/bin/env node
// Acceptance for facet-interaction-surface-status — 蓝图状态必须与 change 完成度一致。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";

const ROOT = process.cwd();
const read = (p) => readFileSync(path.join(ROOT, p), "utf8");
const run = (cmd, args) => execFileSync(cmd, args, { cwd: ROOT, encoding: "utf8", stdio: "pipe" });

const BP = "product-blueprints/interaction-surface.yaml";
const EVIDENCE = "openspec/changes/facet-interaction-surface-status/notes/story-change-evidence.md";
const bp = read(BP);

// 只在 user_stories: 段内数故事；outcomes 也是 `- id:` 开头但没有 status，跨段懒匹配会把 O1 误算成故事
function parseStories(text) {
  const at = text.indexOf("\nuser_stories:");
  if (at < 0) return [];
  const block = text.slice(at);
  const re = /^- id: (\S+)\n(?:(?!^- id: )[\s\S])*?^  status: (\S+)/gm;
  return [...block.matchAll(re)].map((m) => ({ id: m[1], status: m[2] }));
}

/** 判据本体：返回问题清单（空 = 通过）。负例只需把它跑在改写后的文本上。 */
function audit(text, evidence) {
  const problems = [];
  const version = Number(/^version:\s*(\d+)/m.exec(text)?.[1] ?? 0);
  if (version < 2) problems.push(`蓝图版本仍为 ${version}，未回填`);
  const stories = parseStories(text);
  if (stories.length < 15) problems.push(`故事数应 ≥15，实得 ${stories.length}`);
  const drafts = stories.filter((s) => s.status === "draft").map((s) => s.id);
  const ready = stories.filter((s) => s.status === "ready").map((s) => s.id);
  if (ready.length < 8) problems.push(`仅 ${ready.length} 个故事 ready，与 6 个近乎完成的 change 不符`);
  if (drafts.length > 0) problems.push(`仍有未解释的 draft：${drafts.join(", ")}`);
  if (!text.includes("packages/ds") && !text.includes("subtree")) problems.push("未如实登记未完成项");
  const unbacked = ready.filter((id) => !evidence.includes(id));
  if (unbacked.length) problems.push(`ready 故事没有证据行：${unbacked.join(", ")}`);
  return { problems, stories, ready, drafts };
}

assert.ok(existsSync(path.join(ROOT, EVIDENCE)), `缺 ${EVIDENCE}`);
const evidence = read(EVIDENCE);

const result = audit(bp, evidence);
assert.deepEqual(result.problems, [], result.problems.join("；"));
console.log(`PASS ${result.stories.length} 故事：ready ${result.ready.length} / draft ${result.drafts.length}`);
assert.ok(bp.includes("subtree") || bp.includes("packages/ds"), "未如实登记未完成项");

run(process.execPath, ["scripts/check-product-blueprint.mjs", "--strict", BP]);
console.log(`PASS ${result.ready.length} 个 ready 故事均在证据表点名`);
console.log("PASS check-product-blueprint --strict");

// 负例自证：任取一个 ready 伪改成 draft，判据必须红（drafts 必须为空）
const oneDraft = bp.replace(/^  status: ready$/m, "  status: draft");
assert.ok(audit(oneDraft, evidence).problems.length > 0, "负例未判红：单条 ready 伪改 draft 仍通过");
// 负例自证：抽掉某个 ready 故事在证据表的行，判据必须红
const stripped = evidence.replace(/^\| `us-widget-kit` .*$/m, "");
assert.ok(audit(bp, stripped).problems.some((p) => p.includes("us-widget-kit")), "负例未判红：证据缺行仍通过");
console.log("PASS 负例：伪改状态 / 证据缺行均判红");

console.log("facet-interaction-surface-status: ALL PASS");
