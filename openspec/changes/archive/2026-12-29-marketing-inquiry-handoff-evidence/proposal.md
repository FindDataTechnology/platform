---
stories:
  - us-mkt-inquiry-handoff
---

# Change: marketing-inquiry-handoff-evidence

## Stories

- `us-mkt-inquiry-handoff` — 访客咨询从落地页客服台进队列，不落空（r-inquirer / r-marketing-ops）。

## Why

`product-blueprints/marketing.yaml` 的 `us-mkt-inquiry-handoff`（「访客咨询从落地页客服台进队列，不落空」，`status: draft`）在本仓已有可跑实现与测试（上一批 pkt-026 落地，当前基线 `4bd46500a9f0b309579db11801b426c21bcf85ba`）：

- `lib/marketing-inquiry-handoff.js`：`MarketingInquiryStore` 负责「受理编号 + 对接队列 + 状态回写 + 凭编号查状态」；两张表 `marketing_inquiries` / `marketing_inquiry_events`（同文件唯一的 DDL 单一来源 `MARKETING_INQUIRY_STATEMENTS`）；受理编号 `INQ-YYYYMMDD-XXXXXXXX`（8 位随机码、去易混字符、不可枚举）；状态闭集 `new` / `contacted` / `converted_to_lead`（展示文案 待对接 / 已联系 / 已转线索）；`submitInquiry` 同事务写初始状态事件，`updateStatus` 状态变化才追加流转事件，`inquiryStatus` 访客侧视图不回传 `contact`。
- `server/routes/marketing-inquiries.js` + `server.js`：公开面 `POST /api/marketing/public/inquiries`（访客提交）与 `GET /api/marketing/public/inquiries/:receiptNo`（访客查状态），位于 `server/auth.js` 的 `AUTH_EXEMPT_PREFIXES` `/api/marketing/public/` 匿名豁免前缀下，自带 origin allowlist（非白名单跨站 403、缺必填字段 400、库不可用 503）；运营面 `GET /api/marketing/inquiries/queue`（含来源页与状态计数）与 `POST /api/marketing/inquiries/:receiptNo/status`（状态回写，仍走全局会话闸）。
- `db.js` v162 迁移 + `lib/platform-store.js` / `scripts/platform-pg-migrate.sql`：SQLite 与 PG 同形建表；`gateway/index.js` 公开转发 `/api/marketing/public/inquiries*`。
- `test/marketing-inquiry-handoff.test.mjs`：6 条真实路径测试（tmp 目录 SQLite 走完整迁移链 v162 + express 真实 loopback HTTP，不 mock 存储）。
- `scripts/test-marketing-stories.mjs`：既有 `us-mkt-inquiry-handoff.acc-mkt-inq-1` / `acc-mkt-inq-2` 两条场景判据（内存 SQLite 真跑同一份建表语句 + 存储逻辑，覆盖受理编号/队列含来源页/状态回写/访客凭编号查询/闭集外拒绝）。

但蓝图侧 `us-mkt-inquiry-handoff` 没有挂任何活跃/已归档载体 change，也没有 `acceptance.yaml` 场景声明，实时缺口扫描因此持续把该故事列为 story gap（`no_linked_change`、`evidence_missing: acc-mkt-inq-1, acc-mkt-inq-2`、`scenarioCoverage.declared = 0`）。本 change 只补故事证据载体、场景声明与蓝图双侧登记，不重复实现业务逻辑、不改故事正文与 `status: draft`（不手改 verified），也不改历史归档。

## What Changes

1. 新增 `openspec/changes/marketing-inquiry-handoff-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-mkt-inquiry-handoff.acc-mkt-inq-1` / `acc-mkt-inq-2` 绑定到既有场景探针 `node scripts/test-marketing-stories.mjs --story us-mkt-inquiry-handoff --scenario acc-mkt-inq-1|2`（期望 `pass`）。
2. 新增 `specs/marketing-inquiry-handoff-evidence/spec.md` 规格增量（并同步 `openspec/specs/marketing-inquiry-handoff-evidence/spec.md`），锁住两条场景判据：提交返回可核受理编号且营销侧队列出现该条（含来源页）；运营回写状态（已联系/已转线索）后访客凭编号可查状态，闭集外状态被拒绝；以及声明/蓝图双侧登记口径。
3. 新增 `proposal.md` / `tasks.md` / `tasks.yaml`（本 change 载体）。
4. `product-blueprints/marketing.yaml`：为 `us-mkt-inquiry-handoff` 登记 `links.changes: [marketing-inquiry-handoff-evidence]`，接续当前 version 6 升到 7、updated 置 2026-12-29、追加 history v7 说明；故事正文、acceptance 与 `status: draft` 保持不变。

## 判据口径

- `node scripts/test-marketing-stories.mjs --story us-mkt-inquiry-handoff --scenario acc-mkt-inq-1`
  → `pass us-mkt-inquiry-handoff.acc-mkt-inq-1`（exit 0）；
- `node scripts/test-marketing-stories.mjs --story us-mkt-inquiry-handoff --scenario acc-mkt-inq-2`
  → `pass us-mkt-inquiry-handoff.acc-mkt-inq-2`（exit 0）；
- `node --test test/marketing-inquiry-handoff.test.mjs` → 6/6 通过（真实迁移 v162 + loopback HTTP 路由）；
- `node scripts/check-story-acceptance-decl.mjs marketing-inquiry-handoff-evidence`
  → 2 scenario declaration(s) valid；
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml`
  → OK — 12 story(ies), version 7；
- `openspec validate marketing-inquiry-handoff-evidence --type change --strict` 与 `--type spec --strict` → valid。

## 非目标与证据边界

- 不改 `lib/marketing-inquiry-handoff.js`、`server/routes/marketing-inquiries.js`、`db.js`、`server/auth.js`、`gateway/index.js`、`test/marketing-inquiry-handoff.test.mjs`、`scripts/test-marketing-stories.mjs` 既有实现与探针（上一批已落地并经本包复跑确认通过）。
- 不手改 blueprint 故事 `status` 为 verified；不改历史归档；验证口径仅覆盖两条场景。
- 诚实边界沿用实现注释：本模块只负责「受理编号 + 队列 + 状态回写 + 凭编号查状态」，不发送通知、不自动建线索（「已转线索」是运营回写的状态，不假装已入 CRM）。