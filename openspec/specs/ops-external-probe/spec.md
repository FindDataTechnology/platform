# ops-external-probe Specification

## Purpose
把「控制面 / 公网入口故障」的探测与派单搬到集群之外：不依赖 k8s 控制面，也不等人派单，故障直接落成运维岗可领的 `operate` 卡。

## Requirements

### Requirement: 外部探针判据不依赖集群内组件

探针 SHALL 运行在集群之外（Mac 用户级 LaunchAgent，或 cheap1 宿主机），以 TCP / HTTPS 直探目标；MUST NOT 调用 k8s API，也 MUST NOT 依赖 fd-prod 内的 CronJob。

#### Scenario: 控制面不可达仍判红
- **WHEN** `cheap-6:6443` 连续 2 轮 TCP 超时（或 tailscale 报其离线）
- **THEN** `classifyProbeRound` 返回 `incident: true`，且 `reasons` 含「cheap-6:6443 不可达 ×2 轮」

#### Scenario: 全绿不产卡
- **WHEN** 所有节点与端点连续 2 轮通过
- **THEN** `incident: false`，且 `scripts/tide-ops-probe.mjs` 不创建任何 change 目录（负例）

### Requirement: 故障落成带证据的 operate 卡

incident 成立时，探针 SHALL 在 `openspec/changes/ops-incident-<YYYYMMDD-HHMM>-<slug>/` 生成提案骨架（`proposal.md` + `tasks.yaml` + `tasks.md`），并在 `notes/probe-<ts>.md` 写入判据命令与真实输出；`tasks.yaml` 的卡 SHALL 为 `kind: operate`、`role: tide-operator`，其 acceptance 要求 `notes/op-*.md` 证据。

#### Scenario: 一次故障一张卡
- **GIVEN** 已为故障 key K 开过一张卡且故障仍在持续
- **WHEN** 再跑 3 轮
- **THEN** 不产生第二张卡，只更新状态文件

#### Scenario: 恢复留痕不删卡
- **GIVEN** 故障恢复（连续 2 轮通过）
- **WHEN** 下一轮探针运行
- **THEN** 在 `notes/` 追加 `recovered-<ts>.md`；既有 change 目录不删

#### Scenario: 事故回放
- **WHEN** 用 2026-12-19 事故 fixture（6443 超时 + 9 域 502 + 5 域 503）跑 `classifyProbeRound`
- **THEN** `incident: true` 且 `reasons` 点名「cheap-6:6443 不可达」与「5xx 域数=14」
