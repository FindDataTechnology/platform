# Design — ops-sentinel-sustained-red

## Context

`disk-sentinel` 是 Mac 上的外部哨兵（LaunchAgent，每 2h）：跑 `check_node_disk_headroom.py`，退出码 0 绿 / 1 越线 / 2 判不出，`ok = (rc == 0)`。去重规则写死为「只在 ok 翻转时发信」。2026-12-15T00:37Z 起 `ok=false`（判不出），此后 5 天 0 封通知；12-19 cheap-6 离线 37.7h 期间也没人收到任何告警。

## Goals / Non-Goals

**Goals**
- 持续红时按 12h 节奏重发（带已持续时长 / 连续轮数），恢复必达；发送失败不推进状态。
- 旧 state（`{ok, at}`）平滑迁移，不要求手工改文件。
- 纯逻辑可注入（假 gate / 假 send / 假时钟），可回放 5 天窗口。

**Non-Goals**
- 不改 `check_node_disk_headroom.py` 判据本身。
- 不换投递通道（继续 `hygiene-reds-notify` / Mattermost）。
- 不做 ACK / 静默 / 升级链（首版只做重复间隔 + 恢复必达）。

## Decisions

- **D1 `repeat_interval` 语义对齐 Alertmanager**：状态仍红且距 `last_notified_at` ≥ 12h 就重发；不因「上次没送达」跳过（失败时不推进，下轮自然重试）。
- **D2 state v2 向后兼容**：读旧 `{ok, at}` 时 `last_notified_at := at`、`since := at`、`consecutive_rounds := 1`——首轮就能算出已持续时长。
- **D3 重发信 subject 带「持续」字样**（例如 `[节点水位] 判不出（持续 13h）`），正文头带「已持续 X 小时 / 连续 N 轮」；方便用 subject 关键字做过滤/统计，也让读信人一眼知道这不是新事故。
- **D4 实现位置**：canonical 在 `fd-infra-deploy/tools/`（该脚本头两行已声明正本在那里），`~/finddata/scripts/` 是镜像，改完跑 `sync_root_copies.py`。测试也放 canonical 旁（`test_disk_headroom_sentinel.py`）。

## Benchmark 对照

- frontier：Alertmanager `repeat_interval` + 恢复通知；PagerDuty re-notify。
- gap：我们「只翻转发一次」= 把持续故障静默成健康。
- lead_criterion：回放 12-15→12-20 60 轮 ≥10 封（旧 0 封）；subject 带持续时长；恢复必发。

## Risks / Trade-offs

- [12h 一次会不会吵？] → 一天 2 封，且带「持续」字样；比 5 天 0 封可接受。间隔可用 env 调。
- [state 字段升级读旧文件] → 兼容读 + 首次写回 v2；若 state 坏掉当无历史处理（保留既有行为：宁可多发一次）。
- [跨仓改动（fd-infra-deploy）不在 paas worktree] → 按 `add-tide-norm-injection` 先例：paas 侧只留 `notes/` 交付记录（含 fd-infra-deploy 提交 sha），命令判据用 `../fd-infra-deploy/...`。

## Migration Plan

1. 改 canonical + 加测试 → 在 fd-infra-deploy 仓提交。
2. `python3 scripts/sync_root_copies.py --from-canonical disk_headroom_sentinel.py`（在 `~/finddata` 下跑；脚本在 `~/finddata/scripts/`）→ 镜像同步。
3. 下一轮 LaunchAgent（≤2h）自然生效；`--print` 可先验判据输出。
4. 回滚：`git revert` fd-infra-deploy 提交 + 重跑 sync。

## Anti-goals（做错即失败）

- 持续红且超过 12h 却仍不发信（旧 bug 复发）。
- 未到间隔就多发（把 12h 变成每 2h 刷屏）。
- 发送失败还推进 `last_notified_at`（把告警永久吞掉）。