# Proposal

## Why

每个 cell 只有**一个 dsh child**，MCP server 在 child 启动时按一份 profile patch 串行初始化（60s 预算）。今天的组合把所有来源混成一张「已装服务器」表：平台共享服务（registry/gateway 托管的 `mcp.finddatatech.cloud/*`）与用户私有服务在 patch 里没有类别区分，聚焦（preset/park/switch）只会按 keep 集裁剪，预算闸 `lib/cell-mcp-budget.js` 只挂在「装包」入口，组合本身无人看守。结果是两个方向同时不安全：

- **私有面没有闭世界**：一个 cell 里多个 session 可以有不同的 preset，但 patch 是 child 全局的——A session 私有部署的 server 会进入整份 patch，B session 的 agent 也能看到并调用它。当前唯一的工具面闸 `installMcpToolGuard` 是**进程全局**的（`platform-preset-bridge.js` 的 `apply()` 在 plain ctx 上安装），只按 leaf allowlist 收窄，不按「这个 server 是否属于本 session」判定。
- **共享面被当作普通装量**：平台共享的多租户 server 被当成每 cell 一份的挂载，既会随 preset focus 被裁掉，又逐个占用 30 的硬预算。历史事故已经证明逾限的形态：41 个包 → 32 个 MCP → child 初始化超 60s → 整个 cell 不可达、所有 fleet 回合跳过（`cell-mcp-budget.js` 头注释，2026-11-08）。33 个 server 就会越过硬限 30，这不是理论风险。

客户之间的差异应该由**认证/token/组**表达，而不是「每 cell 部署一份」。本变更把 MCP 声明分成三类——**shared（平台共享，多租户，经网关按认证隔离）**、**cell（用户私有，仅本 cell 可见）**、**tenant（按组/租户可见的私有）**——cell 的连接集 = 稳定 shared 基线 ∪ 活跃 session 有权使用的 cell/tenant 私有集，并按 30 硬限裁剪私有、永不裁 shared；每个 preset/session 的工具面是**闭世界**（shared ∪ 自己的私有），由 **per-agent guard** 执行。全部行为由 `MCP_SCOPE_MODE=off|cell|tenant` 门控，默认 `off`（逐字节等于今天），可逐 cell 启用与回滚。

## What Changes

> **Current state:** phase 1（`MCP_SCOPE_MODE` 开关、per-server `mcpScope` 过滤、`scripts/test-mcp-scope-gate.mjs`）已在 gitee/main 的 `a5581b0` 落地；本提案覆盖完整设计，tasks 标出已落地切片与剩余批次。

- **声明模型**：`extension_configs.config_json` 内的 MCP 声明新增 `mcpScope ∈ {shared, cell, tenant}`，**缺省/缺列 = shared**（兼容全部存量行）。`cell` = 用户私有（仅本 cell 的 owner 可见）；`tenant` = 按租户/组可见，成员资格复用既有 `required_groups`（**不**新增/复用 registry 的 `audience` 治理标签）。`shared` = 平台提供、经认证隔离、作为稳定基线。
- **模式开关**：`MCP_SCOPE_MODE`（默认 `off`，取值 `off|cell|tenant`；未知值按 `off`）。`off` 下所有新分支不执行，组合结果与今天逐字节相同；`cell` 启用 cell 级过滤；`tenant` 在 `cell` 之上再加 `required_groups` 的租户/组过滤。
- **组合（compose）**：在 `dsh-profile.js` 既有的 `requiredGroups` 过滤处（merge mcp.json→DB，约 `dsh-profile.js:1489`；设计文档给符号定位）加一个**兄弟谓词**按 `mcpScope` 过滤。非 off 模式下 cell 连接集 = **shared 基线（稳定，永不被 preset focus 移除，不计入 30 预算）** ∪ **活跃 session 有权使用的 cell/tenant 私有并集**。私有逾 30 时按确定性优先级丢弃**私有**、永不丢 shared。
- **工具面闭世界**：复用既有 per-preset `byPreset.<presetId>.mcpTools`——对「已挂载但本 session 无权」的私有 server 写 `{ "<server>": [] }`（`normalizeMcpTools` 已把空数组当 deny-all）。非 off 模式下不再依赖进程全局的 server 维度 guard；在 preset bridge 的 `setup(agentCtx)` 为每个 agent 安装读取该 preset 面的 guard（复用 `installMcpToolGuard`/session gate 的 `agentCtx.tools.guard` 形态）。preset park/switch 只改写私有集，shared 基线保持。leaf allowlist 的 guard/register-shadow/restrict 语义保持正交，不放宽。
- **budget-after-scope**：`lib/cell-mcp-budget.js` 的计数移到 scope 过滤之后，按 distinct `registryName` 计数，沿用硬 30 / 软 22；新增组合期裁剪函数，只裁 cell/tenant 私有。
- **卫星边界**：扩展 `isShareableSatellite`（`dsh-profile.js:1022`）——`mcpScope ∈ {cell, tenant}` 的 server MUST NOT 跨租户边界共享（一个 cell 可能承载多个 fleet），shared 才可共享。
- **平台共享收敛（registry 侧，后置）**：网关已在前端 29/30 个 server 的 `/<server>/mcp`，并有 7 个 `/virtual/<face>` 聚合（erp 37、quant 52、info 6、lex-ops 13、sentiment 10、zhengxin 6、zhesi 6）；把平台引用指向 face 即可减少连接数，paas 只负责发出 URL。该批可后置，不阻塞 1–5。

