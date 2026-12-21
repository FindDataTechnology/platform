---
story: none
story_exempt_reason: "纯工具/测试基建：crawl-platform 蓝图现有 2 条 ready 故事（us-cp-manifest-goes-live / us-cp-streams-not-buffers）都以集群调度（ArgoCD→CronJob）为验收形态，不覆盖「同一机制搬到客户本地、无 k8s」这条新能力；新增故事须主人先批蓝图修订（本轮 out_of_scope），机制有效性由本 change 的 render-parity 探针 + 本地 runbook 判据承接"
---

# Proposal: crawl-capability-portable

## Why（2026-12-18 用户裁决）

> 「爬虫平台最重要的就是证明确实能够生效，而且要完成一个重要的改造，就是能运行在
> 客户的本地。类似于 facet 的 pack 和基础设施。最有价值的就是可以爬虫的这个机制
> 作为一个基础的能力，让用户构建自己的信息流」

测试环境里攒数据没有价值（股票长历史可直接重取、备份 dump 可弃）。爬虫平台的真价值是
**「按源声明即可上线」的机制本身可搬运**：同一套 manifest + 适配器 + 调度语义，今天跑在
我们的 k3s 上，明天能跑在客户本地的一台机器上，用户据此构建自己的信息流。

## What Changes

1. **单机运行面（无 k8s）**：`industry-crawl-runner` 已有胖 runner 镜像 + 每源
   `spiders/<src>/manifest.yaml` + 适配器契约。新增一个本地运行入口：读同一份
   manifest，在单机上按 schedule 起进程（systemd timer / 内置调度循环），落同一个
   canonical schema。判据：不依赖 k3s / ArgoCD / NodePort，一台装了 docker 的机器
   能跑通 ≥3 个真实源并落库。
2. **打包与安装（对齐 facet pack 形态）**：一个可搬运的 bundle——`compose.yaml`（runner
   + PG + 可选 redis）+ `manifest/` 目录 + `.env.example` + 一键安装脚本。判据：在
   空机器上按 README 三步起量，`rows > 0` 在库里可见。
3. **机制判据（测试环境口径）**：验收不是数据量，而是——加一个新源只写
   `manifest.yaml` + 适配器（不改 runner 本体）；调度按声明触发；失败可见（run ledger）；
   流式写不攒内存（OOM=零入库 MUST NOT）。
4. **与平台面同源**：本地形态与集群形态用同一份 chart/runner/manifest 语义，差异只在
   调度宿主（CronJob vs 本地 timer）。判据：同一 manifest 两边渲染出的源标识、参数、
   水位字段一致（render parity 探针）。

## 边界

- 不做数据问答面（归 data-intelligence）；不做源排名。
- 不在本地形态里引入 ArgoCD / GitOps 依赖——本地形态的声明源就是本地文件。
- 不手搓一次性 Job（工作区硬约束继续有效；本地 timer 是机制，不是手搓）。

## 判据

- 空机器按 README 三步起量 → `semantic_observations`（或本地 PG）`rows > 0`；
- ≥3 个真实源在本地形态跑通并落库；
- 同一 manifest 在集群形态与本地形态渲染一致（render parity）；
- 加新源不触碰 runner 本体（文件白名单判据）。
