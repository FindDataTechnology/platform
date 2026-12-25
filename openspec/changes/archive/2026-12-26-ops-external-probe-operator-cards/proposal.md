---
lane: deep
stories: [us-external-probe-operator-card]
---

## Stories

- us-external-probe-operator-card — 外部探针把集群故障直接变成运维岗的卡

# Proposal: ops-external-probe-operator-cards — 集群外探针把故障直接开成运维岗的卡

## Why

- **2026-12-19 07:11 → 12-20 20:52（≈37.7h）cheap-6 整机离线**：它是 cheap 集群唯一控制面 + etcd，还压着 MCP registry 与约 20 个业务 Pod。14 个公网域名 502/503、`mcp.finddatatech.cloud` 502，**没有任何告警到达任何人**——node-health-alerts / edge-probe 全是 fd-prod 的 CronJob，控制面一倒调度器也停：火警装在火场里。事故记录：`docs/incident-2026-12-20-cheap6-control-plane-outage.md`。
- **目标契约**：`product-blueprints/ops.yaml` v12 的 `us-external-probe-operator-card`（A1/A2/A3）。
- **benchmark**：frontier = 一线 SRE 的外部合成监控（Datadog Synthetics / Pingdom / Google SRE Workbook 的 out-of-band monitoring 原则：观测系统不得与被观测系统共享故障域；告警要能落成可执行工单）。gap = 我们现在 100% 的节点/入口探针都跑在 k3s 里，控制面一倒全瞎 37.7h；即使探针在跑也只会发邮件，不会变成岗位的卡。lead_criterion = 控制面完全不可达的输入下，外部探针 ≤5 分钟产出一张带证据的 `kind=operate` 运维卡进 `task_ledger`，探针进程零集群内依赖。
- **为什么现在**：运维岗派发通道（`tide-operator-dispatch-channel`）已于 2026-12-21 归档；缺「外部探针 → 卡」这一跳，运维岗永远等人派卡——这次事故里它一张卡都没收到（台账 `operate` = 0）。
- **非目标**：不重写 edge-probe；不做自动修复；不替代告警通知通道（Mattermost 已于 2026-12-25 退役，通知走平台交流内核 / 交流中心）。

## What Changes

1. **纯判据 / 状态机** `lib/ops-probe.js`
   - `classifyProbeRound({ nodes, endpoints, prev })` → `{ incident, key, reasons[], severity }`：节点 `host:port` 连续 2 轮不可达，或 ≥3 个公网端点连续 2 轮 5xx/000 → incident=true；reasons 可读点名（如 `cheap-6:6443 不可达 ×2 轮`、`5xx 域数=14`）。
   - `nextProbeState(prev, round)`：`open` / 持续 / `recovered` 状态机 + 去重键（同一故障只开一张卡）+ `opened_at` / `last_notified_at` / `consecutive_rounds`。
2. **探针入口（IO 壳）** `scripts/tide-ops-probe.mjs`
   - 每轮：TCP 连 critical nodes（2s 超时）；HTTPS GET 公网端点（不跟重定向；4xx 不算故障；5xx / 超时 / 连接错算）。
   - incident → 在 `openspec/changes/ops-incident-<YYYYMMDD-HHMM>-<slug>/` 落骨架：`proposal.md`（`story: none` + `story_exempt_reason`：自动事故卡）、`tasks.yaml`（1 张 `kind: operate`、`role: tide-operator` 的卡）、`tasks.md`、`notes/probe-<ts>.md`（判据命令 + 真实输出 + 判定）。
   - 同一 key 不重复开卡；恢复写 `notes/recovered-<ts>.md`（不删卡）；状态落 `~/.facet/ops-probe-state.json`；`--dry-run --fixture <json>` / `--state <path>` / `--changes-dir <dir>` 可测。
   - `lib/ops-probe-targets.json`：默认目标——`cheap-6:6443` 等控制面关键点 + 16 个关键公网域名（取自 12-20 实测清单）。
3. **调度（集群外）** `scripts/install-tide-ops-probe-launchd.sh`：用户级 LaunchAgent，每 120s 一轮，日志 `~/.finddata/logs/tide-ops-probe.log`；与 2h 的 disk-sentinel 互补。
4. **测试** `scripts/test-tide-ops-probe.mjs`：故事 A1/A2/A3 三场景 + 状态机去重 + 骨架落盘正负例。

## Capabilities

### New Capabilities
- `ops-external-probe`: 集群外探针的判据、状态机与「事故 change / operate 卡」生成契约。

### Modified Capabilities
- 无

## Impact

- 新增：`lib/ops-probe.js`、`lib/ops-probe-targets.json`、`scripts/tide-ops-probe.mjs`、`scripts/test-tide-ops-probe.mjs`、`scripts/install-tide-ops-probe-launchd.sh`。
- 依赖：`tide-operator-dispatch-channel`（`kind: operate` 进 plan 白名单、`--role operator` 可派）。它未合时，本 change 落的卡仍会进台账，只是 operator 领取前停在 queued。