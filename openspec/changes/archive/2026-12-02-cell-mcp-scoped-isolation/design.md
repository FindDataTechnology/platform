# Design

## Context

> **Current state:** phase 1 of this design (the `MCP_SCOPE_MODE` flag, the per-server `mcpScope` sibling predicate, and `scripts/test-mcp-scope-gate.mjs`) is already on gitee/main in `a5581b0`. This change document covers phases 1–6 as one design; tasks records the landed slice explicitly.

### How an MCP server reaches the child today

1. **Sources merge** — `dsh-profile.js::writeMcpPatch` 从 `mcp.json`（operator 层）读起，按名字叠加 `extension_configs` 行（DB 覆盖；`enabled=false` 删除；`requiredGroups` 过滤）。scope 的兄弟谓词就加在 `requiredGroups` 过滤处（`dsh-profile.js:1489` 一带；行号会漂，按符号定位）。
2. **Focus** — 仅当选中 pack persona / custom preset 时进入（`dsh-profile.js:1809` 起的 focus 块）：keep 集 = `mcp.json` 全部 + `baselineMcpNames()`（`PACK_BASELINE_MCP`）+ `PLATFORM_BASELINE_MCP`（常量 `["input-request"]`，`dsh-profile.js:2698`）+ `scope.mcpKeep`；再做 `publicFacing` 收窄；再叠 `scope.overlay` 的 add/remove。所有不在 keep 的 server 从 patch 删除。
3. **Per-preset leaf 面** — `packPersonaToolFaces()` 为每个已装 pack persona/custom preset 写 `byPreset.<presetId>.mcpTools`。
4. **写出** — 一份 profile patch 文件（0600），**dsh child 在 spawn 时读取**；`server.js` 只持有一个 `dshBridge`（一个 child），会话是 child 内部的逻辑会话。
5. **工具面执行** — `platform-preset-bridge.js::apply()` 在 **plain context** 上 `installMcpToolGuard(ctx)`（`platform-preset-bridge.js:490` → `platform-tool-scope.js`），因此 guard 覆盖该进程里**所有** agent；`setup(agentCtx)`（296）调 `applyMcpToolRestrict(agentCtx, preset.id)` 做 roster 收窄；leaf 过滤读 `tool-filter.json`（`normalizeMcpTools`）。`normalizeMcpTools` 已把 `{server: []}` 解释为**该 server 的 deny-all**（空 Set 不含任何 leaf）。
6. **预算** — `lib/cell-mcp-budget.js` 只被装包入口调用（`mcpBudgetCheck` / `installBudgetVerdict`），硬限 `DEFAULT_MCP_HARD_LIMIT = 30`、软限 22，按 distinct `registryName` 计数；组合期**没有**预算判定。
7. **声明存储** — `extension_configs`（`db.js` v3 建表）以 `config_json` 存连接配置，`required_groups` 存组门禁；存量行没有 scope 概念。
8. **卫星共享** — `isShareableSatellite(name, config)`（`dsh-profile.js:1022`）只对 `SHARED_SATELLITE_SERVERS` 且无 per-tenant 配置（无 `credentialEnv`/`credentialRef`/`credential`/`envRefs`）的 stdio 卫星允许每 cell 一份宿主共享。
9. **探活** — `mcp-preflight.js` 在每次 patch 组合时对 streamable-http server 做 initialize，结果落 `data/mcp-preflight.json`，fire-and-forget。
10. **平台共享** — 网关已在前端每个 server 的 `/<server>/mcp`（29/30）与 7 个 `/virtual/<face>` 聚合（erp 37、quant 52、info 6、lex-ops 13、sentiment 10、zhengxin 6、zhesi 6）。

关键事实：**child 只有一份 patch、一个进程**。preset park/switch 走 `dsh-bridge.js` 的 `#preparedPresets` → `setPreset`/`selectPreset`，host 在 `server/agent-session.js` 重写同一份 patch 后 `restart()`；重启后新 session 用新组合，旧 session 被 dsh 持久化恢复但**共享同一个 child 的组合面**。

### The two failure shapes

