---
lane: fix
stories:
  - us-yz-usage-settleable
---

# yizuo 用量按角色与周期结算证据：us-yz-usage-settleable

## Stories

- `us-yz-usage-settleable` — 用量按角色与周期可结算出账单读数：作为智能体团队负责人，希望按角色与时间周期汇总 usage，得到可直接对账的结算读数，以便内部结算不靠手工翻日志加总。

## Why

`product-blueprints/yizuo.yaml` 的 `us-yz-usage-settleable`（A1/A2）实现已在基线
（`6c0563c15b`，`sprint-20261228-050725` pkt-075）落地：

- `server/fleet-usage-settlement.js`：结算读模型——`resolveUsagePeriod` 把命名周期
  （`day`/`today`/`yesterday`/`week`/`last-week`/`month`/`last-month`/`7d`/`30d`/`all`）、
  日历键（`YYYY-MM-DD`、`YYYY-MM`、`YYYY-Www`、`YYYY-MM-DD..YYYY-MM-DD`）与显式
  `from`/`to`（epoch ms 或 ISO 日期）解析成闭区间 UTC 日范围（非法入参 `{ ok:false, error }`）；
  `usageDetailRows` 把 `member_turn_daily` 日汇总行折成按日/岗位/载体/供应商/模型排序的账单明细行；
  `sumUsageDetails` 对同一份 `details` 数组逐字段求和得到 `total`（`total === Σ details` 由构造保证）；
  `buildUsageSummary` 在空周期返回 `empty:true`、`status:"no_records"`、`note:"无记录"` 与全零
  `total`（仍带 `detailUrl`/`detailEntry`），不报错也不给非零数。
- `server/routes/fleets.js`：`GET /api/fleets/:id/usage`（别名 `/usage/summary`、`/usage/settlement`；
  `/usage/details` 以 `detailView:true` 复用同一处理器）走 `requireWorkspaceOperator`；`role` 可按
  岗位 id、ref 或 title 解析（歧义 400 `ambiguous_role`）；响应带 `period`（UTC、日粒度）、
  `role`、`total`、`details`、`detailUrl` 与 `detailEntry`（`GET` 明细入口）；非法周期 400
  `invalid_period`，他人 workspace 403，不存在 404。
- `server/routes/fleets-db.js`：`appendTurnEvent` 写 `member_turn_events` 并同步累加永久日汇总
  `member_turn_daily`；`listUsageDaily` 按闭区间 UTC 日与可选 `memberId` 读回日汇总行。
- `scripts/test-fleet-usage-settlement.mjs`：已用真实 `appendTurnEvent` 落库产出的日汇总 + 真实
  express loopback 路由覆盖 A1（角色+周期汇总、明细入口可解析且与汇总同数、合计等于明细之和、
  按 ref/title 解析、月/区间/团队聚合、别名路由与权限/入参护栏）与 A2（周期内无回合返回零值 +
  「无记录」，HTTP 200）。

但蓝图故事 `us-yz-usage-settleable` 没有 `links.changes`，也没有承载它的 change 与
`acceptance.yaml` 场景声明，`scripts/test-yizuo-stories.mjs` 里也没有该故事的 A1/A2 场景探针，
Tide 的实时缺口扫描因此持续把该故事判成 story gap，场景证据链无法闭合。本 change 只做验收收口：
补齐可复跑的 story 场景探针、建立 story-evidence change 并登记 `links.changes`，不重复实现业务
逻辑、不改故事正文与 `status: draft`（不手改 verified），也不改历史归档。

## What Changes

1. `scripts/test-fleet-usage-settlement.mjs`：把两条既有场景用例的 `test(...)` 名称改为
   `A1:` / `A2:` 前缀（断言与语义不变；周期解析纯函数用例保留原名），让 story 探针能用
   `--test-name-pattern=^A1:` / `^A2:` 逐场景选择真跑。
2. `scripts/test-yizuo-stories.mjs`：新增 `runUsageSettlementScenario` 与
   `us-yz-usage-settleable.A1` / `.A2` 两条 CHECKS 判据，以 `node --test --test-name-pattern=^A1:` /
   `^A2:` 真跑 `scripts/test-fleet-usage-settlement.mjs`（每条场景要求至少 1 条用例通过且无失败）。
3. 新增 `openspec/changes/yizuo-usage-settleable-evidence/acceptance.yaml`：以 `command-succeeds`
   把 `us-yz-usage-settleable.A1` / `.A2` 两条场景绑定到上面的场景探针（期望 `pass`）。
