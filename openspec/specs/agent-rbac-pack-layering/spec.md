# agent-rbac-pack-layering Specification

## Purpose

锁定 agent-rbac 故事 `us-rbac-pack-layering` 的验收口径：pack/persona 的岗位资源声明与 RBAC 统一裁决取交集（只收窄不放大），且装包组门与既有装包/registry scope 链路仍是独立硬闸、不被新授权层替代。作为该故事的声明与执行证据口径。

## Requirements

### Requirement: 装包组门仍是独立硬闸，新授权层不替代它

pack 安装时 MUST 继续执行既有装包组门：市场条目声明的 `groups`（如 `legal-mcp` 要求 `legal`）必须被安装账号的组集合满足；不满足时 `installPack` MUST 把该 server 记为 `unavailable`、理由点名 `requires group: <groups>`，且 MUST NOT 留下 extension 行。即便 pack `allowTools`、岗位 persona 声明与团队/岗位 RBAC 策略都允许某工具，账号不在所要求的组内时调用裁决仍 MUST 以 `stage=install-group` 拒绝并点名装包组门；账号加入该组后同一安装成功（已装行携带 `requiredGroups`），同一调用放行（负例对照）。

#### Scenario: A1 组门外安装被拦、调用仍拒；入组后同一调用放行
- **GIVEN** 一个岗位声明 `legal` 工具面（pack 的 `mcpServers` 指向 `legal-mcp`、persona `resources` 声明 `legal-mcp` 的工具子集），但安装账号不属于 `legal` 组，市场条目 `legal-mcp` 的组映射为 `["legal"]`
- **WHEN** 账号以组集合 `["staff"]` 安装该 pack 并尝试调用 `legal-mcp.search`（团队授权与岗位声明均已允许），随后把账号加入 `legal` 组再安装并做同一调用
- **THEN** 首次安装报告 `legal-mcp` 为 `unavailable` 且理由匹配 `requires group:\s*legal`、不产生 extension 行；调用裁决 `allowed=false`、`stage=install-group` 且理由点名「装包组门」（去掉组门假设的对照调用 `allowed=true` 证明拒绝来自组门）；入组后安装 `status=installed`、已装行 `requiredGroups=["legal"]`，同一调用 `allowed=true`、`stage=null`

### Requirement: 生效工具面 = 既有声明 ∩ 团队授权 ∩ pack allowTools（只收窄不放大）

岗位生效工具面 SHALL 为 `pack.allowTools`（`mcpServers[].allowTools` 摊平 `server.leaf`，缺省 `server.*`）∩ `persona.tools`（`resources.mcpServers`/`toolkits` × `resources.mcpTools` 经 `effectiveMcpSurface` 摊平）∩ 团队/岗位策略声明工具面的交集。未声明层（null）MUST 不参与约束；空数组/空对象 MUST 视为真实收窄（交集为空）而非未声明放宽；manifest 对象形状与扁平数组 MUST 同尺归一（`normalizeToolPatterns`）。`face.layers` SHALL 逐层可见，生效面内每个工具 MUST 命中每一层；面外调用 MUST 以 `stage=tool-face` 被拒。

#### Scenario: A2 安装后该岗位生效工具面为三层交集，只收窄不放大
- **GIVEN** 一个 pack（`mcpServers: [{registryName:"legal-mcp", allowTools:["search","draft","export","admin"]}]`）与一个岗位 `legal-clerk`（`resources.mcpServers=["legal-mcp"]`、`resources.mcpTools={"legal-mcp":["search","draft","export"]}`），团队策略允许 `tool:legal-mcp.*` 且另授 `tool:hr.directory`，岗位声明策略只允许 `legal-mcp.search` 与 `legal-mcp.draft`
- **WHEN** 该 pack 安装到 workspace（`installPack` 落库）后，调用 `POST /api/rbac/toolface {principal, packId, agentId, tool}` 读取该岗位生效工具面并裁决调用
- **THEN** 回读的已安装 manifest 经 `declaredToolFaceInputs` 推导出 `packAllowTools=["legal-mcp.search","legal-mcp.draft","legal-mcp.export","legal-mcp.admin"]`、`personaTools=["legal-mcp.search","legal-mcp.draft","legal-mcp.export"]`；生效面 `face.tools=["legal-mcp.search","legal-mcp.draft"]`（与团队 ∩ 岗位声明后的 `policies` 层一致），每层都是生效面的超集（不放大）；`legal-mcp.export`（缺 policies 层）、`legal-mcp.admin`（仅 pack 层）、`hr.directory`（仅团队授权）均缺席；面内调用 `allowed=true`、`stage=null`，`legal-mcp.export` 调用 `allowed=false`、`stage=tool-face`；manifest 对象形状的 persona 声明（`{"legal-mcp":["search"]}`）同样只允许 `legal-mcp.search`

