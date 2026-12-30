# ADR-0034: FACET 拥有派发内核，Tide 收缩为编程 pack 适配器

日期: 2026-12-30
状态: 已接受（用户裁决：「FACET 会有很多包的，Tide 其实是做编程的」；「把这个边界真正落到代码里」）

## 背景

槽位池、派发器、任务字段、租约/心跳、收敛与门禁结算最早长在 Tide 命名和
`server/tide-*` 模块里。Tide 因此不仅是编程产品，还事实上占着通用任务编排内核：
其他 pack 想复用时要么依赖 Tide 的字段与四项编程门禁，要么另写一套派发器。
用户要求把职责边界落到代码里，而不是停在文档。

## 裁决

1. **FACET 拥有通用派发生命周期**：`planOffers → claim → start → heartbeat →
   runner turn(s) → converge → gate → settle → complete`、全局槽位池与任务字段
   词汇住在 `packages/facet-runtime/src/`，不由任何领域 pack 拥有。
2. **通用内核零 Tide import**：`dispatch.js` 不 import 任何 `tide-*` 模块；领域差异
   通过 `registerDispatchPack(adapter)` 注入，适配器提供 prompt/续跑、交付探测、
   收敛判定、门禁/探针/证据、角色默认等钩子。不带 `runGate` 的 pack 不会伪造
   `done`；带门禁的 pack 按自己声明的检查项（或门禁自报的 checks）结算，不隐含
   Tide 的四项检查。
3. **Tide 是第一个 coding pack**：`server/tide-pack.js` 导出 `tideDispatchPack`
   （id `tide`、alias `coding`、默认 agent `tide-worker`），保留 Tide 的编程
   prompt、工作树 probe、收敛分类器、四道门禁与角色语义，并在加载时向内核
   自注册。`server/tide-dispatch.js` 只是兼容 facade（导入即经 `tide-pack.js`
   完成注册并 re-export 旧符号）；FACET 组合根（`facet/index.js` 及其 Tide
   路由）显式加载该适配器，`facet-runtime` 本体不 import Tide 适配器。
   `lib/tide-slot-pool.js` 与 `server/tide-task-fields.js` 保留为转发到
   facet-runtime 的 shim。
4. **可见面**：FACET 服务提供 `GET /api/facet/dispatch/packs`（已注册适配器、
   钩子声明、门禁能力）与 `GET /api/facet/dispatch/slots`（18 槽位池与 landing
   lock 状态），与现有身份门一致。
5. **兼容窗口**：数据库表/字段、旧路由与 CLI、Tide 既有测试导入面本期不改；
   未传 `pack` 时默认解析 `FACET_DISPATCH_DEFAULT_PACK ?? "tide"`，保证旧调用
   行为不变。后续第二个 pack 可直接注册，无需改 Tide 代码。

## 直接后果

- 新文件：`packages/facet-runtime/src/dispatch.js`、`slot-pool.js`、`task-fields.js`；
  `server/tide-pack.js`、`facet/dispatch-kernel-routes.js`。
- `packages/facet-runtime/src/runtime.js` 导出通用派发内核与槽位池，不 import
  Tide 派发/pack 适配器；Tide 专属符号经 `server/tide-dispatch.js` / `server/tide-pack.js`
  兼容入口提供。
- 验收：`packages/facet-runtime/src/dispatch.test.mjs`（非 Tide pack 走完真实
  ledger 生命周期、门禁结算不泄漏 Tide 检查项、默认缺 pack 报
  `FACET_DISPATCH_PACK_NOT_REGISTERED`）、`facet/dispatch-kernel-routes.test.mjs`
  （packs/slots 可见面与 401 门）、既有 Tide 派发/收敛/门禁/槽位套件全绿。
- 蓝图：`product-blueprints/facet-core.yaml` 增 `us-facet-dispatch-kernel`（v41），
  `product-blueprints/tide.yaml` 增 `us-tide-coding-pack-over-facet-dispatch`（v65）。

## 非目标

- 不重命名数据库表/字段，不删除旧 Tide 路由或 CLI。
- 不在本决策里实现视频/内容 pack 的具体适配器；本决策只保证内核与注册协议可用。
