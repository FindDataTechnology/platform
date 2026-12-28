# marketing-signal-to-lead-campaign-evidence Specification

## Purpose

marketing 蓝图的 `us-mkt-signal-to-lead-campaign` 提供可执行的「信号 → 线索 → 战役」链路：把一条营销信号归一成指纹 `signal_ref` 并幂等落成线索、归组到战役、写出带 `review_id` 的战役复盘快照，支持按 `review_id` / `lead_id` / `signal_ref` 三段回查，并以冻结的带日期端到端回执与两条场景判据证明链路可跑。

## Requirements

### Requirement: 营销信号转成线索并关联战役，返回线索 id 与带日期的战役复盘记录

marketing 蓝图的 `us-mkt-signal-to-lead-campaign` SHALL 提供一条可执行链路：`lib/marketing-lead-campaign.js` 的 `LeadCampaignStore.convertSignalToLead`（CLI：`scripts/marketing-lead-campaign.mjs convert`）把一条营销信号归一成指纹 `signal_ref` 并落成线索，线索 MUST 归到某战役，同时落一条带 `review_id` 的战役复盘快照，返回体 MUST 含线索 id 与关联的战役复盘记录。

#### Scenario: 把一条信号落成线索并关联战役（acc-mkt-chain-1）

- **GIVEN** 一条真实 marketing-signals 行形状的营销信号与一个战役名称，真实 SQLite 文件
  已由 `ensureSchema` 幂等建表
- **WHEN** 运行 `node scripts/test-marketing-signal-to-lead-campaign.mjs --story us-mkt-signal-to-lead-campaign --scenario acc-mkt-chain-1`
- **THEN** 退出 0：`convertSignalToLead` 返回 `lead_id`（`lead_*`）与 `campaign_review`
  （`review_id` 为 `mrv_*`、`campaign_id` 一致、`lead_count=1`、`by_status={new:1,
  following_up:0, closed:0}`、`status_label=新`）
- **AND** 同一 `signal_ref` 重复转换 `deduplicated=true` 且 lead_id / review_id 不变、线索仍
  1 条；已归到别的战役时被 409 `LEAD_ALREADY_IN_OTHER_CAMPAIGN` 拒绝并回滚，不静默改归
- **AND** 缺来源/缺事件/非法日期被 `INVALID_SIGNAL` 拒绝，未知战役 id 被
  `CAMPAIGN_NOT_FOUND` 拒绝；关闭连接重开 SQLite 文件后按 `review_id` / `lead_id` /
  `signal_ref` 回查「信号 / 线索 / 战役 / 复盘记录」三段一致

### Requirement: 端到端带日期真实回执覆盖信号、线索、战役三段且可回查

`us-mkt-signal-to-lead-campaign` SHALL 有冻结的带日期端到端回执 `openspec/changes/marketing-signal-to-lead-campaign-evidence/receipts/2026-12-28-signal-to-lead-campaign.json`：其信号段 MUST 来自 marketing-signals MCP `signals_recent` 的真实信号行，线索段 MUST 由真实 CLI `convert` 落库得到，战役段 MUST 指向该战役复盘记录 `review_id` 与读数，且回执 MUST 记录三次回查结果与幂等不变量。

#### Scenario: 给出链路端到端带日期真实回执并回查（acc-mkt-chain-2）

- **GIVEN** 冻结回执（2026-12-28）与其中 `provenance.kind=live-mcp-call+local-sqlite-run`
- **WHEN** 运行 `node scripts/test-marketing-signal-to-lead-campaign.mjs --story us-mkt-signal-to-lead-campaign --scenario acc-mkt-chain-2`
- **THEN** 退出 0：`receipt_date=2026-12-28` 且 `captured_at` 的北京时间日期同日；三段
  `segments.signal`（来源/事件/日期/指纹/`signal_ref`）、`segments.lead`（`lead_id`/new/新/
  `signal_ref`）、`segments.campaign`（`campaign_id`/名称/`review_id`/`lead_count≥1`/
  `by_status.new≥1`）齐全且互相对得上
- **AND** 回执记录信号段端点、工具、采集时刻与 `source_failures`，如实标注来源为「实时
  MCP 只读信号 + 本地 SQLite 落库」而非生产 CRM 回执；三次独立进程回查 `matched=true`、
  幂等不变量成立；用回执信号在新 SQLite 文件重放后 `lookupChain({review_id})` 回查指纹/
  来源/线索状态/战役名/复盘读数与回执一致
