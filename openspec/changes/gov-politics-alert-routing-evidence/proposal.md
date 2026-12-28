---
lane: fix
stories:
  - us-gov-alert-routing
---

# Change: gov-politics-alert-routing-evidence

## Why

`us-gov-alert-routing`（来源异常按严重度分路通知）的已落地实现位于本仓 `lib/source-alert-router.js`（`detectSourceAnomaly` / `resolveSourceAlertSeverity` / `createSourceAlertRouter`：异常持续超过一个轮询窗口才发告警、按配置严重度分路到摘要或即时通道、同通道不重复轰炸、恢复后下一健康检查发带停更时长的解除通知），单测在 `lib/source-alert-router.test.mjs`，两条验收场景判据已在 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-alert-routing.acc-gov-route-1` / `us-gov-alert-routing.acc-gov-route-2` 中实现并可复跑。但蓝图故事 `product-blueprints/gov-politics.yaml` 的 `us-gov-alert-routing` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描仍把它判成 gap，场景证据链无法闭合。

本 change 只补故事证据载体与场景声明（复用既有探针命令），不改已经生效的路由实现与探针判据，不改既有故事正文与 `draft` 状态（不把故事标成 verified）。

## Stories

- `us-gov-alert-routing` — 来源异常按严重度分路通知：轻微进摘要、严重走即时通道，同一异常同通道不重复轰炸，恢复后下一检查发附停更时长的解除通知且与初始告警同通道。

## What Changes

- 在 `product-blueprints/gov-politics.yaml` 的 `us-gov-alert-routing` 故事上登记 `links.changes: [gov-politics-alert-routing-evidence]`（附实现指针注释），蓝图 version 5→6、updated 置 2026-12-29 并追加 history v6；故事正文、acceptance 文本与 `status: draft` 均不改。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 将两条验收场景 `acc-gov-route-1` / `acc-gov-route-2` 绑定到 `scripts/test-gov-politics-stories.mjs` 的可复跑命令。
- 新增 `specs/gov-politics-alert-routing-evidence/spec.md` 规格增量，锁住持续异常按严重度分路与同通道去重、恢复解除通知携带停更时长且同通道、以及场景判据必须由可复跑探针给出真实读数的口径。
- 复跑 `node --test lib/source-alert-router.test.mjs`（8/8 pass）与两条场景判据（均 pass），把真实验证输出写入 sprint 变更摘要对象。

## Non-goals

- 不改 `lib/source-alert-router.js` 与 `lib/source-alert-router.test.mjs` 的既有实现/用例；
- 不改 `scripts/test-gov-politics-stories.mjs` 的既有场景判据；
- 不改 `product-blueprints/gov-politics.yaml` 的故事正文、acceptance 文本与 `draft` 状态，不把故事手改成 `verified`。

## Impact

- 文档：`product-blueprints/gov-politics.yaml`、`openspec/changes/gov-politics-alert-routing-evidence/*`、`docs/tide/sprints/sprint-20261229-000715/pkt-020-change-summary/instance.json`。
- 测试：复用既有 `scripts/test-gov-politics-stories.mjs`（两条场景判据）与 `lib/source-alert-router.test.mjs`（8 条单测），无新增运行时依赖。