# cell-mcp-scoped-isolation Specification

## Purpose
TBD - created by archiving change cell-mcp-scoped-isolation. Update Purpose after archive.

## Requirements

### Requirement: MCP declarations carry `mcpScope` with three classes

每条 MCP 声明 SHALL 可携带 `mcpScope ∈ {shared, cell, tenant}`（`extension_configs.config_json`）。缺省或缺列 SHALL 为 `shared`，使存量行零迁移、按平台共享处理。`tenant` 的成员资格 SHALL 复用 `required_groups`，MUST NOT 使用 registry 的 `audience`（治理标签，不是鉴权事实）。

#### Scenario: absent scope is shared

- **WHEN** 一条存量 MCP 声明没有 `mcpScope`
- **THEN** 它被当作 `shared` 平台基线，不触发迁移或数据重写

#### Scenario: cell-private declaration

- **WHEN** 一条声明携带 `mcpScope: "cell"`，其 `cellId`（对 `CELL_ID`）或 `ownerEmail`（对调用方 owner）匹配当前 cell
- **THEN** 它只进入该 cell 的组合集，不进入其他 cell
- **AND** 二者都无匹配时该行 fail closed（不可见）

#### Scenario: tenant-private requires group membership

- **WHEN** 一条声明携带 `mcpScope: "tenant"` 且 `required_groups: ["finance"]`，而请求方 groups 不含 `finance`
- **THEN** 该 server 不出现在该请求方的组合集
- **AND** 当请求方获得 `finance` 后，下一次组合 SHALL 包含它

### Requirement: Invalid or incomplete scope declarations fail safe

非法 `mcpScope` SHALL 告警并按 `shared` 处理。`mcpScope: "tenant"` 但 `required_groups` 为空 SHALL 在非 off 模式下从组合剔除并给出结构化告警，MUST NOT 静默放宽为 `cell` 或 `shared`。

#### Scenario: unknown scope does not widen visibility

- **WHEN** 一条声明携带未知的 `mcpScope`（如 `"group"`）
- **THEN** 系统告警并按 `shared` 处理，不把它当作 `cell` 或 `tenant` 放行到更宽的可见范围

#### Scenario: tenant without groups is refused

- **WHEN** 一条声明携带 `mcpScope: "tenant"` 但没有 `required_groups`
- **THEN** 该声明在非 off 模式下被剔除并给出点名字段的结构化原因
- **AND** 它不会被当作 `cell` 或 `shared` 放行

### Requirement: `MCP_SCOPE_MODE` gates all scoped behavior and defaults to off

平台 SHALL 提供 `MCP_SCOPE_MODE ∈ {off, cell, tenant}` 开关，读取位置与 `fullModeToolScopeEnabled` 同处。缺失、`off` 或任何未知取值 SHALL 解析为 `off`。`off` 模式下本能力的全部新路径 MUST 是 no-op，MCP 组合结果 MUST 与引入本能力前逐字节相同；`cell` 与 `tenant` SHALL 逐 cell 启用，回滚 SHALL 只需改回 `off` 并重启。

#### Scenario: off composition is byte-identical

- **WHEN** 一个含 mcp.json 层、DB 行、focus 与 overlay 的 cell 在 `MCP_SCOPE_MODE` 缺失或为 `off` 时组合
- **THEN** 产出的 patch 与引入本能力前逐字节相同，且 scope 过滤不执行

#### Scenario: unknown flag stays off

- **WHEN** `MCP_SCOPE_MODE` 被设成任意未知值
- **THEN** 平台按 `off` 组合，不启用任何 scoped 行为

#### Scenario: rollback by flag

- **WHEN** 一个已启用 `cell`/`tenant` 的 cell 把开关改回 `off` 并重启
- **THEN** 该 cell 恢复启用前的组合结果，无需回滚数据或重装

### Requirement: Scope filtering is a sibling of the existing required-groups filter

