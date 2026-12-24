---
stories: [us-cluster-object-hygiene]
lane: fix
---

# Proposal: ops-cronjob-history-limit-20261224 — 157 个 CronJob 的 historyLimit 显式收紧到 ≤3

## Stories

- us-cluster-object-hygiene

## Why

`us-cluster-object-hygiene` A2 要求每个 CronJob 显式设 historyLimit ≤ 3。2026-12-24 实测：

- 线上 157 个 CronJob 都有 `successfulJobsHistoryLimit`，但 `failedJobsHistoryLimit` 有 85 个 >3
  （24/14/12/10/48/6/5 等），2 个清单文件两个字段都缺（`erp-event-archive-backup`、
  `registry-credential-renewal`）。
- **Kubernetes `batch/v1` CronJob 没有名为 `historyLimit` 的字段**（只有
  `successfulJobsHistoryLimit` / `failedJobsHistoryLimit`）——A2 原文判据不可实现，本次一并修正措辞。
- 结果是终态 Job/pod 反复堆积：当日晚清理后数小时 pod 又涨回 299（106 Error + 48 Completed）。

## What Changes

- `fd-infra-deploy`（写入口 GitHub main，镜像到 Gitee，Argo 同步）：
  - 82 处 >3 的 `successfulJobsHistoryLimit` / `failedJobsHistoryLimit` 文本行收紧到 3
    （73 个 yaml，主要在 `all-services/prod`；`law-bench` 2 个）；
  - 给 `all-services/prod/erp-event-archive-backup.yaml`、`registry-credential-renewal.yaml`
    补两个字段 = 3；
  - `tools/gen_wave_extract_configmap.py` 同步 12→3（防重新生成回退）；
  - 恢复 `all-services/prod/tailnet-upstreams-probe.yaml` 里的 CronJob 文档（`15f87d43` 的
    reconcile 提交把该文件覆成只剩 ServiceAccount，CronJob 从 git 消失；线上因 Argo prune=false
    仍活着，`failedJobsHistoryLimit` 停在 5）→ 从 `1f1f30a2` 恢复并把 failed 改 3。
- 蓝图：`product-blueprints/ops.yaml` v15 修正 A2 判据措辞为真字段；`us-cluster-object-hygiene`
  的 `links.changes` 挂本 change。
- 证据与未清项见 `notes/evidence-2026-12-24.md`。

## 结果（实测）

- 线上 157 个 CronJob：`bad=0`；分布 `(successful,failed)` = (3,3)×126、(2,3)×8、(1,3)×3、(2,2)×20。
- Job 对象 295 → 235（CronJob controller 按新限值自动剪；1 个临时超限：`fd-info-ship-spool`
  因在跑 Job 重试中 failed=4>3，属瞬时）。
- **A2 绿**（按真字段口径）。
- **A1 仍红**：`fd-prod` STATUS 计数 80 Error + 33 Completed vs 66 Running（=171%，阈值 20%）。
  根因是节点失联与 95 个 CronJob 本身在失败（`check_cronjob_health.py --context cheap` 命中 95），
  不是 historyLimit 能治；另案（见 notes）。

## 未做的（残余缺口，不假装已解决）

- **A1**：受 3 台 NotReady 节点（cheap-4、china-cheap-3、cheap-7）与 95 个失败/停滞 CronJob 影响，
  `fd-prod` 终态 pod 仍远超 Running 的 20%。`fd-info-ship-spool` 每 5 分钟失败一次（默认
  backoffLimit=6 → 每 Job 7 个 Error pod），因 `fd-text-pg-0` 被 `nodeSelector: cheap-4` 钉在
  失联节点、Service endpoints 为空。
- **git 无源的线上 CronJob**：`fd-prod/fd-agui-room-probe`（线上 3/3 已合规）在任何 git 清单里
  都找不到来源（`chain-probes-gate.yaml`/`tools/chain-probes.json` 只有引用）；未擅自导出入库。
- `node-debugger-privileged` Argo app 长期 OutOfSync（本次未改它的文件，pre-existing）。

## Non-goals

- 不修节点失联、不修应用/数据管道失败（fd-text-pg、ERP API、chatwoot 等）。
- 不调 `backoffLimit`、不改 `pod-gc` 的 72h 封存/2 个上限策略。
- 不删 `fd-agui-room-probe` 或为它建 git 源。

## Impact

- 集群：157 个 CronJob 两字段全部 ≤3；终态 Job 剪枝由 controller 自动进行。
- 仓：`fd-infra-deploy` 两个提交（`b7a55566`、`75f1c6b1`）已推 GitHub main 并镜像 Gitee 一致；
  `paas-tide` 蓝图 v15 + 本 change。
- 文档：`product-blueprints/ops.yaml`；本 change 的 `notes/evidence-2026-12-24.md`。
