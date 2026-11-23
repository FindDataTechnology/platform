# Design

## D1 · 度量必须先于改动（这是本 change 的核心决定）

实测三次同一命令：

```
run A   listen 1.50s
run B   listen 1.72s
run C   listen 17.1s
run D   listen 24.4s
```

差异来自并行会话抢 CPU，不是代码变化。**在这种噪声下先改代码，永远是「改完了不知道有没有用」。**

`scripts/measure-boot.mjs` 的要求：

```
每阶段打点：
  t0  进程启动
  t1  模块图加载完成（最后一个顶层 import 求值完）
  t2  52 个 register*Routes 完成
  t3  server.listen 回调
  t4  dsh ready
  t5  "Platform fully initialized"
输出：每阶段 ms + 连跑 N=5 的中位数 + p90 + 离散度
附加：os.loadavg()、并行 node 进程数
判据：离散度 > 20% 的运行标为「不可用样本」，不参与结论
```

打点方式：在 `server.js` 的既有 `console.log` 旁加 `performance.now()` 时间戳（不改行为），或用一个 `--measure-boot` 环境变量下启用的包裹层。**不引入新依赖**。

## D2 · 惰性 import 的两类判据

```
                    ┌── REST 读面（/api/fleets 等）──┐
模块惰性化后         │  首次请求 +X ms，可接受        │
                    └────────────────────────────────┘
                    ┌── WS 首帧（chat prompt）───────┐
                    │  首次访问 +X ms → 用户感知     │
                    │  只对「不在 WS 路径上」的模块做 │
                    └────────────────────────────────┘
```

所以候选排序不是按「谁的 import 贵」，而是按「贵 ∧ 不在 WS 首帧路径上」：

| 模块 | 静默态 import | 是否在 WS 首帧路径 | 可惰性化 |
|---|---|---|---|
| `server/routes/fleets.js` | 2199ms | 否（REST） | **是** |
| `pack-store.js` | 784ms | 否（市场 REST） | **是**，但需确认 pack 装填路径 |
| `dsh-profile.js` | 22ms | 是（preset 解析） | 否 |
| `db.js` | 7ms | 是 | 否 |

## D3 · 一个容易做错的地方

`register*Routes()` 里的路由**定义**可以惰性化，但**中间件顺序**不能变。`web-chat-server` 的 requirement 明确要求「static + SPA fallback registered last」。如果惰性化改成「先注册一个占位 handler、等模块加载完再转发」，中间件顺序表面上不变但实际行为变了（占位 handler 会挡在 fallback 前面）。

**做法**：惰性化只包住**模块求值**，路由注册仍然在 listen 前完成：

```js
// 今天
import { createFleetRoutes } from "./server/routes/fleets.js";   // 2.2s，在 listen 前
...
registerFleetRoutes(...)

// 改后：模块体求值推迟到第一次请求，但路由表仍在 listen 前装配
const fleetRoutes = lazyModule(() => import("./server/routes/fleets.js"));
router.use("/api/fleets", (req, res, next) => fleetRoutes.load().then(m => m.createFleetRoutes()(req,res,next), next));
```

但这仍有中间件顺序风险——**若验证发现任何顺序偏移，就放弃这条路径**，改为只在**刀 1 拆完 `fleets.js` 之后**做模模块体瘦身（让拆分后的 `fleets.js` 本身变小，而不是延迟加载）。后者是零风险方案，且 `converge-fleet-surface` 已经在做。

**因此本 change 的默认路径是「等拆分完成 → 模块体变小」，惰性 import 是备选而不是首选。**

## 风险

| 风险 | 处置 |
|---|---|
| 度量的数字不可复现 | D1 的离散度判据；不可用样本直接放弃 |
| 惰性加载改变中间件顺序 | D3：验证失败即放弃该路径，走「拆分后变小」 |
| 首次请求变慢被用户感知 | 只对 REST 面做；WS 路径上的模块一律不动 |
| 与 `converge-fleet-surface` 冲突 | 硬顺序：先拆，后瘦。本 change 的前置写在 tasks |
