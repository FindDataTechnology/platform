---
story: none
story_exempt_reason: "结构解耦的蓝图修订提案（先证边界、后立施工 change）；本 change 只做边界取证与提案，行为由 facet-core 蓝图的新故事（待本 change 附带的蓝图修订）承载"
---

# Proposal: tide-facet-paas-separation — facet 与 paas 的边界账与拆分提案

> 用户 2026-12-14 判词：「facet 现在和 paas 的项目耦合在一起吗？这样的架构是错误的吧，
> paas 和 facet 不是一个东西啊」。

## Why（耦合面实测，2026-12-14）

**facet 服务 → paas 核心（重耦合）**：`facet/index.js`（843 行）import 了
`gateway/packs.js`(4098 行) / supply-store / vendors / market ~6200 行 + 认证面。
gateway/packs 同时被 paas 的 server.js 与 fd-payments 消费——初始拆分的产物
「facet-kernel」（npm 上 0.1.2，四路由接口）**不含市场/注册表面**。

**paas 调度 → facet 判据（反向耦合）**：task-flow / run-card-bridge /
tide-acceptance-probe / tide-task-plan / blueprint-validate 都 import
`facet/acceptance/acceptance.js`——判据引擎是共享库但住在 facet 目录。

**直接成本已发生**：12-14 image-build-check 因 facet 的 i18n key 缺失卡红——
facet 的缺陷冻结了 paas 的发版流水线。

用户判断正确：两个产品线（paas=壹座工作空间；facet=谦面 pack 市场）的用户、
发布节奏、失败域不同，互当对方的发布门是不对的。

## What（三步，各自可独立评审）

### A. 判据引擎抽独立包（最干净，先做）

`facet/acceptance/` 抽成 `@finddatatechnology/facet-acceptance`（workspace 包，
与 facet-kernel 同发布通道）。paas 调度面改为依赖该包。这是纯搬迁：消费方
（server 5 处 + facet cli）机械替换 import。

### B. 市场面归属判定（提案，不动码）

`gateway/packs.js` 等四件套同时被 paas（server.js / fd-payments）与 facet 消费——
不是简单挪走。本 change 只产出**边界账**（每模块的消费者清单 + 建议归属 +
split 代价评估），把「市场面应该是独立服务还是 facet 内」作为待主人裁决的提案。

### C. facet 独立 CI 跑道（发布面解耦）

facet CLI/components 已有独立 publish workflow，但 facet **服务镜像**走 paas 的
共享 image 流水线（含 locales 检查）——这就是今晚红冻的直接机制。改为 facet
自己的 image workflow（路径过滤 `facet/**` 触发），paas 镜像只由 paas 面触发。

## 验收判据

- A：paas 侧对 `facet/acceptance` 的 import 归零（grep 为零），功能测试不回归。
- C：修改 `facet/web` 下文件不触发 paas image workflow（负例：修改 `server/`
  仍触发）；facet 服务镜像有自己的 workflow 与 tag 通道。
- B：边界账入 notes/，每模块带消费者清单与建议归属；主人裁决后另立施工 change。