### Requirement: 已安装 manifest 推导的两层接入统一裁决接口

`POST /api/rbac/toolface` 带 `packId`（可配 `agentId`）时 MUST 从已安装 pack 的 manifest 推导 `pack.allowTools` 与 `persona.tools`（`declaredToolFaceInputs`）并回显 `installed` 来源；pack 未安装 MUST 返回 `404 PACK_NOT_INSTALLED`，岗位不在包内 MUST 返回 `404 AGENT_NOT_FOUND`，部署未注入已安装读面 MUST 返回 `503 PACK_STORE_UNAVAILABLE`，MUST NOT 静默当成未声明放宽。

#### Scenario: 带 packId 的 toolface 推导与 404/503 不放宽
- **GIVEN** 临时 Express 应用注册 `registerRbacRoutes`，注入可选 `getInstalledPack` 读面；已安装 pack `pack-legal`（version 3）含 `legal-mcp` 的 `allowTools` 与岗位 `clerk` 的 `resources` 声明
- **WHEN** 依次 `POST /api/rbac/toolface`：带 `packId/agentId` 查 `legal-mcp.search` 与 `legal-mcp.export`；查未安装 pack；查包内不存在的岗位；以及在未注入 `getInstalledPack` 的部署上带 `packId` 查询
- **THEN** 首次响应 `installed={packId:"pack-legal",version:3,agentId:"clerk"}`、`face.tools=["legal-mcp.search","legal-mcp.draft"]`、`call.allowed=true`；`export` 调用 `allowed=false`、`stage=tool-face`；未安装 pack 返回 `404 PACK_NOT_INSTALLED`；未知岗位返回 `404 AGENT_NOT_FOUND`；未注入读面返回 `503 PACK_STORE_UNAVAILABLE`

### Requirement: 自包含单测作为场景判据

`test/rbac-pack-layering.test.mjs` SHALL 以 `node --test` 直接执行并覆盖 A1/A2（装包组门拒/入组放行、生效工具面交集只收窄不放大、空声明真实收窄、manifest 对象形状同尺、`declaredToolFaceInputs` 推导、`POST /api/rbac/toolface` 带 `packId` 的推导与 404/503、真 Express loopback），不依赖外部数据库/服务，作为 `acceptance.yaml` 两条 `command-succeeds` 声明的判据命令。

#### Scenario: 自包含判据命令通过
- **WHEN** 运行 `node --test test/rbac-pack-layering.test.mjs`
- **THEN** `tests 6 / pass 6 / fail 0 / skipped 0`，任一断言不成立时非零退出

### Requirement: 真 PostgreSQL 探针可复跑并在缺配置时报红

`scripts/test-rbac-pack-layering.mjs` SHALL 支持 `--story us-rbac-pack-layering --scenario A1|A2` 与 `--all`，在临时 SQLite 上真跑 `validatePackManifest` + `installPack` + `db.getInstalledPack`，在真 PostgreSQL 独立临时 schema（跑完 `DROP SCHEMA ... CASCADE`）上启动真 `createRbacStore` + `registerRbacRoutes` + 真 Express loopback HTTP 执行 A1/A2；PG 连接串取 `FACET_PG_URI`/`FACET_PG_URL`/`PLATFORM_PG_URI` 或本机 `TIDE_PG_HOST/USER/DATABASE/PORT`，缺配置时 MUST 以退出码 2 具名报红（`BLOCKED(needs-environment)`）而非放绿。

#### Scenario: 真 PG 探针输出 PASS A1/A2
- **WHEN** 在有 PostgreSQL 的环境运行 `node scripts/test-rbac-pack-layering.mjs --story us-rbac-pack-layering --scenario A1`（及 A2、或 `--all`）
- **THEN** 输出 `PASS us-rbac-pack-layering A1`、`PASS us-rbac-pack-layering A2` 且末行 `RBAC_PACK_LAYERING pass (2/2)`；任一断言不成立时带具名 `FAIL` 非零退出