非 off 模式下，MCP 组合 SHALL 在既有 `requiredGroups` 过滤旁应用 `mcpScope` 谓词，两者取 AND：`shared` MUST NOT 因 scope 被删除；`cell` SHALL 仅在本 cell owner 身份下保留；`tenant` SHALL 要求 `required_groups` 与请求方 groups 相交。无认证身份（`userGroups === null`）时 SHALL 按既有 `requiredGroups` 语义不筛（单机 owner）。scope 被排除的行 MUST NOT 被后续 overlay 复活。

#### Scenario: shared survives scope filtering

- **WHEN** 非 off 模式下组合遇到一条 `mcpScope: "shared"` 的声明
- **THEN** 它保留在组合结果中，与请求方的 cell/组无关

#### Scenario: cell-private only for the owning cell

- **WHEN** cell A 组合，而一条 `mcpScope: "cell"` 的声明属于 cell B
- **THEN** 该 server 不出现在 cell A 的组合结果

#### Scenario: overlay cannot resurrect a scope-excluded row

- **WHEN** 一条声明被 scope 过滤排除，且该 owner 的 overlay 试图添加同名 server
- **THEN** 该 server 仍不进入组合结果

### Requirement: The connection set is the stable shared baseline plus entitled private servers

非 off 模式下，一个 cell 的 MCP 连接集 SHALL 等于 **shared 平台基线**与**活跃 session 有权使用的 cell/tenant 私有 server 并集**之并。shared 基线 SHALL 稳定：MUST NOT 因 preset focus、park 或 switch 被移除，SHOULD 经网关/face 收敛以减少连接数。cell/tenant 私有 SHALL 按活跃 session 的 preset 并集进入，preset park/switch SHALL 只改写私有集。

#### Scenario: baseline survives every preset switch

- **WHEN** 一个非 off cell 在 pack persona、custom preset 与 full mode 之间切换
- **THEN** 所有 `mcpScope=shared` 基线 server 始终出现在组合结果
- **AND** 只有私有集随选中 preset 变化

#### Scenario: baseline is never dropped by focus

- **WHEN** 某个 pack persona 的 keep 集不包含某 shared 基线 server
- **THEN** 该 server 仍被保留，且不出现在被丢弃名单

#### Scenario: public-facing narrowing does not remove the baseline from the patch

- **WHEN** 非 off 模式下组合一个 public-facing pack 的 session，且同一 child 还服务内部 session
- **THEN** 内部 face 不从 patch 物理删除，而由该 session 的闭世界工具面拒绝

### Requirement: Private servers are budgeted after scope filtering and pruned deterministically; shared is never pruned

非 off 模式的组合期 SHALL 在 scope 过滤**之后**对私有 server 应用每 cell 硬限 30 / 软限 22（复用 `lib/cell-mcp-budget.js` 语义，按 distinct `registryName` 计数）。`shared` 基线 MUST NOT 计入预算，也 MUST NOT 成为裁剪候选。私有超过硬限时 SHALL 按确定性优先级丢弃最低优先级的私有 server 并逐个点名原因；软限只告警。优先级 SHALL 至少区分：有在跑回合的 session 私有 > 当前默认 preset 私有 > 其他活跃 session 私有 > 非活跃；同档按名字排序。

#### Scenario: overflow drops private only

- **WHEN** 非 off cell 的私有声明为 31 个而硬限为 30
- **THEN** 恰好 1 个最低优先级私有 server 被丢弃，其余私有与全部 shared 基线仍在
- **AND** 日志点名被丢 server 与原因

#### Scenario: shared never a pruning candidate

- **WHEN** 私有集触发硬限裁剪
- **THEN** shared 基线集合在裁剪前后完全相同

#### Scenario: soft limit only warns

- **WHEN** 私有数为 23，超过软限 22 但未达硬限 30
- **THEN** 系统记录告警，不丢弃任何 server

#### Scenario: empty private set stays ready

- **WHEN** 一个非 off cell 没有任何私有 server
- **THEN** 组合只含 shared 基线，cell 正常就绪