- **Naive global union**：把每个已装/已声明的 server 都并进 patch。证据在 `cell-mcp-budget.js` 头注释：41 个包 → 32 个 server → `initialize timed out after 60000ms` → `/api/ready {"ready":false}` → 所有 fleet 回合 `runtime_not_ready`。33 > 30 就会触顶，整个 cell 不可达，而错误信息只报 timeout。
- **Private servers are visible to every session**：patch 是 child 全局的，server 注册进 registry 后 `mcp__<server>__*` 对所有 agent 可见；全局 `installMcpToolGuard` 只收窄 leaf allowlist，不回答「这个 server 属于哪个 session」。

## Decisions

### D1 — 三类声明：`mcpScope ∈ {shared, cell, tenant}`

放在 `extension_configs.config_json`（连接配置对象）里，**缺省/缺列 = shared**，因此全部存量行无需迁移即按平台共享处理。

| `mcpScope` | 对应 owner 决策的类 | 含义 | 隔离手段 | 组合归属 |
|---|---|---|---|---|
| `shared`（缺省） | platform-provided | 平台提供、多租户、registry/gateway 托管（`mcp.finddatatech.cloud/*`） | **认证**：per-tenant/owner token + groups，registry 侧判权 | 稳定基线，永不随 preset focus 移除，不计入 30 预算 |
| `cell` | user-deployed / owner | 用户私有，仅本 cell 的 owner 可见 | 声明侧 `cellId`（对 `CELL_ID`）或 `ownerEmail`（对 caller owner），无匹配则 fail closed | 私有集，按活跃 session 并集进入 |
| `tenant` | user-deployed / group | 私有但按租户/组可见 | 复用既有 `required_groups` 与请求方 groups | 私有集，须组相交 |

**不复用 registry 的 `audience`**：它是治理/展示标签，不是鉴权事实；成员资格的唯一真源是 `required_groups`（与既有 role-gating 同一口径）。不新增列：`config_json` 是声明配置的既有载体，存量行的缺省语义天然向后兼容。

非法取值（如 `group`/`owner`/空串）SHALL 按 `shared` 处理并告警——但 `tenant` 且 `required_groups` 为空是**声明错误**，该行在非 off 模式下从组合剔除并结构化告警（不得静默放宽为 cell）。

### D2 — `MCP_SCOPE_MODE ∈ {off, cell, tenant}`，默认 off

`MCP_SCOPE_MODE` 读取位置就在 `fullModeToolScopeEnabled` 旁（`dsh-profile.js:2876` 一带），未知/缺失一律 `off`（fail-safe 到现状）。语义：

- `off`：全部新分支 no-op，组合**逐字节**等于今天（快照测试钉住）。
- `cell`：启用 `mcpScope` 过滤（shared 基线保留、cell 私有仅本 cell、tenant 私有按组），私有进入预算。
- `tenant`：在 `cell` 之上显式强调租户/组边界（同 `cell` 的过滤 + 卫星/共享边界更严）。两档都不裁 shared。

解析结果由 `writeMcpPatch` 与 preset bridge 共用同一纯函数，避免两侧判定漂移。

### D3 — Scope 过滤是既有 `requiredGroups` 过滤的兄弟谓词

在 `dsh-profile.js` 的 merge 段（`requiredGroups` 判定处）加一段同形判定：读 `row.config.mcpScope`（或 mcp.json 条目的同名字段），在 `MCP_SCOPE_MODE !== "off"` 时决定是否从 `servers` 删除：

- `shared` → 永不因 scope 删除（它就是基线）。
- `cell` → 仅当声明声明的 `cellId` 等于 `CELL_ID`，或声明的 `ownerEmail` 等于 caller `ownerEmail`（大小写不敏感）时保留；两者都无匹配则 **fail closed**。无 cell 身份（dev/desktop）且声明只带 `cellId` 时不匹配，保持单机私有行不可见（部署需带 `CELL_ID` 或 `ownerEmail`）。
- `tenant` → `required_groups` 与 `userGroups` 相交才保留；`userGroups === null`（无认证）时与既有 `requiredGroups` 语义一致（machine owner 不筛）。`tenant` 但 `required_groups` 为空 → **fail closed**（剔除），由 phase-1 测试钉住。
- 未知值 → 按 `shared` + 告警。

与 `requiredGroups` 的关系：两者是 AND。既有的 `requiredRows` 过滤保留，scope 只是多一层类别判定。

### D4 — 组合 = shared 基线 ∪ 活跃 session 私有并集

