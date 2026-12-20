---
lane: deep
stories: [us-sentinel-sustained-red]
---

## Stories

- us-sentinel-sustained-red — 外部哨兵持续红不会静默

# Proposal: ops-sentinel-sustained-red — 外部哨兵持续红按周期重发，不再一次翻转后永久静默

## Why

- **实测（12-20 事故复盘）**：Mac 上的 `disk-sentinel`（LaunchAgent，每 2h 跑 `check_node_disk_headroom.py`）从 **2026-12-15T00:37Z** 起状态就是 `ok=false`（"整个集群 Ready 但读不到 stats/configz——不算通过"），但去重规则「只在 ok 翻转时发信」让它之后 **5 天一封都没发**：日志里每 2 小时一行 `[2026-12-20T10:19Z] 状态未变（ok=False），不发信`；`state.json` 停在 `{"ok": false, "at": "2026-12-15T00:37Z"}`。
- **目标契约**：`product-blueprints/ops.yaml` v12 的 `us-sentinel-sustained-red`（A1/A2/A3）。
- **benchmark**：frontier = Prometheus Alertmanager `repeat_interval` / PagerDuty re-notify（告警未恢复时按周期重复通知并带持续时长；恢复必达）。gap = 我们拿「只有状态翻转才发」当去重，把「持续故障」与「持续健康」一样静默了。lead_criterion = 同一红状态 12h 内必再达一次（带已持续时长），恢复必达；回放 12-15→12-20 五天窗口 ≥10 封，旧实现同窗口 0 封。
- **为什么现在**：它是「37.7 小时没人知道」的双保险之一（另一条是集群内告警随控制面停摆，见 `ops-external-probe-operator-cards`）。两条都要修，否则外部哨兵永远只报第一声。事故记录：`docs/incident-2026-12-20-cheap6-control-plane-outage.md`。
- **非目标**：不改 `check_node_disk_headroom.py` 判据本身；不换投递通道（继续 `hygiene-reds-notify` / Mattermost）；不做 ACK 状态机（首版只做重复间隔 + 恢复必达）。

## What Changes

1. **canonical** `fd-infra-deploy/tools/disk_headroom_sentinel.py`
   - state 增字段（向后兼容旧 `{ok, at}`）：`since` / `last_notified_at` / `consecutive_rounds` / `last_rc`。
   - **重复间隔**：`REPEAT_INTERVAL_HOURS = 12`（env `DISK_SENTINEL_REPEAT_HOURS` 可覆盖）。状态仍红且 `now - last_notified_at >= interval` → 再发一封；subject 带「持续 N 小时」，正文头写「已持续 X 小时 / 连续 N 轮」。
   - **恢复**：false→true 必发「已恢复」（保留）；首轮全绿不发（保留）。
   - **发送失败**：不推进 `last_notified_at` / `at`（保留），退出码 2。
   - `--print` / `--force` 语义不变。
2. **同步镜像**：跑 `scripts/sync_root_copies.py --from-canonical disk_headroom_sentinel.py` 把 `~/finddata/scripts/disk_headroom_sentinel.py` 同步为同一份。
3. **测试** `fd-infra-deploy/tools/test_disk_headroom_sentinel.py`（unittest，注入假 `run_gate` / `send` / 时钟）：
   - A1：ok=false 且 `last_notified_at` 超 12h → 再发且 subject 带「持续」+ 时长；未超间隔不发（负例）。
   - A2：用 12-15T00:37Z 真实 state 回放 12-15→12-20 每 2h 共 60 轮 → 重发 ≥10 封（旧实现 0 封）。
   - A3：红→绿翻转必发恢复；`send` 失败不推进状态。

## Capabilities

### New Capabilities
- `ops-sentinel-sustained-red`: 外部哨兵持续红的重发节奏、状态字段与恢复契约。

### Modified Capabilities
- 无

## Impact

- `fd-infra-deploy/tools/disk_headroom_sentinel.py`（canonical）、`fd-infra-deploy/tools/test_disk_headroom_sentinel.py`（新）、`finddata/scripts/disk_headroom_sentinel.py`（镜像，经 `sync_root_copies.py`）。
- 运行面：Mac LaunchAgent `cloud.finddata.disk-sentinel`（每 2h）无需改配置。