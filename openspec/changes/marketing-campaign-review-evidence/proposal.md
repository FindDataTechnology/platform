---
stories:
  - us-mkt-campaign-review
---

# Change: marketing-campaign-review-evidence

## Stories

- `us-mkt-campaign-review` — 战役可回查——线索按战役归组，复盘有读数（r-marketing-ops）。

## Why

`product-blueprints/marketing.yaml` 的 `us-mkt-campaign-review`（「战役可回查——线索按战役归组，复盘有读数」，`status: draft`）在本仓已有可跑实现与测试（上一批 pkt-020 落地，基线 `5c215bb79e676ae5a1330b573419894b5713ce76`）：

- `lib/marketing-campaign-review.js`：`MarketingCampaignStore` 负责「战役 + 线索 + 归属台账」；三张表 `marketing_campaigns` / `marketing_leads` / `marketing_lead_campaign_links`（同文件唯一 DDL 单一来源 `MARKETING_CAMPAIGN_REVIEW_STATEMENTS`）；线索状态闭集 `new` / `following_up` / `closed`（展示文案 新 / 跟进中 / 关闭）；`createLead` 要求 `campaign_id` 必填并可用 `signal_ref` 回指上游信号；归属台账只增不删——改归（`reassignLead`）只给旧记录封口（`unassigned_at` + `moved_to_campaign_id`），新记录带 `moved_from_campaign_id` / `reason` / `seq`，不「先删后插」；`campaignReview` 返回 `lead_count` / `by_status` / `leads` / `attribution_history` / `ever_lead_count` / `moved_out_count`，`leadHistory` 按 `seq` 返回完整归属历史。
- `server/routes/marketing-campaign-review.js` + `server.js`：`POST/GET /api/marketing/campaigns`、`GET /api/marketing/campaigns/:campaignId/review`、`POST /api/marketing/leads`、`GET /api/marketing/leads/:leadId/history`、`POST /api/marketing/leads/:leadId/status`、`POST /api/marketing/leads/:leadId/reassign`；走全局会话门（未加入 `server/auth.js` 的匿名豁免），错单不静默成功（404/409/400 明确返回错误码）。
- `db.js` v161 迁移 + `lib/platform-store.js` / `scripts/platform-pg-migrate.sql`：SQLite 与 PG 同形建出三张表。
- `test/marketing-campaign-review.test.mjs`：5 条真实路径测试（tmp 目录 SQLite 走完整迁移链含 v161 + express 真实 loopback HTTP，不 mock 存储）。
- `scripts/test-marketing-stories.mjs`：既有 `us-mkt-campaign-review.acc-mkt-rev-1` / `acc-mkt-rev-2` 两条场景判据（内存 SQLite 真跑同一份建表语句 + 存储逻辑）。

但蓝图侧 `us-mkt-campaign-review` 没有挂任何活跃/已归档载体 change，也没有 `acceptance.yaml` 场景声明，实时缺口扫描（`lib/goal-loop-scanner.js`）因此仍把 `story:marketing:us-mkt-campaign-review` 列为 `no-carrier` 故事缺口。本 change 只补故事证据载体、场景声明与蓝图双侧登记，不重复实现业务逻辑、不改故事正文与 `status: draft`（不手改 verified），也不改历史归档。

## What Changes

1. 新增 `openspec/changes/marketing-campaign-review-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-mkt-campaign-review.acc-mkt-rev-1` / `acc-mkt-rev-2` 绑定到既有场景探针 `node scripts/test-marketing-stories.mjs --story us-mkt-campaign-review --scenario acc-mkt-rev-1|2`（期望 `pass`）。
2. 新增 `specs/marketing-campaign-review-evidence/spec.md` 规格增量（并同步 `openspec/specs/marketing-campaign-review-evidence/spec.md`），锁住两条场景判据：打开战役读出线索数与各自状态（新/跟进中/关闭）；线索改归后两个战役归组随之更新、历史归属可查且原始关联记录不丢失；以及声明/蓝图双侧登记口径。
3. 新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
4. `product-blueprints/marketing.yaml`：为 `us-mkt-campaign-review` 登记 `links.changes: [marketing-campaign-review-evidence]`，接续当前 version 9 升到 10、updated 置 2026-12-29、追加 history v10 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `node scripts/test-marketing-stories.mjs --story us-mkt-campaign-review --scenario acc-mkt-rev-1`
  → `pass us-mkt-campaign-review.acc-mkt-rev-1`（exit 0）；
- `node scripts/test-marketing-stories.mjs --story us-mkt-campaign-review --scenario acc-mkt-rev-2`
  → `pass us-mkt-campaign-review.acc-mkt-rev-2`（exit 0）；
- `node --test test/marketing-campaign-review.test.mjs` → 5/5 通过（真实迁移 v161 + loopback HTTP 路由）；
- `node scripts/check-story-acceptance-decl.mjs marketing-campaign-review-evidence`
  → 2 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`
  → OK — 12 story(ies), version 10；
- `openspec validate marketing-campaign-review-evidence --type change --strict` 与 `--type spec --strict` → valid。

## 非目标与证据边界

- 不改 `lib/marketing-campaign-review.js`、`server/routes/marketing-campaign-review.js`、`db.js`、`lib/platform-store.js`、`scripts/platform-pg-migrate.sql`、`server.js`、`test/marketing-campaign-review.test.mjs`、`scripts/test-marketing-stories.mjs` 既有实现与探针（上一批已落地并经本包复跑确认通过）。
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档；验证口径仅覆盖两条场景。
- 诚实边界沿用实现注释：本模块读写本库里的战役/线索归组，不替代 CRM 流水线；「信号→线索」那一段由调用方用 `createLead` 的 `signal_ref` 留痕。