非 off 模式下 `writeMcpPatch` 的 keep 集改为：

```
baseline = { mcpScope=shared && 可用 } ∪ PLATFORM_BASELINE_MCP ∪ PACK_BASELINE_MCP
private  = { mcpScope=cell && cell owner 匹配 } ∪ { mcpScope=tenant && required_groups ∩ ownerGroups ≠ ∅ }
           ∩ (当前活跃 session 所引用/所属 preset 的私有集)
compose  = baseline ∪ private
```

- **基线无条件保留**：focus 块在非 off 下不得把 `baseline` 放进 `dropped`；shared 被丢触发断言/告警，视为缺陷。
- **私有按活跃 session 并集**：活跃描述来自 `dsh-bridge.js` 的 `#preparedPresets`（sessionId→presetId）与 live session；启动时以持久化默认 preset 为基础，`setPreset`/`selectPreset` 或新 session 创建时把其私有集并进 patch（增量 add 走 dsh-mcp-client hot-swap；移除可延后到 session 结束/下次重启）。
- **`publicFacing` 收窄**：非 off 下不再从 patch 物理删除内部 face（一份 patch 服务混合 session），改由 D6 的 per-preset 闭世界对 visitor session 拒绝；`off` 下行为不变。
- **身份来源**：`server.js` 已算出的 `CELL_USER_EMAIL`/`ctx.runtimeOwnerEmail`/`ctx.runtimeOwnerGroups`（`server.js` 约 1001–1033）传入组合；不新造身份。

### D5 — 预算在 scope 过滤之后执行，永不裁 shared

`lib/cell-mcp-budget.js` 新增纯函数（例如 `prunePrivateToBudget({ privateNames, priorities, env })`）：

- 计数在 scope 过滤**之后**做，按 distinct `registryName`（复用 `mcpNamesOf`），只数 private（shared 基线豁免）。
- 超 `DEFAULT_MCP_HARD_LIMIT`（30）时按确定性优先级丢私有：有在跑/流式回合的 session 私有 > 当前默认 preset 的私有 > 其他活跃 session 私有 > 非活跃；同档按名字排序。逐个点名并记原因。
- shared **永不**是候选；基线自身超限记告警但不裁。
- 软限 22 只告警，不丢。

### D6 — 闭世界用 per-preset `byPreset.mcpTools` + per-agent guard

- **编码**：非 off 模式下，`packPersonaToolFaces()` 产出的 `byPreset.<presetId>.mcpTools` 对「已挂载、但该 preset 无权」的私有 server 写 `{ "<server>": [] }`。`normalizeMcpTools` 已把空数组归一为空的 Set，`mcpToolGuardReason` 对空 Set 的每个 leaf 都拒绝——即 **deny-all**，无需新函数。对有权 server 仍写其 leaf allowlist（或省略=全量）；shared 基线不写空数组。
- **执行**：`apply()` 在 `off` 下仍 `installMcpToolGuard(ctx)`（逐字节不变）；非 off 下不安装进程全局的 server 面 guard，改在 `setup(agentCtx)`（296）安装一个读取 `readMcpToolFilterFor(presetId)` 的 per-agent guard（复用 `agentCtx.tools.guard` 与 session gate 的形态）。`applyMcpToolRestrict(agentCtx, presetId)` 继续把空数组面落到 roster，使模型根本看不到无权 server 的工具。
- **delegated children**：同一 agent scope 下的 guard 一并覆盖（与既有 session gate 同机制）。
- **正交**：leaf allowlist、register-shadow、`fullSurface` 覆盖、operator face 语义都不变；闭世界只在「server 是否属于本 session」多一层 deny。
- **降级**：guard 安装失败/面不可读 MUST NOT fail-open；按「拒绝非 shared 私有」处理并告警（实现阶段把该路径写入测试）。

### D7 — 卫星边界：cell/tenant 私有不跨租户共享

`isShareableSatellite(name, config)` 增加：`config.mcpScope ∈ {cell, tenant}` 时返回 `false`，即使它在 `SHARED_SATELLITE_SERVERS` 里且无凭据/envRef。理由：一个 cell 可能承载多个 fleet/成员，共享一份卫星进程会让一个租户边界内的私有 server 被另一边界复用；`shared` 才可共享。该谓词被 patch 重写与 host spawn 列表（`mcp.shared.json`）共用，两处必须同时生效（既有注释已强调）。

