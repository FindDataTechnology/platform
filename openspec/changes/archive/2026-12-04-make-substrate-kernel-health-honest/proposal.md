# Proposal

## Why

`substrate-kernel` spec 把「内核真的存在」的唯一判据定为一条**第三方宿主真机安装验收链**，负例明确：仅契约文档、单元测试或壹座内等价链路都不算成立。但线上健康检查是一张「文件在不在」表：

- `lib/substrate-kernel.js` 的 `kernelSummary()` / `kernelCapabilities()` 只对若干路径做 `existsSync`；`economic` 路由用 `_exists("contract")` 直接返回 `true`（`:39-55`），四路由里至少一条**恒绿**。
- `GET /api/config` 的 `kernel.ok=true` 就是这张表，`scripts/probe-substrate-kernel.mjs` 也只是打印同一张表，不是运行态断言。
- `paas/package.json` 的 32 个依赖里没有 `@finddatatechnology/facet-kernel`；`agent-runner/harness/adapter.js` 自带一份契约、不 import 内核包；仓内 vendored `packages/facet-kernel` 是 `0.0.1`，而 npm 上是 `0.1.2`。也就是说「宿主消费发布内核包」这条承重承诺，没有一条代码路径在证明它。

这是 `verification-chain-must-reach-the-judge` 的典型形态：绿色没有触达判定环。对外宣称「内核已成立」时，唯一的证据应来自真机链或真实可调用性，而不是文件存在。

## What Changes

- **去掉恒真**：`kernelCapabilities()` 不得对任何路由硬编码 `true`；每路由的状态必须由真实可解析/可调用检查得出（例如解析契约入口并试调用一次），无法检查时显式标 `degraded` + 原因，而不是假 `ok`。
- **加两条防漂移判据**：
  1. vendored 内核包版本 vs 已发布版本一致；
  2. 至少一个宿主真实消费内核契约（import 发布包，或显式声明「以本地 source 为真源」），二选一必须有据，否则 CI 红。
- **探针如实求值**：`scripts/probe-substrate-kernel.mjs` 断言路由可调用性而不仅是文件存在，保留四态退出码。
- **若「消费发布包」并非目标**：显式把 local-source 立为真源并停止对外声称「消费发布包」；不允许继续用文件存在冒充成立。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。本变更修正既有 `substrate-kernel` 需求的验证实现，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `lib/substrate-kernel.js`：`kernelCapabilities()` / `kernelSummary()`。
- `scripts/probe-substrate-kernel.mjs`：断言口径。
- `package.json` / CI 检查脚本：版本漂移与宿主消费判据。
- 可能涉及 `fd-mcp-registry` 的内核发布面文档（仅声明口径，不改代码）。

**Non-goals**：不做内核物理大迁移（不把整套 runtime 搬出 paas）；只让「绿」变诚实。
