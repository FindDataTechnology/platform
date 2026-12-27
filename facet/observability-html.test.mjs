// Static/DOM-free checks for the observability dashboard capability-loop panel:
// the section + pills exist, the refresh function fetches /api/capability/loop,
// it is wired into refreshAll and the 60s timer, and the inline script parses.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HTML = fs.readFileSync(path.join(HERE, "web", "public", "observability.html"), "utf8");

test("observability.html has the capability-loop panel with fetch, cards, table, interactive approval and drafts wired in", () => {
  assert.match(HTML, /<section>\s*<h2>能力装配自迭代闭环（L4）/);
  for (const id of ["cap-snaps", "cap-execs", "cap-drafts", "cap-applied", "capCards", "capTable", "capProposals", "caperr"]) {
    assert.ok(HTML.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.match(HTML, /fetch\("api\/capability\/loop\?days=7", \{ cache: "no-store" \}\)/);
  assert.match(HTML, /async function refreshCapability\(\)/);
  assert.match(HTML, /refreshEval\(\), refreshCapability\(\)/);
  assert.match(HTML, /setInterval\(refreshCapability, 60000\)/);
  // interactive approval entry: buttons → POST api/capability/revisions/{approve,reject,apply}
  assert.match(HTML, /async function capDecision\(kind, encId\)/);
  assert.match(HTML, /onclick="capDecision\('approve','\$\{enc\}'\)"/);
  assert.match(HTML, /onclick="capDecision\('apply','\$\{enc\}'\)"/);
  assert.match(HTML, /onclick="capDecision\('reject','\$\{enc\}'\)"/);
  assert.match(HTML, /fetch\("api\/capability\/revisions\/" \+ kind/);
  assert.match(HTML, /独立复核人（须与批准人不同/);
  assert.match(HTML, /修订补丁 JSON/);
  assert.match(HTML, /acceptanceGuide/);
  // honest error path: !ok throws and lands in #caperr, never silently renders zeros
  assert.match(HTML, /if \(!r\.ok\) throw new Error\(r\.error \+ " " \+ \(r\.detail \|\| ""\)\);/);
  assert.match(HTML, /caperr"\)\.textContent = "读取 \/api\/capability\/loop 失败："/);
});

test("observability.html inline script compiles", () => {
  const m = HTML.match(/<script>([\s\S]*)<\/script>/);
  assert.ok(m, "inline <script> block found");
  assert.doesNotThrow(() => new Function(m[1]), "inline script has no syntax errors");
});
test("observability.html 工位墙按在跑/启动中/异常/空闲分组渲染", () => {
  assert.match(HTML, /\.wall-grouped/);
  assert.match(HTML, /\.seat-group-title/);
  for (const key of ["working", "preparing", "troubled", "idle"]) {
    assert.ok(HTML.includes(`key: "${key}"`), `missing seat group ${key}`);
  }
  assert.match(HTML, /data-group="\$\{g\.key\}"/);
});

test("observability.html has the Goal Loop panel wired to /api/goal/loops with execution metadata", () => {
  assert.match(HTML, /<h2>目标驱动自迭代（Goal Loop）/);
  for (const id of ["goal-total", "goal-active", "goal-paused", "goal-done", "goalCards", "goalTable", "goalerr"]) {
    assert.ok(HTML.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.match(HTML, /fetch\("api\/goal\/loops", \{ cache: "no-store" \}\)/);
  assert.match(HTML, /async function refreshGoals\(\)/);
  assert.match(HTML, /refreshCapability\(\), refreshGoals\(\)/);
  assert.match(HTML, /setInterval\(refreshGoals, 60000\)/);
  assert.match(HTML, /读取 \/api\/goal\/loops 失败：/);
  assert.match(HTML, /ex\.workTaskId/);
  assert.match(HTML, /ex\.localVerify/);
  assert.match(HTML, /ex\.ciVerify/);
  assert.match(HTML, /g\.pauseReason/);
});

test("observability.html has the long-term collaboration metrics panel with snapshot + compare + honest nulls/errors", () => {
  assert.match(HTML, /<h2>长期协作指标 /);
  for (const id of [
    "collab-metrics", "cm-schema", "cm-catalog", "cm-complete", "cm-missing",
    "cm-tenant", "cm-window", "cm-generation", "cm-profile", "cm-harness", "cm-role", "cm-cohort",
    "cmCards", "cmFamilies", "cmTable", "cmErr",
    "cm-compare-mode", "cm-left", "cm-right", "cm-reg-count", "cmCompareCards", "cmCompareTable", "cmCompareErr",
    "cmCompareInfo", "cmTrendInfo",
  ]) {
    assert.ok(HTML.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.match(HTML, /fetch\("api\/collab-metrics\?" \+ qs\.toString\(\), \{ cache: "no-store" \}\)/);
  assert.match(HTML, /fetch\("api\/collab-metrics\/compare\?" \+ qs\.toString\(\), \{ cache: "no-store" \}\)/);
  assert.match(HTML, /fetch\("api\/collab-metrics\/cohorts\?tenant="/);
  assert.match(HTML, /async function refreshCollabMetrics\(\)/);
  assert.match(HTML, /async function refreshCollabCohorts\(\)/);
  assert.match(HTML, /async function refreshCollabCompare\(\)/);
  assert.match(HTML, /refreshNarratives\(\), refreshCollabMetrics\(\)/);
  assert.match(HTML, /setInterval\(refreshCollabMetrics, 60000\)/);
  // errors are explicit, never rendered as zero-valued metrics
  assert.match(HTML, /读取 \/api\/collab-metrics 失败：/);
  assert.match(HTML, /读取 \/api\/collab-metrics\/compare 失败：/);
  assert.match(HTML, /if \(unit === "seconds"\) \{[\s\S]*abs >= 3600[\s\S]*\+ " h";[\s\S]*\+ " s";/);
  assert.match(HTML, /if \(unit === "hours"\) return sign \+ n\.toFixed\(2\) \+ " h";/);
  assert.match(HTML, /口径不同：/);
  // missing values render as em-dash
  assert.match(HTML, /<span class="nullval">—<\/span>/);
  assert.match(HTML, /北极星接力成功率/);
  assert.match(HTML, /护栏告警/);
  // O11 compare usability + consecutive-window trend
  assert.match(HTML, /function cmCohortPairMode\(/);
  assert.match(HTML, /function cmPickCohortPair\(/);
  assert.match(HTML, /async function refreshCollabTrend\(/);
  assert.match(HTML, /fetch\("api\/collab-metrics\/trend\?" \+ qs\.toString\(\), \{ cache: "no-store" \}\)/);
  assert.match(HTML, /暂无可比 cohort：需要同租户、同口径版本、同窗口大小的两代或两 profile 快照/);
  assert.match(HTML, /不可对比：/);
  assert.match(HTML, /连续窗口回归检查/);
});

test("observability.html has BDD acceptance coverage panel wired to /api/tide/stories", () => {
  assert.match(HTML, /<section id="bdd-acceptance">/);
  assert.match(HTML, /<h2>BDD 验收覆盖 /);
  for (const id of ["bdd-ratio", "bdd-stories", "bdd-declared", "bdd-missing", "bddCards", "bddTable", "bdderr"]) {
    assert.ok(HTML.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.match(HTML, /fetch\("api\/tide\/stories", \{ cache: "no-store" \}\)/);
  assert.match(HTML, /async function refreshBddCoverage\(\)/);
  assert.match(HTML, /refreshCollabMetrics\(\), refreshBddCoverage\(\)/);
  assert.match(HTML, /setInterval\(refreshBddCoverage, 60000\)/);
  assert.match(HTML, /读取 \/api\/tide\/stories 失败：/);
  assert.match(HTML, /acceptance\.available=false/);
  assert.match(HTML, /scenarioCoverage/);
  assert.match(HTML, /缺声明场景/);
});

test("observability.html has the Spec-Driven Harness layer panel wired to /api/harness/overview", () => {
  assert.match(HTML, /<section id="harness-layer">/);
  assert.match(HTML, /<h2>规范驱动 Harness 层 /);
  for (const id of [
    "hl-contract-stories", "hl-open-failures", "hl-ready-caps", "hl-capability-candidates", "hl-memory-candidates", "hl-memory-maintenance", "hl-memory-reviews", "hl-memory-review-queue", "hl-memory-review-batches", "hl-memory-transfer", "hl-memory-conflicts", "hl-memory-lineage", "hl-hygiene", "hl-recall", "hl-interactions",
    "harnessCards", "harnessContractTable", "harnessCapsTable", "harnessCapCandidateTable", "harnessMemoryTable", "harnessMemoryCandidateTable", "harnessMemoryMaintenanceTable", "harnessMemoryReviewQueueTable", "harnessMemoryReviewBatchTable", "harnessMemoryTransferTable", "harnessMemoryConflictTable", "harnessMemoryLineageTable", "harnessMemoryReviewTable", "harnessInteractionsTable", "harnessRuntimeTable", "hl-runtime-assemblies",
    "harnessRuntimeExecTable", "harnessRuntimeCheckpointTable", "hl-runtime-executions", "hl-runtime-checkpoints", "harnesserr",
  ]) {
    assert.ok(HTML.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.match(HTML, /fetch\(harnessOverviewUrl, \{ cache: "no-store" \}\)/);
  assert.match(HTML, /api\/harness\/overview\?projectId=/);
  assert.match(HTML, /async function refreshHarnessLayer\(\)/);
  assert.match(HTML, /refreshBddCoverage\(\), refreshHarnessLayer\(\)/);
  assert.match(HTML, /setInterval\(refreshHarnessLayer, 60000\)/);
  assert.match(HTML, /读取 \/api\/harness\/overview 失败：/);
  assert.match(HTML, /harness-contract-audit\/1/);
  assert.match(HTML, /cdp-bridge-no-mcp|候选回执覆盖/);
  assert.match(HTML, /不伪造 0/);
  assert.match(HTML, /运行执行/);
  assert.match(HTML, /恢复检查点/);
  assert.match(HTML, /runtimeExecutions/);
  assert.match(HTML, /runtimeCheckpoints/);
  assert.match(HTML, /capabilityCandidates/);
  assert.match(HTML, /capability-candidate\/1/);
  assert.match(HTML, /能力候选/);
  assert.match(HTML, /capCandAudit/);
  assert.match(HTML, /memory-precipitation\/1/);
  assert.match(HTML, /记忆候选/);
  assert.match(HTML, /memCand/);
  assert.match(HTML, /记忆自主沉淀/);
  assert.match(HTML, /harnessMemoryCandidateTable/);
  assert.match(HTML, /memory-maintenance\/1/);
  assert.match(HTML, /记忆维护/);
  assert.match(HTML, /记忆自主维护/);
  assert.match(HTML, /memMaint/);
  assert.match(HTML, /harnessMemoryMaintenanceTable/);
  assert.match(HTML, /dry-run/);
  assert.match(HTML, /显式 apply/);
  assert.match(HTML, /memory-review\/1/);
  assert.match(HTML, /记忆评审/);
  assert.match(HTML, /记忆评审与固定/);
  assert.match(HTML, /memReview/);
  assert.match(HTML, /harnessMemoryReviewTable/);
  assert.match(HTML, /pinned/);
  assert.match(HTML, /memory-review-queue\/1/);
  assert.match(HTML, /memory-review-batch\/1/);
  assert.match(HTML, /记忆评审队列/);
  assert.match(HTML, /记忆评审批量/);
  assert.match(HTML, /harnessMemoryReviewQueueTable/);
  assert.match(HTML, /harnessMemoryReviewBatchTable/);
  assert.match(HTML, /memReviewQueue/);
  assert.match(HTML, /memReviewBatch/);
  assert.match(HTML, /review-batch/);
  assert.match(HTML, /memory-transfer-bundle\/1/);
  assert.match(HTML, /memory-transfer-import\/1/);
  assert.match(HTML, /记忆传递/);
  assert.match(HTML, /harnessMemoryTransferTable/);
  assert.match(HTML, /memTransfer/);
  assert.match(HTML, /transfer-import/);
  assert.match(HTML, /memory-conflict\/1/);
  assert.match(HTML, /memory-conflict-resolution\/1/);
  assert.match(HTML, /记忆冲突/);
  assert.match(HTML, /harnessMemoryConflictTable/);
  assert.match(HTML, /memConflict/);
  assert.match(HTML, /conflict-resolve/);
  assert.match(HTML, /memory-lineage\/1/);
  assert.match(HTML, /memory-lineage-summary\/1/);
  assert.match(HTML, /记忆血缘/);
  assert.match(HTML, /harnessMemoryLineageTable/);
  assert.match(HTML, /memLineage/);
  assert.match(HTML, /跨 harness/);
  assert.match(HTML, /记忆血缘与溯源审计/);
});

test("observability.html has the unified bench_obs observation panel wired to /api/tide/observation with fail-closed gaps", () => {
  assert.match(HTML, /<section id="unified-observation">/);
  assert.match(HTML, /<h2>统一观测 · bench_obs /);
  for (const id of ["obs-source", "obs-range", "obs-count", "obsCards", "obsTable", "obserr"]) {
    assert.ok(HTML.includes(`id="${id}"`), `missing #${id}`);
  }
  assert.match(HTML, /fetch\("api\/tide\/observation\?days=7", \{ cache: "no-store" \}\)/);
  assert.match(HTML, /async function refreshObservation\(\)/);
  assert.match(HTML, /refreshHarnessLayer\(\), refreshObservation\(\)/);
  assert.match(HTML, /setInterval\(refreshObservation, 60000\)/);
  assert.match(HTML, /读取 \/api\/tide\/observation 失败：/);
  assert.match(HTML, /no_denominator/);
  assert.match(HTML, /tide\.eval\.slot_hours_per_card_attributed_effective/);
});
