# marketing-inquiry-handoff-evidence Specification

## Purpose

锁定 marketing 蓝图 `us-mkt-inquiry-handoff`（「访客咨询从落地页客服台进队列，不落空」）两条验收场景的证据口径：访客从公开落地页客服台提交咨询后拿到可核的受理编号且营销侧队列出现该条（含来源页）；运营回写状态（已联系 / 已转线索）后访客凭受理编号可查状态。证据以本仓 `lib/marketing-inquiry-handoff.js` 的真实存储逻辑与 `scripts/test-marketing-stories.mjs` 的 `acc-mkt-inq-1` / `acc-mkt-inq-2` 场景探针（内存 SQLite 真跑同一份建表语句）、以及 `test/marketing-inquiry-handoff.test.mjs` 的真实迁移 v162 + express loopback HTTP 路由测试为准，并完成 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧登记。

## ADDED Requirements

### Requirement: 访客提交咨询返回可核受理编号，营销侧队列可见（含来源页）

公开面 `POST /api/marketing/public/inquiries`（位于匿名豁免前缀 `/api/marketing/public/` 下，origin allowlist 仅放行公开落地页 `https://marketing.finddatatech.cloud`，跨站 403、缺 `message` / `source_page` 400）SHALL 为每条合法咨询返回可核的受理编号 `receipt_no`（格式 `INQ-YYYYMMDD-XXXXXXXX`，8 位随机码不可枚举）与初始状态 `new` / `待对接`；营销运营侧队列 `GET /api/marketing/inquiries/queue` MUST 出现该条咨询且带 `source_page`（来源页）与状态计数；访客凭受理编号 `GET /api/marketing/public/inquiries/:receiptNo` SHALL 查到同一条，且访客侧视图不回传联系方式 `contact`。

#### Scenario: acc-mkt-inq-1

- **GIVEN** 公开落地页与其客服台入口（`us-mkt-landing-page` 的上游，来源页为 `https://marketing.finddatatech.cloud/`）
- **WHEN** 运行 `node scripts/test-marketing-stories.mjs --story us-mkt-inquiry-handoff --scenario acc-mkt-inq-1`（或被 `test/marketing-inquiry-handoff.test.mjs` 经真实 loopback HTTP 调 `POST /api/marketing/public/inquiries` 提交一条咨询）
- **THEN** 退出 0 并输出 `pass us-mkt-inquiry-handoff.acc-mkt-inq-1`：提交返回符合 `^INQ-\d{8}-[2-9A-HJ-NP-Z]{8}$` 的受理编号；营销侧队列 `queue()` 出现该条且 `source_page` 等于提交的来源页、`status=new` / `status_label=待对接`；访客凭受理编号查回同一条；路由测试同时断言 origin 白名单、跨站 403 与非白名单提交不进队列

### Requirement: 运营回写状态（已联系/已转线索），访客凭编号可查状态

运营面 `POST /api/marketing/inquiries/:receiptNo/status`（仍走全局会话闸，不匿名豁免）SHALL 仅接受状态闭集 `new` / `contacted` / `converted_to_lead`（及中文标签 待对接 / 已联系 / 已转线索）；闭集外状态 MUST 被拒绝（`INVALID_INQUIRY_STATUS` 400），未知受理编号 404（`INQUIRY_NOT_FOUND`），同状态重复回写返回 `changed:false` 不写空事件；状态变化 MUST 追加只增不删的流转事件台账（提交 + 两次变更 = 3 条）；访客侧 `GET /api/marketing/public/inquiries/:receiptNo` SHALL 读到回写后的最新状态与展示文案。

#### Scenario: acc-mkt-inq-2

- **GIVEN** 咨询提交后的对接队列（一条状态为 `new` / `待对接` 的咨询，带受理编号）
- **WHEN** 运行 `node scripts/test-marketing-stories.mjs --story us-mkt-inquiry-handoff --scenario acc-mkt-inq-2`（或运营在 `POST /api/marketing/inquiries/:receiptNo/status` 依次回写 已联系 → 已转线索）
- **THEN** 退出 0 并输出 `pass us-mkt-inquiry-handoff.acc-mkt-inq-2`：回写「已联系」后访客凭编号查到 `status=contacted` / `status_label=已联系`；回写 `converted_to_lead` 后访客查到 `status=converted_to_lead` / `status_label=已转线索`；闭集外状态被拒绝且错误码 `INVALID_INQUIRY_STATUS`；流转台账 3 条（`[1,null,new]`、`[2,new,contacted]`、`[3,contacted,converted_to_lead]`）；访客侧不回传 `contact`

### Requirement: 场景声明与蓝图双侧登记

`openspec/changes/marketing-inquiry-handoff-evidence/acceptance.yaml` SHALL 以 `command-succeeds` 声明上述两条场景并指向可复跑探针；`product-blueprints/marketing.yaml` 的 `us-mkt-inquiry-handoff` MUST 在 `links.changes` 登记 `marketing-inquiry-handoff-evidence`，且故事 `status` 保持 `draft`（verified 由 Tide gate/verdict 按场景证据判定，不手改）。

#### Scenario: 声明与蓝图双侧登记可校验

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs marketing-inquiry-handoff-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/marketing.yaml` 与 `openspec validate marketing-inquiry-handoff-evidence --type change --strict`
- **THEN** 第一条输出 `marketing-inquiry-handoff-evidence: 2 scenario declaration(s) valid`（exit 0），第二条输出 `product-blueprints/marketing.yaml: OK — 12 story(ies), version 7`（exit 0），第三条输出 `Change 'marketing-inquiry-handoff-evidence' is valid`（exit 0）