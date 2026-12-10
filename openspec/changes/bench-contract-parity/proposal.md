# Proposal

## Why

知验台（bench）的跨仓契约今天靠**人工对拍**：

- **消费方**：`paas-tide/lib/bench-proposal-client.js`（203 行）与 `bench-ops-client.js`（543 行）——四个 machine 函数（listWorkOrders/claim/complete/recordRun）+ proposal 提交，注释自己承认「docs/domain-proposal-contract.md 是 shape authority — not this file」
- **生产方**：`law-bench/src/web/routes/distribution.py`（66.9K）——`/api/v1/distribution/{domain}/proposals`、`/work-orders`、`/work-orders/{id}/claim|complete`、`/runs` 的 Pydantic 形状
- **两者之间没有任何机检**：字段改名、类型变化、新增必填字段，任何一侧动都不会让另一侧红。这正是 `facet-components` 的 `dataEndpoint` 契约漂移的跨仓版——那个已被 `verify-contract-parity` 闸抓住，知验台这个还没有闸。

**现实反例（本仓今天刚发生）**：`check_domain_render_parity.mjs`——设计精良的三面 parity 闸，因 import 坐标停在旧 checkout（`paas/` 落后 2048 commits）而**恒红一天没人发现**。教训两条：
1. 闸必须先「能跑绿」才有资格「抓漂移」——恒红的闸等于没有闸；
2. 闸的坐标系统（它读哪个树）本身要被审视。

还有两处同族缺口：
- **两套配置解析**：`resolveConfig()`（proposal client）与 `resolveOpsConfig()`（ops client）都读 `BENCH_URL`，各自实现，default 漂移风险。
- **facet 客户主视图薄**：`facet-bench-resources` spec 定义了谦面作为知验台数据的客户主视图（已发布本体 + 标准对齐 + 覆盖率 + 按可见性裁剪），实现远薄于 spec。

## What Changes

- **契约对拍闸 `bench-contract-parity.mjs`**：从两侧源码提取契约并自动比对——
  - 消费方：`bench-ops-client.js`/`bench-proposal-client.js` 的路径常量、方法、请求体字段、认证头、拒绝码
  - 生产方：`distribution.py` 的路由装饰器路径 + Pydantic 模型字段（以静态解析，不运行 Python）
  - 断言：客户端调的每条 machine 路径在生产方存在；请求体字段 ⊆ 生产方模型字段集；方言级差异（`X-Consumer-Token` vs Logto）按面明确
  - **先能跑绿**：首次落地以现行两侧为基线钉住（green baseline），任何漂移才红
- **配置解析合并**：`resolveBenchConfig(env)` 单函数（URL + 两套凭据面 + domain），两 client 引用同一实现；旧导出保留兼容。
- **facet 客户主视图补齐**（最小面）：`facet-bench-resources` spec 的「已发布本体 + 覆盖率 + 可见性裁剪」在 facet 端渲染（复用 console blocks 或既有 facet 卡片模式），不新造框架。
- **闸进 CI**：daily 或 per-change，坐标系统以 paas-tide 为准（不读旧 checkout）。

## Capabilities

### New Capabilities

- `bench-contract-parity`: 知验台跨仓契约（消费方 ↔ 生产方）的静态对拍闸 + 单一配置解析 + 闸自身可跑的验收纪律。

### Modified Capabilities

（无——`bench-ops-tools` / `bench-fleet-proposal-identity` 的行为不动；本变更只加闸与合并 resolver。facet-bench-resources 的实现补齐以本变更 tasks 承接，规格原文不动。）

## Impact

- 代码新增：`scripts/bench-contract-parity.mjs`（闸）、`lib/bench-config.js`（合并 resolver）；修改 `lib/bench-proposal-client.js`、`lib/bench-ops-client.js`（引用合并 resolver，导出兼容）、`facet/web/src/`（客户主视图组件）。
- 测试：闸自身单测（两书夹具：配套→绿、改一字段名→红）；两 client 既有测试全绿（resolver 合并回归）。
- CI：`.github/workflows/` 加 step（按脚本退出码）。
- 跨仓：闸读 `law-bench/src/web/routes/distribution.py`（维护根内卫星仓）——坐标写清楚；若 law-bench 不在本机，闸如实标 SKIP（非绿非红，显式）。
- 反例引用：proposal/design 里钉 `check_domain_render_parity` 恒红一整天的事件（本仓 2026-12-10 实测 exit 1），作为「闸必须可跑」的判据来源。
