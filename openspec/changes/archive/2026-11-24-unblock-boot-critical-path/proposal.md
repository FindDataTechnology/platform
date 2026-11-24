# Proposal

## Why

`server.listen` 之前要完成 **145 个静态 import + 52 个 `register*Routes()` 调用**，端口才打开。dsh 启动**不在**这条路径上（`server.js:1482` 的 `initDshAgent()` 已在 `listen` 之后，这一层设计是对的）。

本机实测（2026-11-24）：

```
静默机器   listen @ 1.5s / 1.7s      全初始化 @ 6.3s
并行抢占   listen @ 17s / 24s        全初始化 @ 63s
```

**第一个诚实的结论：这台机器上的数字不可复现。** 同一份代码、同一个命令，跨度 1.5s–24s，取决于当时有几个并行会话在抢 CPU。在这种噪声下写「优化到 X 秒」的 change 是在自欺——所以本 change 的**第一件事是建一个可复现的度量**，而不是先改代码。

静默态下的真实构成：

```
fleets.js          2199ms   <- 单个模块，最大项
pack-store.js       784ms
express              91ms
dsh-profile.js       22ms
db.js                 7ms
```

`server/routes/fleets.js` 一个文件就是整个 boot 图里最贵的节点，而它 231 KB / 4,680 行（见 `converge-fleet-surface`）。

## What Changes

- **先建度量，再动手**：`scripts/measure-boot.mjs` 输出分段耗时（模块图 / 路由注册 / listen / dsh ready / 全初始化），重复 N 次取中位数与离散度，并在输出里标注当前负载（`os.loadavg()`）。判据是**同一份代码连跑 5 次的离散度 < 20%**——离散度过大的数字不进任何验收。
- **模块图瘦身**：把 boot 关键路径上**只有某个路由才需要**的重模块改为惰性 import。第一个目标就是 `server/routes/fleets.js`（它的 import 链里有 `console-blocks`、`board-adapters`、`fleet-architect` 等）。判据：`measure-boot` 的模块图分段显著下降，且**任意路由首次访问的额外延迟不超过该请求自身的可接受范围**（REST 读面 200ms 级）。
- **明确不动的**：`server.listen` 的位置（它已经是对的：先监听、dsh 后台启动）、52 个 `registerRoutes` 的顺序（`web-chat-server` 的既有 requirement 要求「middleware ordering semantics 不变」与「static + SPA fallback registered last」）。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
（无 —— `web-chat-server` 已有 requirement「Server listens before background initialization completes」规定「~1 秒内接受连接」。本 change 是**让实现更接近既有规格**，不是改规格。1.5s 静默态已接近，并行态远未达标。故置 `skip_specs: true`，不发明新 requirement。）

## Impact

- `paas/scripts/measure-boot.mjs`（新）
- `paas/server.js`（改动的是 1–2 个静态 import → 惰性 import，以及路由注册的包装方式）
- 候选模块：`server/routes/fleets.js`、`pack-store.js`（784ms）
- **风险面**：任何改成惰性 import 的模块，其「首次访问才加载」意味着**首次请求会变慢**。对读面可接受，对 WebSocket 首帧不可接受——判据里要区分这两类。
- 与 `converge-fleet-surface` 的关系：那边拆完 `fleets.js` 后，本 change 的惰性化会更简单。**若两件都做，先拆后惰性化**。

## 非目标

- 不改用 worker 线程、不改 Node 版本、不预编译到 SEA
- 不动 dsh 的启动路径（它已在关键路径之外）
- 不为「冷启动更快」而推迟任何功能可用性（产品原则 1：每个可选组件优雅降级，服务总能起来——今天已做到）
