---
stories:
  - us-mkt-signal-to-lead-campaign
---

# marketing 故事证据：信号转成线索并关联战役复盘

## Stories

- us-mkt-signal-to-lead-campaign

## Why

marketing 蓝图的 `us-mkt-signal-to-lead-campaign`（acc-mkt-chain-1 / acc-mkt-chain-2）仍是
draft、没有挂任何 change，也没有可执行的场景证据生产者：

- `web/public/domains.json:2112` 的 distinct 声称「唯一把信号→线索→战役跑通」，但同条
  `channel_evidence` 只有 product 200（:2207-2212）；
- 两只注册 MCP（`market-public` / `marketing-signals`，market-annotations.json:17674、:18091）
  只读，均无 lead/campaign 工具，`marketing-signals` 只提供 `signals_recent` /
  `signals_by_entity` 两个查询工具；
- 仓内原本没有「把一条信号落成线索 → 关联战役 → 返回线索 id 与战役复盘记录」的可执行实现，
  也没有带日期的端到端回执。

本次补齐最小可执行链路（信号归一与指纹、线索幂等落库、战役归组、带 review_id 的复盘快照、
三段可回查）、本地真实采集的带日期回执与两条场景判据；不改故事正文与 `status: draft`。

## What Changes

1. 新增 `lib/marketing-lead-campaign.js`（零外部依赖，`node:crypto` + 注入的 SQL 句柄）：
   - `normalizeSignal(raw)`：按 marketing-signals 真实行形状（`{ source, entity, event, date,
     line, capability, signal, detail }`）归一，缺来源/缺事件/非法日期 fail-closed
     （`INVALID_SIGNAL`）；
   - `signalFingerprint`：来源（小写）+ 实体 + 事件 + 日期 的 sha256 前 16 位，
     `signal_ref = sig_<fingerprint>`，同信号（含大小写/空白差异）落到同一线索，不跟丢；
   - `LeadCampaignStore.convertSignalToLead({ signal, campaign, at })`：解析战役（按 id 找；
     仅给名称时同名复用、不存在则按名建；指定 id 不存在且没给名字 → `CAMPAIGN_NOT_FOUND`），
     幂等落线索（已有同 `signal_ref` 线索 → `deduplicated=true` 复用，不重复建；已归到别的战役
     → 409 `LEAD_ALREADY_IN_OTHER_CAMPAIGN` 不静默改归），写归属台账（`marketing_lead_campaign_links`
     active 首条）与带 `review_id` 的战役复盘快照（`marketing_campaign_reviews`，读数
     `lead_count` / `by_status{new,following_up,closed}` / 线索清单按当下冻结），返回
     `{ lead_id, lead, campaign, assignment, campaign_review, signal }`；
   - `lookupChain({ review_id | lead_id | signal_ref })` / `getReview` / `listReviews`：
     按任一键回查「信号 / 线索 / 战役 / 复盘记录」三段；
   - 前三张表（`marketing_campaigns` / `marketing_leads` / `marketing_lead_campaign_links`）列定义与
     `lib/marketing-campaign-review.js` 的同名表逐列一致（`CREATE TABLE IF NOT EXISTS`，合流后
     两套读面看到同一批线索），第四张表 `marketing_campaign_reviews` 只属于本链路；
     `ensureSchema()` 幂等。
2. 新增 `scripts/marketing-lead-campaign.mjs`：CLI 入口
   （`convert --db <sqlite> --signal <file|-> --campaign <名称> [--campaign-id <id>] [--at <ISO>]`
   / `lookup --db <sqlite> --review|--lead|--signal-ref` / `review --db --campaign`），
   真实读写 SQLite 文件，成功 stdout 一行 JSON、失败 stderr 一行 JSON + 非零退出。
