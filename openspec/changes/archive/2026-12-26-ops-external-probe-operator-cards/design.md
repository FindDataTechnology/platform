# Design — ops-external-probe-operator-cards

## Context

2026-12-19 07:11 起 cheap-6（cheap k3s 唯一控制面 + etcd）整机离线 37.7 小时。所有告警与探针（`node-health-alerts`、`edge-probe`）都是 fd-prod 的 CronJob：控制面停摆 → 调度停 → 37.7 小时零告警；外部 `disk-sentinel` 又因「状态未变不发信」静默 5 天。运维岗（`tide-operator`）派发通道已由 `tide-operator-dispatch-channel` 接线（2026-12-21 归档），但没有「事故→卡」的入口，台账 `operate` 卡 = 0。

## Goals / Non-Goals

**Goals**
- 集群完全不可达时，集群**外**的探针仍能判红并开出一张带证据的 `operate` 卡（≤5 分钟）。
- 一次故障一张卡（去重），恢复留痕不删卡；全绿零噪声（负例）。
- 纯函数可测 + CLI 可 `--dry-run --fixture`，不要求集群在线才能跑测试。

**Non-Goals**
- 不重写 edge-probe（保留它做主机名级内容断言）。
- 不做自动修复/自动重启；operator 仍按 playbook 决策。
- 不替代告警通知通道（Mattermost 已于 2026-12-25 退役，通知走平台交流内核 / 交流中心）。

## Decisions

- **D1 探针在 Mac（用户级 LaunchAgent），不在集群内**：与事故里「CronJob 在 fd-prod 里所以一起死」的故障域切开。代价：Mac 睡眠时失明——用 `StartInterval 120` + 启动时补跑一轮缓解，并将「Mac 不在线」作为已知残余风险记入 Risks。
- **D2 复用 Tide 既有入口，不新造队列**：事故卡就是以 `openspec/changes/ops-incident-<ts>-<slug>/` 形式落盘的 change 骨架（proposal+tasks.yaml+tasks.md+notes），`tide-drive` 的 first-dispatch 自动在 `task_ledger` 登记 `bl-ops-incident-...--1.1`（kind=operate，role=tide-operator）。不新增数据库、不新增派发器。
- **D3 判据简单且可解释**：节点 TCP 不可达连续 2 轮；或 ≥3 个公网端点连续 2 轮 5xx/000。`classifyProbeRound` 是纯函数，reasons 逐条点名（域数、节点名、轮数）。不用「任何单点失败」避免抖动误报；也不做「单轮即报」的秒级敏感。
- **D4 去重键 = 故障签名**（`node:<name>` / `surface:<n>domains` 的稳定摘要）。同一 key 已 open 就不再开卡；恢复后写 `notes/recovered-<ts>.md`，状态 `recovered_at` 落盘。
- **D5 目标清单单一真源** `lib/ops-probe-targets.json`（节点 1 个控制面 + 端点 16 个），与 `edge-probe` 的主机名清单不一致时以「关键入口子集」为准，不追求全量覆盖。

## Benchmark 对照（为何这样能领先）

- frontier：Datadog Synthetics / Pingdom 的外部探测与「告警可派单」能力；Google SRE Workbook 「Monitoring Distributed Systems」的 out-of-band 原则。
- 我们过去的 gap：观测面与被观测面同故障域（全在 fd-prod CronJob）；告警不落岗位。
- 领先判据：控制面全挂的输入（离线 fixture）上，探针 produce 出一张可派发的 operate 卡且不调用 k8s API——这一条一跑就红，见 `scripts/test-tide-ops-probe.mjs`。

## Risks / Trade-offs

- [Mac 睡眠/关机 → 探针失明] → 已知残余风险；LaunchAgent 用 `StartInterval` + 唤醒补跑；后续可加 cheap1 cron 双点（另立 change）。
- [误报开卡] → 连续 2 轮 + 多端点阈值；开卡只进提案池，处置仍由 operator 判断；可在 git 里直接 revert 该 change 目录。
- [change 目录噪声堆积] → 同一故障一张卡 + 恢复留痕；归档由 steward 按既有流程走。
- [依赖 tide-operator-dispatch-channel] → 它未合时卡会停在 queued，不丢卡；本 change 的测试不依赖它。

## Migration Plan

1. 合入 `lib/ops-probe.js` + 目标清单 + 测试（纯函数，零外部依赖）。
2. 合入 CLI 与 LaunchAgent 安装脚本；在 Mac 装上并 `--dry-run --fixture` 验证一次。
3. 回滚：卸 LaunchAgent + 删除生成的 `ops-incident-*` change 目录即可；不动既有台账。

## Anti-goals（做错即失败）

- 探针进程调用 k8s API（等于把探针放回故障域）。
- 每轮开新卡（同故障去重失败）。
- 只在「有节点离线」才判红，忽略「端点成片 5xx」。