### Requirement: Each session's tool face is closed-world, encoded per preset and enforced per agent

非 off 模式下，一个 session/preset 的 MCP 工具面 SHALL 是闭世界：该 session 的 agent 只能调用「shared 基线 ∪ 该 session 有权使用的私有 server」上的工具。闭世界 SHALL 编码在既有 per-preset `byPreset.<presetId>.mcpTools` 中——对已挂载但无权的私有 server 写空数组（`normalizeMcpTools` 的 deny-all 语义），并由 per-agent guard 执行；MUST NOT 依赖进程全局的 server 维度 guard。leaf allowlist 的 guard/register-shadow/restrict 语义 SHALL 保持正交，不被放宽。guard 安装失败 MUST NOT fail-open。

#### Scenario: cross-session private server is denied

- **WHEN** session A 的 agent 调用 session B 私有部署的 `mcp__<B>__x`
- **THEN** 调用被拒绝，原因点名该 server 不属于本会话的授权面，会话继续
- **AND** 该 server 的工具不出现在 session A 的 roster

#### Scenario: shared is always callable

- **WHEN** 任一 session 的 agent 调用 shared 基线 server 的工具
- **THEN** 调用不被闭世界拦截（仍受 leaf allowlist 等既有层约束）

#### Scenario: delegated children inherit the same closed world

- **WHEN** 一个 session 的 agent 委派一个 child 并尝试调用非 entitled 的私有 server
- **THEN** 该 child 同样被拒绝

#### Scenario: guard failure does not fail open

- **WHEN** per-agent guard 安装或读取授权面失败
- **THEN** 该 session 不得退化为无 guard 的全量可调用状态；系统按拒绝非 shared 私有处理并记录告警

#### Scenario: off keeps the process-global guard

- **WHEN** `MCP_SCOPE_MODE=off`
- **THEN** 进程全局的 `installMcpToolGuard` 语义与引入本能力前完全一致

### Requirement: Cell- and tenant-scoped satellites never cross a tenant boundary

`isShareableSatellite` SHALL 对 `mcpScope ∈ {cell, tenant}` 的配置返回 false，使其不被每 cell 一份的卫星宿主跨租户共享；`shared` SHALL 维持既有判定。该谓词的两个调用点（patch 重写与 host 的 `mcp.shared.json` spawn 列表）SHALL 同时生效，MUST NOT 出现一处共享、一处不共享的分歧。

#### Scenario: cell-private satellite is not shared

- **WHEN** 一个 `mcpScope: "cell"` 的 stdio 卫星在 `SHARED_SATELLITE_SERVERS` 名单内
- **THEN** 它不被共享宿主复用，每个 cell 各自拉起

#### Scenario: shared satellite keeps sharing

- **WHEN** 一个 `mcpScope=shared` 且无 per-tenant 配置的卫星
- **THEN** 它仍按既有 `isShareableSatellite` 规则共享

### Requirement: Platform-shared MCP is isolated by authentication, not per-cell deployment

平台共享（`shared`）MCP SHALL 经中央网关以 per-tenant/owner token 与 groups 认证访问；tenant 差异由认证结果表达，MUST NOT 要求为每个客户 cell 单独部署。registry SHALL 扩展 owner/group entitlement，只返回调用主体有权的 server/tool。paas 只负责发出 URL；连接数 SHOULD 经既有 `/<server>/mcp` 与 `/virtual/<face>` 聚合收敛。

#### Scenario: two tenants share one platform endpoint

- **WHEN** 两个不同 owner 的 cell 访问同一 shared endpoint
- **THEN** 各自携带自己的 token 与 groups，registry 只返回各自有权的 server/tool
- **AND** 任一方的私有可见性不因另一方存在而改变

#### Scenario: revoked entitlement takes effect on next authentication

- **WHEN** registry 撤销某主体对某 shared server 的 entitlement
- **THEN** 该主体后续访问被 registry 拒绝（401/403 或工具清单不再包含），cell 无需重新部署

