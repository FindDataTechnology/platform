# Delta for gov-politics-alert-routing-evidence

## Purpose

锁定 gov-politics 故事 `us-gov-alert-routing`（来源异常按严重度分路通知）的两条验收场景口径与可复跑证据边界：复用本仓既有 `lib/source-alert-router.js` 实现与 `scripts/test-gov-politics-stories.mjs` 场景探针，不伪造未运行的探针或假归档。

## ADDED Requirements

### Requirement: 持续异常按严重度走对应通道，同一异常同通道不重复轰炸

来源异常（`lib/source-alert-router.js` 的 `detectSourceAnomaly` 判定）SHALL 在持续超过一个轮询窗口（`pollWindowMs`）后才按配置的严重度（`severe` / `minor`）走对应通道：`severe` 走即时通道集合（默认 `inbox` / `email` / `webhook`），`minor` 只进 `digest` 摘要缓冲而不触碰即时通道；窗口内恢复或未满窗口 MUST NOT 发送告警。同一异常在已经告警过的同一通道 MUST 被抑制（`suppressed`），重复健康检查不得重复发送；严重度升级到尚未告警的通道时 MUST 立即通知这些新通道。

#### Scenario: 异常超一个轮询窗口后按严重度分路且同通道不重复（acc-gov-route-1）

- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-alert-routing --scenario acc-gov-route-1`
- **THEN** 退出 0；读取 `web/public/domains.json` 的 fd-info/stream_health 真实样例（govcn 水位缺失 + lag≈3.1e8）判为异常、其余健康源不误报；超一个 5 分钟轮询窗口后 govcn（severe）走 `inbox`/`email`/`webhook` 且即时通道只收到这一次，仅 lag 超限的 news-rss（minor）只进 `digest` 摘要 1 条；再次健康检查两源均 `suppressed`，即时通道与摘要均不重复堆积

### Requirement: 恢复更新后发解除通知并附停更时长，且与初始告警同一通道

异常来源恢复更新后，下一次健康检查 SHALL 发出 `source.anomaly.resolved` 解除通知，载荷 MUST 附带停更时长（`downtime_ms` / `downtime_seconds` / `downtime_human`，摘要含「停更时长」）且解除通知走与初始告警完全相同的通道集合；解除后活跃异常 MUST 清空，后续新的异常可重新告警。

#### Scenario: 恢复检查发出同通道解除通知并附停更时长（acc-gov-route-2）

- **WHEN** 运行 `node scripts/test-gov-politics-stories.mjs --story us-gov-alert-routing --scenario acc-gov-route-2`
- **THEN** 退出 0；govcn 异常持续超窗后初始告警走 `inbox`/`email`/`webhook`；下一次检查恢复更新（新水位 + 新 `last_success_at`）返回 `resolved`，解除通知通道与初始告警一致，`downtime_ms` / `downtime_seconds` 等于恢复时刻减去 `last_success_at` 的停更时长，摘要写明「停更时长」，`router.state()` 清空

### Requirement: 故事场景判据以可复跑探针执行为证据

`us-gov-alert-routing` 的两条场景判据 SHALL 由仓内可复跑命令（`node scripts/test-gov-politics-stories.mjs --story us-gov-alert-routing --scenario acc-gov-route-N`）产出真实读数，并与 `acceptance.yaml` 的 `command-succeeds` 声明对应；不得以静态文案 grep 或假归档替代运行结果。

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs gov-politics-alert-routing-evidence`
- **THEN** 2 条场景声明 valid；`product-blueprints/gov-politics.yaml` 的 `us-gov-alert-routing` 的 `links.changes` 含 `gov-politics-alert-routing-evidence` 且故事状态仍为 `draft`