3. 新增 `scripts/capture-marketing-lead-campaign.mjs` 与冻结回执
   `openspec/changes/marketing-signal-to-lead-campaign-evidence/receipts/2026-12-28-signal-to-lead-campaign.json`：
   - 用本机网关凭据（`FACET_MCP_KEY` 或 `~/.facet/credentials.json`，不写入回执）实时调
     `https://mcp.finddatatech.cloud/marketing-signals/mcp`：`initialize` → `tools/list` →
     `tools/call signals_recent`，取回一条真实信号行（本次为 `worldbank-procnotices` 世行采购
     公告，2026-12-16），并如实记录 `source_failures`（本次 `ted-notices` 出口层拒连 1 条）；
   - 把该信号喂给真实 CLI 子进程 `convert`（临时 SQLite 文件，`--at` = 采集时刻），重复
     `convert` 一次验幂等，再用独立子进程 `lookup` 按 `review_id` / `lead_id` / `signal_ref`
     回查三段；
   - 回执含 `signal`（上游原始行 + 归一段 + 指纹）、`lead`、`campaign`、`campaign_review`、
     `segments`（三段摘要）、`lookup`（三次回查命中）、`invariants`（幂等/回查不变量）、
     `provenance`（`live-mcp-call+local-sqlite-run`，如实写明「线上只读信号 + 本地落库链路，
     不是生产 CRM 回执」）。
4. 新增 `scripts/test-marketing-signal-to-lead-campaign.mjs`：两条场景判据
   - `acc-mkt-chain-1`：真实 SQLite 文件 + `ensureSchema` 幂等 → `convertSignalToLead` 返回
     `lead_id`（`lead_*`）与 `campaign_review`（`mrv_*`、lead_count=1、新=1）→ 同信号重复转换
     幂等（同 lead_id / 同 review_id、线索仍 1 条）→ 缺字段 / 战役不存在 / 改投别的战役分别
     `INVALID_SIGNAL` / `CAMPAIGN_NOT_FOUND` / 409 → 关闭连接重开新连接，按
     `review_id` / `lead_id` / `signal_ref` 回查三段一致；
   - `acc-mkt-chain-2`：回执存在且 `receipt_date=2026-12-28`、`captured_at` 北京时间日期一致、
     来源为实时 MCP + 本地 SQLite、三段（signal/lead/campaign）齐全且互相对得上、回执记录的
     三次回查命中与幂等不变量成立；再用回执里的上游信号在新 SQLite 文件上重放整条链路并按
     `review_id` 回查，指纹/来源/线索状态/战役名/复盘读数与回执一致。
5. 新增 `test/marketing-lead-campaign.test.mjs`：11 条单测（信号归一与指纹、fail-closed、
   ensureSchema 幂等、转换返回三段、重复转换幂等、改投 409 回滚、多信号复盘读数冻结、
   战役解析、lookupChain 三种键、真实文件落盘重开回查、无 db 句柄 fail-closed）。
6. `product-blueprints/marketing.yaml`：为 `us-mkt-signal-to-lead-campaign` 仅追加
   `links.changes: [marketing-signal-to-lead-campaign-evidence]`（双侧登记；不改故事正文、
   不改 status=draft、不动蓝图 version/history）。

## 判据口径

- `acc-mkt-chain-1`：把一条真实形状的营销信号落成线索并关联战役，返回线索 id（`lead_*`）与
  关联的战役复盘记录（`review_id`、`campaign_id`、`lead_count=1`、`by_status.new=1`、
  `status_label=新`）；同信号重复转换幂等；关闭连接重开 SQLite 文件后按 `review_id` /
  `lead_id` / `signal_ref` 回查三段一致；错单不静默（缺字段 400、战役不存在 404、改投 409）。
- `acc-mkt-chain-2`：冻结的 2026-12-28 回执（实时 marketing-signals MCP `signals_recent` 的
  `worldbank-procnotices` 信号 2026-12-16 + 本地临时 SQLite 真实 CLI 落库）覆盖 signal →
  lead → campaign 三段且字段互相对得上；回执记录的三次独立进程回查均命中；用回执信号重放
  链路得到同一指纹与一致的三段；`source_failures`（ted-notices 拒连 1 条）如实记录。

## 非目标与诚实边界

- 不改上游 MCP：`marketing-signals` / `market-public` 仍只读、仍无 lead/campaign 工具注册；
  本包在平台侧提供可运行的信号→线索→战役命令与复盘记录，**不**把上游工具清单改写成已有。
- 不新增 HTTP 路由/平台 PG 迁移/`db.js` 迁移；`marketing_campaign_reviews` 由 `ensureSchema`
  惰性建表，前三张表与 `lib/marketing-campaign-review.js` 同形（后者迁移已建表则不重建）。
- 回执是「实时线上只读信号 + 本地 SQLite 落库」的真实回执，不冒称生产 CRM 线上回执；
  故事 `status` 保持 draft，不手改 verified。