#### Scenario: shared is not a private mount

- **WHEN** 一个 `mcpScope=shared` server 被组合
- **THEN** 它不计入每 cell 私有 30 预算，也不被视为该 cell 的私有部署

### Requirement: off 组合的逐字节基线以合入时的 trunk 为准

`MCP_SCOPE_MODE` 缺失、`off` 或未知字面量时，MCP 组合的输出（`mcp.patch.yml` 与 `tool-filter.json`）SHALL 与「本次改动合入前的 trunk」在**同一夹具、同一环境变量钉定**下逐字节一致。基线提交 MUST 明确写在夹具注释里；基线提交早于 trunk 上与该输出相关的合法改动（例如远端条目的 `reconnect` 块、`startupTimeoutMs` 钉定）时，基线 MUST 在合入时的 trunk 上重捕，MUST NOT 沿用旧提交捕获的字节继续充当门。

#### Scenario: 三种关闭输入逐字节相等

- **WHEN** 以 `MCP_SCOPE_MODE` 缺失、`off`、未知字面量（如 `GROUP`）三种输入分别组合包含 `mcp.json` + DB 行 + focus + overlay 的夹具
- **THEN** 两次输出都与基线文件逐字节相等，比对器在一字节被篡改时必然失败

#### Scenario: 基线提交与 trunk 的关系必须可查

- **WHEN** 审阅该门
- **THEN** 夹具注释写明基线是在哪个提交上捕获、为何在该提交捕获，以及 trunk 侧哪些合法改动导致了重捕

### Requirement: per-preset 面损坏只收窄到 shared，不滑向并集

`tool-filter.json` 可解析但某个 preset 的 `mcpTools` 段不可读（非数组、非对象）时，该 preset 的工具面 SHALL 降级为「只放 `scope.shared` 列出的 server」，MUST NOT 落成以 `mcpTools` 键为 server 集的 closed face（那会把 shared 挡掉、把别的 preset 的私有键放进来）。`scope.shared` 不可知时 MUST 全拒；`denyTools` 仍生效；内建工具不受影响。

#### Scenario: 段损坏只放 shared

- **WHEN** 文档含 `scope.shared: ["s-shared","op-base"]`，而 `byPreset.a.mcpTools` 为字符串 `"corrupt"`
- **THEN** `preset a` 调 `s-shared` 的工具放行，调 `priv-b` 的工具给出可读拒绝（closed-world fail-closed），且不会被 `priv-b` 的条目「补成可见」

#### Scenario: 段损坏且 shared 不可知则全拒

- **WHEN** 文档只有 `byPreset.a.mcpTools: "corrupt"`、没有 `scope.shared`
- **THEN** `preset a` 的任何 MCP 调用都被拒，拒绝原因可读，内建工具照常

### Requirement: 私有面裁剪按会话档位确定性取舍

scope 过滤之后的私有 MCP server 超过硬限（30）时，裁剪 SHALL 按确定性档位取舍：在跑/流式回合所用 preset = 3，默认 preset = 2，其他活跃 preset = 1（显式 `presetPriorities` 优先于默认值），同档按名字升序丢弃；被丢条目 MUST 逐条点名并记原因；shared 基线 MUST 永不参与裁剪与计数。

#### Scenario: 档位压过名字序

- **WHEN** 默认 preset 的私有面与另一活跃 preset 的私有面合计超硬限
- **THEN** 先丢档位更低的（其他活跃 preset），同档才按名字序从尾部丢，默认 preset 的私有集优先保留

#### Scenario: 流式会话最高档

- **WHEN** 某个 preset 正被流式/在跑回合使用
- **THEN** 它的私有 server 档位为 3，先于默认 preset 与其他活跃 preset 保留

#### Scenario: shared 不计数不裁剪

- **WHEN** 组合集里 shared 基线条目很多、私有条目也超限
- **THEN** 裁剪只作用于私有条目，shared 条目数量与顺序不变