4. 新增 `specs/yizuo-usage-settleable-evidence/spec.md` 规格增量，锁住 A1/A2 判据与声明/蓝图
   双侧登记；新增 `proposal.md` / `tasks.md` / `tasks.yaml` / `.openspec.yaml`（本 change 载体）。
5. `product-blueprints/yizuo.yaml`：为 `us-yz-usage-settleable` 登记
   `links.changes: [yizuo-usage-settleable-evidence]`，蓝图 `version: 14 → 15`、`updated: 2026-12-29`
   并追加 history v15；故事正文、acceptance 文本与 `status: draft` 保持不变。

## 判据口径

- `A1`：`node scripts/test-yizuo-stories.mjs --story us-yz-usage-settleable --scenario A1` →
  `pass us-yz-usage-settleable.A1`（exit 0）：经真实 `appendTurnEvent` 写入若干回合（`member_turn_events`
  经生产代码累加到 `member_turn_daily`），`GET /api/fleets/f_usage/usage?role=m_analyst&period=2026-12-20`
  返回 200、`schema: "fleet-usage-settlement/v1"`、`role.id === "m_analyst"` / `role.ref === "analyst"` /
  `role.known === true`、周期 `2026-12-20..2026-12-20`（UTC 日粒度）、`empty: false`、`note: null`、
  `recordCount: 2`、`details.length === 2`；`total.turns=2`、`okTurns=1`、`failedTurns=1`、
  `inputTokens=150`、`outputTokens=60`、`cachedInputTokens=30`、`cacheWriteTokens=5`、`reasoningTokens=2`、
  `billedInputTokens=185`、`totalTokens=245`、`pricedTurns=2`、`costUsd≈0.048`，且 13 个合计字段逐项
  `total[f] === Σ details[f]`；明细入口 `detailEntry.url === detailUrl` 可解析（200、`detailView: true`、
  `details`/`total` 与汇总逐项相等）；按 ref/title 解析落到同一岗位；整月/显式区间/团队聚合与别名路由
  给出同一口径；他人 workspace 403、不存在 404、非法周期 400 `invalid_period`。
- `A2`：`node scripts/test-yizuo-stories.mjs --story us-yz-usage-settleable --scenario A2` →
  `pass us-yz-usage-settleable.A2`（exit 0）：周期内无回合的场景（有回合的写手在无回合日
  `2026-12-21`、分析师在 `2025-01-01`、不存在的岗位 `ghost`）`GET /api/fleets/f_usage/usage?...`
  均返回 200、`ok: true`、`empty: true`、`status: "no_records"`、`note: "无记录"`、`recordCount: 0`、
  `details: []`，13 个合计字段全部为 0，`detailUrl` / `detailEntry` 仍可导航；`/usage/details` 同口径
  返回 `empty: true` 与 `note: "无记录"`。
- 声明与双侧登记：`node scripts/check-story-acceptance-decl.mjs yizuo-usage-settleable-evidence` →
  2 条场景声明 valid；`node scripts/check-product-blueprint.mjs --strict product-blueprints/yizuo.yaml`
  → strict 通过（version 15）；`openspec validate yizuo-usage-settleable-evidence --strict` → valid。

## Non-goals

- 不改 `server/fleet-usage-settlement.js`、`server/routes/fleets.js`、`server/routes/fleets-db.js`
  的既有结算行为与 schema；
- 不改 `product-blueprints/yizuo.yaml` 的故事正文 / acceptance 文本 / `status: draft`，不手改 verified；
- 不改历史归档 change，不重写历史台账；
- 不覆盖线上生产账单数据或真实支付/发票对账（探针以真实本地 express + SQLite + turn-event 落库验证
  结算读面本身）。

## Impact

- 蓝图：`product-blueprints/yizuo.yaml`（`us-yz-usage-settleable` 的 links.changes + version 15 +
  history v15）。
- 测试探针：`scripts/test-fleet-usage-settlement.mjs`（A1/A2 用例命名前缀）、
  `scripts/test-yizuo-stories.mjs`（`us-yz-usage-settleable.A1`/`.A2` 探针与 CHECKS 登记）。
- 文档：`openspec/changes/yizuo-usage-settleable-evidence/*`、`docs/tide/sprints/sprint-20261229-061321/pkt-055-change-summary/instance.json`。