## Capabilities

### New Capabilities

- `cell-mcp-scoped-isolation`: 定义 `mcpScope` 三类声明（shared/cell/tenant）、`MCP_SCOPE_MODE` 门控、共享基线∪私有并集组合、scope 后预算裁剪、per-preset 闭世界工具面、卫星跨租户边界、以及平台共享服务以认证而非按 cell 部署做隔离。

### Modified Capabilities

（无。`off` 模式保持既有 `mcp-integration` / `pack-agent-scoping` 行为；非 off 模式由新能力定义其替代语义，按开关逐 cell 生效。）

## Impact

- **代码**（实现阶段，本变更不写代码）：
  - `dsh-profile.js`：`writeMcpPatch` 的 merge 段（`requiredGroups` 过滤旁）加 `mcpScope` 兄弟谓词；focus keep 集加 shared 基线；`fullModeToolScopeEnabled` 旁读 `MCP_SCOPE_MODE`；per-preset `byPreset.mcpTools` 写闭世界空数组；`isShareableSatellite` 加 scope 边界。
  - `lib/cell-mcp-budget.js`：导出组合期裁剪（scope 之后、按 `registryName`、只裁私有、硬 30/软 22）。
  - `dsh-bridge.js`：`#preparedPresets`/`preparedPreset`/`setPreset`·`selectPreset` 提供活跃 session→preset 描述。
  - `dsh-profile-template/platform-preset-bridge.js`：非 off 时跳过全局 server guard；`setup(agentCtx)` 安装 per-agent 面 guard。
  - `dsh-profile-template/platform-tool-scope.js`：per-agent guard 读 `readMcpToolFilterFor(presetId)`；`normalizeMcpTools` 的空数组 deny-all 语义不变。
  - `server.js`/`server/agent-session.js`：把 cell 身份（`CELL_USER_EMAIL`/`ctx.runtimeOwnerEmail`/`ctx.runtimeOwnerGroups`，`server.js` 约 1001–1033）与活跃 session 描述传给 `writeMcpPatch`。
- **数据**：`config_json` 增加可空 `mcpScope`（存量行缺省 = shared），无迁移、无回填。
- **部署**：新增 env `MCP_SCOPE_MODE`（默认 off）。回滚 = 把该 cell 改回 off 并重启。
- **可观测**：沿用注入面记账日志与 `mcp-preflight`；裁剪必须点名被丢私有 server 与原因，shared 被丢是断言失败。
- **已知缺陷（勿依赖）**：`server.js` 向 `writeMcpPatch` 传了 `auditorFaces`，但 `writeMcpPatch` 的参数表没有解构它——本变更不把任何逻辑建在该参数上。

## Acceptance (owner-decided)

1. preset 切换**永不丢 shared 基线**。
2. 私有只对 owner/组可见（`cell` 仅本 cell；`tenant` 须 `required_groups` 相交）。
3. 私有逾 30 **只丢私有**，shared 一个不少。
4. `MCP_SCOPE_MODE=off`（及缺失/未知值）组合**逐字节不变**。