### D8 — 平台共享收敛与 registry entitlement（后置，registry 侧）

平台共享不进入每 cell 的私有挂载清单；cell 经网关用一个/少数连接访问，携带 per-tenant token 与 groups。registry 把 token 映射到 owner/groups，只返回有权 server/tool。paas 侧只负责发出 URL。连接数收敛的现成手段：把 29/30 个 `/<server>/mcp` 引用改指向 7 个 `/virtual/<face>` 聚合（erp 37、quant 52、info 6、lex-ops 13、sentiment 10、zhengxin 6、zhesi 6）。该批是 registry/引用侧工作，可后置；在此之前 shared 条目仍逐个挂载但**不计预算、不被 focus 裁掉**。

## Rejected alternatives

1. **Per-session patch files（每 session 一份 patch）** — 今天不可行：一个 cell 只有一个 dsh child（`server.js` 持有单个 `dshBridge`），child 在 spawn 时读**一份** `--patch`；逻辑 session 共享该 child 的组合面。要按 session 隔离 patch，只能：(a) 每 session 起一个 dsh child——串行 MCP 初始化 × N、内存/CPU 线性膨胀、破坏 session resume 与 worker 池、且与 `cell-mcp-host` 的「一 cell 一份宿主」方向相反；或 (b) 依赖一个按 session 动态重组 profile 的 runtime API——dsh 0.2.x 没有。因此闭世界必须由 **per-agent guard + per-preset deny-all 面**执行，而不是靠「不是我的 server 就不挂载」。
2. **Naive global union** — 组合无上界，33 > 30 就 `initialize timed out`，整个 cell 不可达；并且并集把所有 session 的私有 server 暴露给全部 agent，正是本变更要修的泄漏。必须有 D5 的硬预算（只裁私有）与 D6 的闭世界。
3. **新加 `scope`/`audience` 列** — 拒绝：`config_json` 已有声明载体，缺省 shared 使存量行零迁移；`audience` 是治理标签，鉴权必须复用 `required_groups`。
4. **组不可见时静默降级为 cell** — 拒绝：把配置错误变成扩大可见范围，属 fail-open；必须拒收/剔除并告警。
5. **把逻辑建在 `auditorFaces` 上** — 拒绝：`server.js` 传了该参数但 `writeMcpPatch` 并未解构它；本变更不依赖该参数（已知缺陷，另行修复）。

## Risks and mitigations

- **off 回归**：以「off 组合快照逐字节相等」为放行判据；新分支全部在 `mode !== "off"` 内。
- **闭世界 fail-open**：guard 安装失败不得退化为无 guard（D6）；测试覆盖。
- **共享基线被误裁**：组合期断言 + 单测「preset 切换后 shared 集合不变」。
- **预算抖动**：确定性优先级、只裁私有、丢弃点名；软限仅告警。
- **卫星共享越界**：`isShareableSatellite` 的两个调用点（patch 与 `mcp.shared.json`）必须同改，测试要同时断言。
- **registry 侧未就绪**：D8 可后置；1–5 的 shared 条目仍按 token 认证，隔离语义已成立，只是连接数未收敛。

## Test strategy

模板：`scripts/test-role-gated-extensions.mjs`（最接近的 scope gate 测试形态）。

- **off byte-identical**：构造含 mcp.json + DB + focus + overlay 的组合，快照输出；缺省/未知开关值同样走 off。
- **baseline never dropped**：非 off 下在 pack persona / custom preset / full mode 间切换，`mcpScope=shared` 集合始终在 patch。
- **private visibility**：`cell` 私有只对本 cell owner 出现；`tenant` 私有只对 `required_groups ∩ ownerGroups` 出现；无交集不出现；非法/缺组声明被剔除。
- **overflow**：私有 31 → 丢 1 个最低优先级私有，shared 一个不少；断言丢弃名字与原因。
- **closed-world**：session A 调 `mcp__<B私有>__x` 被拒且原因可读；调 `mcp__<shared>__x` 正常；per-preset 面里无权 server 的工具不出现在 roster。
- **satellite boundary**：cell/tenant 私有卫星不被共享；shared 卫星仍按原逻辑。
- **rollback**：同 cell 切回 off，组合与启用前逐字节一致。