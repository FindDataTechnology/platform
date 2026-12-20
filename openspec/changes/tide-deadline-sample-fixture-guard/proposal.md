---
story: none
story_exempt_reason: "纯工具/测试基建：动态回合死线样本被测试夹具行污染导致 p75 塌缩——修复采样与反馈读面，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-deadline-sample-fixture-guard — 动态死线样本/反馈不采测试夹具行

## Why（2026-12-20 11:37–11:49 巡检 #30 实测）

11:37:30 起 12 条 claude lane 起跑，11:42:53–11:43:43 其中 **9 张 implement 卡同时 `task.settled{reason:incomplete}`，
evidenceRef.rounds[0] = {reason: turn_timeout, timeoutMs: 329303, verdict: not_converged, progress:{commits:0, changedFiles:0}}**：
bl-tide-story-gate-reads-main--1.1、bl-tide-archived-change-readibility--1.1、bl-tide-segment-budget-session-key--1.1、
bl-platform-data-migration-cheap5--1.1、bl-agent-context-injection--1.1、bl-crawl-capability-portable--1.1、
bl-tide-pg-sync-multi-exec--1.1、bl-tide-pg-test-isolation--1.1、bl-fix-ci-image-build-check-20261219--1.1（全部 claude 小卡）。

根因（`scripts/tide-run-backlog.mjs` 动态死线 `dynamicDeadlineMsFor`）：

1. `deadlineSamplesOf()`（~L491）取「最近 40 张 `status='done' AND kind='implement'`」的 wall（claimed→首个终态）做 p75；
   **这 40 行里混着 13 张测试夹具行**（`task-5b3e…` 等 10 张 11:20–11:24 写入，wall 8–254ms；另有 3 张 07:00–07:09），
   它们的 `wave_id` 全是 `wave-…`（夹具波：`wave-1797737067859-…`、`wave-probe-merge`、`wave-3-…`），
   真实波的 wave_id 是 `backlog-…`。夹具样本把 40 张样本的 p75 从 **1751835ms（29.2min，剔除后 n=28）** 压到
   **329303ms（5.49min，n=23）**（329303 这个值本身是 07:50 一张真实样本，被混排推到 p75 位）。
2. 2026-12-17 立的 `dynamicDeadlineMsFor` 以 calibrated（样本 p75）优先于 baseline（小卡 20min / 大卡 40min），
   MIN_MS=300000 只兜底不纠偏 → 全部 implement 卡死线塌到 329303ms（5.5 分钟），claude 大活刚起手就被砍死。
3. `deadlineFeedbackOf()`（~L518）同样按「最近 20 张同类卡」排序，也被夹具行混入（本轮实测剔除后 times=4 / smooth=0）。

夹具行来源：11:20–11:24 一组测试打进了真实 PG 台账（`task-*` 166 行、`wave-17977370…` 波 25 个），
属在途 `tide-pg-test-isolation` 覆盖范围（测试隔离）。但「**死线采样/反馈读面不设污染防线**」本身是独立缺陷：
台账里只要再进一批夹具行（任何测试泄漏都会），所有 implement 卡死线就会再次塌到 MIN。

## What Changes

1. `scripts/tide-run-backlog.mjs`
   - `deadlineSamplesOf()`：WHERE 增 `AND (l.wave_id IS NULL OR l.wave_id NOT LIKE 'wave-%')`——夹具波（`wave-%`）不当样本；
   - `deadlineFeedbackOf()`：同一过滤（连续超时/顺利计数也不采夹具行）。
   两处 `LIMIT` 仍按过滤后取数（先过滤再排行，不会因为夹具行挤占名额让样本数 < MIN_SAMPLES）。
2. 新增回归测试 `scripts/test-deadline-sample-fixture-guard.mjs`：
   用临时 SQLite 台账造 10 张 `wave-…` 夹具 done implement 行（wall 8–250ms）+ 8 张 `backlog-…` 真实行（wall≈600000ms），
   断言 `deadlineSamplesOf({kind:'implement', db})` 返回的样本不含夹具 wall、p75 ≥ MIN_MS（300000）；
   同法断言 `deadlineFeedbackOf` 不吃夹具行。改前必红（p75≈250ms）、改后绿。
3. break-glass 已热补（主树未提交，巡检 #30 11:48:43 落盘、`node --check` rc=0）：
   过滤后 `deadlineSamplesOf({kind:'implement'})` 实测 n=28、p75=**1751835**（29.2min），
   `feedbackFactorOf(timeouts=4)=2.0` → implement 卡死线 ≈ 3503670ms（58.4min）。

## Acceptance

- 改前必红：`node --test scripts/test-deadline-sample-fixture-guard.mjs` 红（夹具行被采、p75 塌 < MIN_MS）。
- 改后：`node --test scripts/test-deadline-sample-fixture-guard.mjs` 绿；`node --check scripts/tide-run-backlog.mjs` rc=0；
  `openspec validate tide-deadline-sample-fixture-guard --strict` 通过。
- 真实 PG 读面复核（带 `TIDE_PG_*`）：`deadlineSamplesOf({kind:'implement'})` p75 > 300000（不再 = 329303）。