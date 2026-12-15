---
stories: [us-facet-paas-line-boundary]
---

## Stories

- us-facet-paas-line-boundary — facet 与 paas 是两个产品，耦合有边界账、可以分开出片

# Proposal: facet-own-repo — facet 本体独立成仓（paas 是它的一个实现）

> 用户 2026-12-15 判词：「为什么 facet 不用自己的独立仓库，facet 才是 facet 本体啊，
> paas 是一个特殊的实现」。

## Why（双向耦合实测，2026-12-15）

- **facet 服务本体**（facet/ 34 个模块 + facet/web 45 个 tsx，入口 index.js 859 行）
  住在 paas 私有仓里，没有自己的仓——用户判断：方向反了。
- 双向耦合对称纠缠：**facet→paas 根 46 处**（lib 22 / server 17 / gateway 15 /
  scripts 3 / 根 db.js+paths.js+registry-bridge.js），**paas→facet 47 处**
  （supply-catalog 9 / catalog-model 2 / plaza-export 2 / pairing 2 / mcp-catalog 2 /
  fleets-db 2 / cli 4 …）。
- 已经拆出去的先例证明可行：facet-tide / fd-memory / facet-ops-mcp 各自 PUBLIC
  独立仓；判据引擎 facet-acceptance 独立包；facet-image 独立出片通道。
- 用户方向裁定：**facet = 本体，paas = 一个实现**。实现的仓可以依赖本体的公共面
  （HTTP API 或发布出的包），本体不依赖实现。

## What（三阶段；本 change 做 1+2，3 另立）

### 1. 公共依赖下沉（抽共享包，两个方向同时归零）

- facet→paas 46 处里可共享的模块按域下沉 workspace 包：
  - `packages/facet-runtime`：wave-ledger / tide-task-card / tide-gate /
    tide-task-fields / turn-claim / session / logto-auth（facet 与 paas 都要）
  - `gateway/*`：直接被 facet-market-boundary 搬走（已有在途 change）
- paas→facet 47 处：supply-catalog / mcp-catalog / pairing / fleets-db /
  plaza-export-schedule / catalog-model / cli——**整体随 facet 进新仓**，paas 改为
  从 `@finddatatechnology/facet-*` 包或 facet 的 HTTP API 消费。
- 判据：两向 grep 归零（shim 除外）；既有测试不回归。

### 2. facet 仓拆分与双向镜像

- 新仓 `FindDataTechnology/facet`（已建，PUBLIC）承接：facet/、facet/web/、
  packages/facet-*、facet-image.yml、facet 侧文档（CONTEXT 等）。
- **过渡形态（关键决策）**：paas 仓保留 facet/ 目录直到阶段 3——期间以
  `tools/split-facet-repo.mjs` 单向镜像（paas→facet 仓），facet 仓 CI 独立跑
  facet-image + 单元测试；paas 侧为转消费方留出窗口。
- 判据：facet 仓 CI 绿（facet-image 真跑）；镜像脚本幂等；两仓各自可独立构建。

### 3.（另立）paas 转纯消费方

- paas 删除 facet/ 目录，改为依赖 facet 仓的包/API；单机部署时 facet 作为
  独立服务（本 change 定拓扑，施工另立）。

## 验收判据

1. `packages/facet-runtime` 存在且 facet/paas 双侧 import 指向包路径；
   `grep -rn 'from "\.\./lib/wave-ledger' facet/` 与 paas 侧旧路径归零（shim 除外）。
2. facet 仓有完整树（facet/**、packages/facet-*/**、facet-image.yml），推送后
   GitHub Actions 的 facet-image workflow 真跑且绿（真 CI 是判据）。
3. mirror 脚本幂等：连跑两次第二次零 diff；paas 仓本阶段不删文件。
