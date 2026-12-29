# Design: ability-v4-runtime-health

- **只读聚合**：`getAbilityHealth` 只执行 SELECT，不写通道、挂载或事件；`now` 可注入用于确定性窗口测试，`windowDays` 不是 1..365 整数时 400。
- **版本归属**：挂载按 snapshot 中该 ability 的锁定版本计数；spawn 执行按 `abilities` JSON 中的 `{id, version}` 计数；契约事件表只存 ability id，因此契约统计保持在 ability 维度并在响应中明确字段归属。
- **stale 口径**：与 `listMounts` 一致，挂载版本 ≠ 当前 `stableVersion` 即计入 `mounts.stale`。
- **错误码**：窗口非法 `ability_health_window_invalid`（400）；未知 ability `ability_not_found`（404）。
- **UI**：展开详情异步加载健康面板，与详情/版本差异/影响预览并列；通道切换、生命周期应用、非 dry-run 挂载刷新后自动重取，避免展示过期数字。
