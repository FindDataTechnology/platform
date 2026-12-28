---
lane: fix
stories:
  - us-gov-watermark-regression-guard
---

# Change: gov-politics-watermark-regression-evidence

## Why

`us-gov-watermark-regression-guard`（水位回退不被当成正常推进吞掉）已有实现落地：`lib/gov-watermark-regression.js` 的 `guardWatermarkRegression`、`lib/gov-watermark-regression.test.mjs` 12 条单测、合成契约样例 `test/fixtures/gov/watermark-regression.json` 与 `scripts/test-gov-politics-stories.mjs` 的 `acc-gov-reg-1` / `acc-gov-reg-2` 两条可复跑探针均已通过；但蓝图故事没有关联任何载体 change，也没有 change 级 `acceptance.yaml` 声明，实时缺口扫描仍报 `no_linked_change` / `evidence_missing`（`linked changes: (none)`）。

本 change 补齐故事证据载体：新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景绑定到既有探针命令；在 `product-blueprints/gov-politics.yaml` 的 `us-gov-watermark-regression-guard` 上登记 `links.changes: [gov-politics-watermark-regression-evidence]`（version 11→12 并追加 history v12），故事正文、acceptance 文本与 `status: draft` 均不改。样例显式标注合成契约形状（`_fixture.not_a_receipt=true`），不是 fd-info 实时回执，故事保持 `draft`，不手改 `verified`。

## Stories

- `us-gov-watermark-regression-guard` — 水位回退不被当成正常推进吞掉（r-ops-monitor / r-gov-analyst）：当某来源新一轮水位早于上一轮或条目 id 不回指上一轮时，明确标出回退并保留上次高水位；当前 watermark_published=null 对照上一轮非空水位判为异常候选并附 lag_p95_seconds 与 consecutive_failures，不把 null 当作 0 或正常水位。

## What Changes

- 新增 `openspec/changes/gov-politics-watermark-regression-evidence/acceptance.yaml`：2 条 dotted 场景声明（`us-gov-watermark-regression-guard.acc-gov-reg-1` / `acc-gov-reg-2`），`target` 指向 `node scripts/test-gov-politics-stories.mjs --story us-gov-watermark-regression-guard --scenario <id>`。
- 在 `product-blueprints/gov-politics.yaml` 的 `us-gov-watermark-regression-guard` 故事上登记 `links.changes: [gov-politics-watermark-regression-evidence]`（附实现指针注释），version 11→12 并追加 history v12；故事正文、acceptance 文本与 `status: draft` 均不改。
- 新增 `specs/gov-politics-watermark-regression-evidence/spec.md` 规格增量，锁住两条验收场景判据与「合成样例不构成实时回执、故事保持 draft」的证据边界。
- 复用既有实现与探针（本 change 不重复实现）：`lib/gov-watermark-regression.js`、`lib/gov-watermark-regression.test.mjs`、`test/fixtures/gov/watermark-regression.json`、`scripts/test-gov-politics-stories.mjs`。

## Non-goals

- 不改 `us-gov-watermark-regression-guard` 的蓝图正文、acceptance 文本与 `draft` 状态，不手改 `verified`；
- 不接 `fd-info` 线上 MCP 面、不伪造带日期的 `stream_health` 调用回执；
- 不重复实现 `guardWatermarkRegression`，不改既有场景判据、单测与样例；
- 不改 `server.js` / RBAC 路由与无关模块。

## Impact

- 文档/规格：`openspec/changes/gov-politics-watermark-regression-evidence/*`、`product-blueprints/gov-politics.yaml`、`docs/tide/sprints/sprint-20261229-061321/pkt-044-change-summary/instance.json`。
- 无新增运行时依赖；仅在仓内以 node:test 与 CLI 探针执行。
