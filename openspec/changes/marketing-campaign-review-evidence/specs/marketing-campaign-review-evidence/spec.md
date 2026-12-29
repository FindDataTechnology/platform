# marketing-campaign-review-evidence Specification

## Purpose

锁定 marketing 蓝图 `us-mkt-campaign-review`（「战役可回查——线索按战役归组，复盘有读数」）两条验收场景的证据口径：打开某战役读出该战役的线索数与各自状态（新 / 跟进中 / 关闭）；某线索从一个战役改归另一个后回查两个战役，归组随之更新、历史归属可查且原始关联记录不丢失。证据以本仓 `lib/marketing-campaign-review.js` 的真实存储逻辑与 `scripts/test-marketing-stories.mjs` 的 `acc-mkt-rev-1` / `acc-mkt-rev-2` 场景探针（内存 SQLite 真跑同一份建表语句）、以及 `test/marketing-campaign-review.test.mjs` 的真实迁移 v161 + express loopback HTTP 路由测试为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: 打开某战役读出线索数与各自状态（新/跟进中/关闭）

`POST /api/marketing/leads` SHALL 要求 `campaign_id` 必填并支持 `signal_ref` 回指上游信号；线索状态闭集 MUST 为 `new` / `following_up` / `closed`（文案 新 / 跟进中 / 关闭），初始默认 `new`，闭集外状态 MUST 被拒绝（400 `INVALID_LEAD_STATUS`）。`GET /api/marketing/campaigns/:campaignId/review` SHALL 返回 `lead_count`、`by_status`（三状态计数之和 MUST 等于 `lead_count`）、`status_labels`、`leads` 与 `attribution_history`；未知战役 404；状态推进后读数 MUST 更新且 `lead_count` 不变。

#### Scenario: acc-mkt-rev-1

- **GIVEN** 信号已转成线索并关联战役（`us-mkt-signal-to-lead-campaign` 的上游：一条战役下有三条线索，状态分别为 新 / 跟进中 / 关闭，各带 `signal_ref`）
- **WHEN** 运行 `node scripts/test-marketing-stories.mjs --story us-mkt-campaign-review --scenario acc-mkt-rev-1`（或经真实 loopback HTTP 打开 `GET /api/marketing/campaigns/:campaignId/review`）
- **THEN** 退出 0 并输出 `pass us-mkt-campaign-review.acc-mkt-rev-1: 打开战役：lead_count=3，新/跟进中/关闭各 1`：`lead_count=3`，`by_status={new:1, following_up:1, closed:1}`，`leads` 的 `status_label` 为 新 / 跟进中 / 关闭；`test/marketing-campaign-review.test.mjs` 的 acc-mkt-rev-1 用例进一步断言真实迁移 v161 建表、`status_labels` 固定文案、状态推进 新→跟进中 后 `by_status={new:0, following_up:2, closed:1}` 且战役列表与复盘读数同口径

### Requirement: 改归后两个战役归组更新，历史归属可查且原始关联记录不丢失

`POST /api/marketing/leads/:leadId/reassign` SHALL 把线索改归目标战役（`campaign_id` 必填；未知线索/目标 404；原地改归 409），线索状态原样保留。归属台账 MUST 只增不删：旧记录只封口（写 `unassigned_at` 与 `moved_to_campaign_id`，`link_id` / `assigned_at` 不改写），新记录带 `moved_from_campaign_id` / `reason` / 递增 `seq`。改归后回查两战役归组随之更新且 `attribution_history` 仍含原始记录；`GET /api/marketing/leads/:leadId/history` MUST 按 `seq` 返回全部归属记录。

#### Scenario: acc-mkt-rev-2

- **GIVEN** 一条线索当前归属战役 A（原始关联记录 `link_id` / `assigned_at` 已存在，状态 跟进中），战役 B 为目标战役
- **WHEN** 运行 `node scripts/test-marketing-stories.mjs --story us-mkt-campaign-review --scenario acc-mkt-rev-2`（或经真实 loopback HTTP 调 `POST /api/marketing/leads/:leadId/reassign` 改归 A→B 后回查 A/B 两战役）
- **THEN** 退出 0 并输出 `pass us-mkt-campaign-review.acc-mkt-rev-2: 改归 A→B：A lead_count 1→0、B 0→1；原始 link_id/assigned_at 保留，历史 2 条可查`：A 的 `lead_count=0` 且 `attribution_history` 仍含原 `link_id`（`active=false`、`moved_to_campaign_id=B`）；B 的 `lead_count=1` 且新归属 `moved_from_campaign_id=A`；线索历史按 `seq` 列出 2 条（A 封口 + B 活跃）；`test/marketing-campaign-review.test.mjs` 的 acc-mkt-rev-2 用例进一步断言真实迁移 v161 + loopback HTTP 下再改归 B→C 后历史 3 条 `[[1,A,false],[2,B,false],[3,C,true]]` 且战役 A 原始记录一字未改

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/marketing-campaign-review-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/marketing.yaml` 的 `us-mkt-campaign-review` MUST 在 `links.changes` 登记 `marketing-campaign-review-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs marketing-campaign-review-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml` 与 `openspec validate marketing-campaign-review-evidence --type change --strict`
- **THEN** 第一条输出 `marketing-campaign-review-evidence: 2 scenario declaration(s) valid`（exit 0），第二条输出 `product-blueprints/marketing.yaml: OK — 12 story(ies), version 10`（exit 0），第三条输出 `Change 'marketing-campaign-review-evidence' is valid`（exit 0）