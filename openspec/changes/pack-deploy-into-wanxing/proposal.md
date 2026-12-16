---
story: none
story_exempt_reason: "机制面：pack 部署通道的能力归属与迁移（不产出用户可感知的产品故事；产品故事由各 pack 自身承接）"
---

# Proposal: pack-deploy-into-wanxing — facet 的所有 pack 都能部署到萬星；通用部署能力迁入 facet

## Why（用户 2026-12-16 架构裁决）

「facet 的所有 packs 都能很好的部署在萬星，萬星的很多能力应该转移到 facet 了，
按照现在的产品架构」

现状取证：
- `openspec/specs/principal-facade/spec.md:6` 已写明目标架构：「以 pack 形态经谦面
  发布、经萬星部署对外可达」；`packs/finddata-facade` 与 `packs/facade-builder` 已带
  `facade` 块——**声明面在 facet，部署实现却整个在萬星**。
- 萬星侧：`fd-wanxing/services/wanxing-facade/deploy-preflight.js`（部署前置校验：
  harness 集合/model 解析/凭据车道协议）、`store.js`（80KB 部署记录与生命周期）、
  `lifecycle.js`、`cluster.js`（驻留管理）——都是**通用部署能力**，按当前架构
  应归 facet（谦面是「组件与运行时分发面」；萬星是「对外售卖与计量门面」）。
- facet 侧已有 `lib/agent-serving.js`（工具面推导、技能令牌、端口分配、密钥边界）
  与 `lib/adoption.js`——**接收面已就位，缺的是把部署通道搬过来的 spec 与实现**。

## What Changes

1. **定义 pack→萬星 的部署契约**（本 change 的 spec delta）：facet 侧声明一个 pack
   可被部署到哪些宿主（萬星门面 / 壹座 cell / 本地），每个宿主的必填参数与产物形状；
   缺省宿主与回退。
2. **通用部署能力的归属划分**（迁移清单，本 change 只立契约不搬代码）：
   | 能力 | 现所在 | 目标 | 理由 |
   |---|---|---|---|
   | 部署前置校验（harness/model/凭据车道） | 萬星 deploy-preflight.js | facet | 校验的是 pack 声明，pack 归 facet |
   | 部署记录与生命周期 | 萬星 store.js | facet | 记录的是 pack 部署，不是计费 |
   | 驻留与集群管理 | 萬星 cluster.js | 萬星（保留） | 宿主机管理是萬星职责 |
   | 计量/计费/门面鉴权 | 萬星 facade | 萬星（保留） | 售卖与结算是萬星职责 |
3. **所有 pack 可部署**：验证 14 个在册 pack 都能声明可部署宿主；不可部署的要给出
   具名理由（如纯显示态壳）。

## 判据（负例自证）

- 部署契约校验器：给定一个 pack manifest，返回其可部署宿主清单；缺必填参数即拒并
  点名（负例：缺 harness 声明 → 红）。
- 迁移清单可机检：`grep` 确认上面「迁入 facet」的两项在 facet 侧有对应目标模块或
  spec 条目（负例：目标模块不存在 → 红）。

## 不做

- 本 change 不搬代码（跨仓迁移由后续实现卡按清单做，每项一个 change）
- 不动萬星的计费/门面逻辑
