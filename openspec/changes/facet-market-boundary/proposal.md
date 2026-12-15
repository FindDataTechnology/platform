---
stories: [us-facet-paas-line-boundary]
---

## Stories

- us-facet-paas-line-boundary — facet 与 paas 是两个产品，耦合有边界账、可以分开出片

# Proposal: facet-market-boundary — 市场面（packs+market）归 facet，paas/fd-payments 走包接口

> 用户 2026-12-15 裁决：「拆市场面，至于是不是域内服务，你决定吧」。
> 前置：tide-facet-paas-separation（A/C 步已上产：acceptance 包 + facet 独立 image
> workflow 跑绿 3 次）的边界账（notes/boundary-report.md）把 gateway 四件套的
> 消费者全部列清。

## Why（实测账）

- `gateway/packs.js`（4098 行）：paas server.js:173 生产消费 + fd-payments admin
  面 + 11 个测试面共用；`gateway/market.js`（473 行）同族（结算语义 + 账本端点
  约定）。源码直 import 是 facet↔paas 最后的重耦合面。
- 边缘事实：公开 `/api/packs*` 全部挂在 facet.finddatatech.cloud（Caddy 实证）
  ——市场面的用户可见面本来就是 facet 的。
- 先例成本低：facet-kernel / facet-acceptance 均为 workspace 包形态。

## 决策（形态选择：域内包，非独立部署）

市场面落为 workspace 包 **`@finddatatechnology/facet-market`**，归属 facet 线：

1. **公开面事实上已在 facet**：边缘 Caddy 的 `/api/packs*` 全部挂在
   facet.finddatatech.cloud（agent./skills. 两扇兼容门也反代同一后端）。
2. **不新建独立部署**：独立服务只新增镜像/边缘/故障域，无用户可见收益；
   用户裁决问的是归属不是部署拓扑。先例：facet-kernel / facet-acceptance
   都是 workspace 包形态（成本低、边界显式、同发布通道）。
3. **paas 侧方向**：paas 与 fd-payments 从包消费**冻结接口**（createPackRegistry /
   registerPackRoutes / 账本端点约定），不再源码直 import 共享文件。paas 是
   壹座工作空间——它可以依赖 facet 发布的包（向后依赖），但 facet 不再被 paas
   发版门冻结。

## 边界（本 change 做什么、不做什么）

**做**：
- gateway/packs.js → packages/facet-market/src/packs.js（原样搬迁 + re-export shim）
- gateway/market.js → packages/facet-market/src/market.js（原样搬迁 + shim）
- paas 侧 server.js / fd-payments 的 import 改指向包路径（仍是同仓 workspace 包，
  一个版本的过渡 shim；发布形态由包自己管）
- 判定 gateway/supply-store.js 与 gateway/vendors.js 是否同批入包（二者已是
  facet 单消费，boundary-report 建议归属 facet——同目录同批搬更干净）

**不做**：
- 不切 HTTP 接口（包内直调保留到接口化的独立 change；本 change 只动归属与路径）
- 不改结算语义（余额闸/账本读路径原样）
- 不动 fd-payments 的账本客户端逻辑

## 验收判据

1. packages/facet-market/src/packs.js + market.js 存在，原文件保留 re-export
   shim；`node --test packages/facet-market/src/*.test.mjs` 全绿。
2. paas 侧 import 改指包路径后既有测试不回归：`node --test server/tide-task-plan.test.js`
   等消费方测试绿；`grep 'from "./gateway/packs.js"\|from "../gateway/market.js"'
   server.js facet/index.js fd-payments/src/` 归零（shim 除外）。
3. facet image workflow 的 paths 过滤仍覆盖新包（facet/** 不触发 paas image；
   packages/facet-market/** 不触发 paas image）——`node --test scripts/test-facet-image-workflow.mjs`。
4. 消费方边界测试不回归：`node --test scripts/test-packs-route-surface.mjs
   scripts/test-gateway-sessionless.mjs`。
