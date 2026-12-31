# rbac-business-contracts Specification

## Purpose

锁定 RBAC 业务接入四类契约：传统业务 API 动作级统一裁决与跨系统留痕、22 份领域服务清单真实业务角色、AI 生成 CRUD 内嵌统一裁决、ERP 四业务角色越面隔离与本地栈验收口径。

## Requirements

### Requirement: 传统业务 API 动作级统一裁决与跨系统留痕
`businessApiGate` 与 `decideBusinessAction` SHALL 为业务动作生成 `api:<service>/<action>` 资源并调用统一裁决；只读凭据读取 `query_balance` 必须返回业务数据并记录含 principal/action/resource 的 allow；同一凭据调用 `post_journal` 必须返回 403 `RBAC_DENIED`、账簿数据保持不变，且 deny 可按 principal 在统一决策记录中查到；跨进程客户端必须向 Facet `/api/rbac/authorize` 以 `defaultEffect: "deny"` fail-closed。

#### Scenario: 只读凭据读放行与写拒绝
- **GIVEN** 已配置 `lib/rbac-business-api.js` 与 `test/rbac-business-api.test.mjs` 的演示租户只读 agent 主体
- **WHEN** 运行 `node --test test/rbac-business-api.test.mjs`
- **THEN** 读动作 200 返回余额并记 allow；写动作 403 `RBAC_DENIED`、账簿 JSON 深比较不变、deny 可按 principal 查到；无主体 401 不进入 handler；客户端请求 `POST /api/rbac/authorize` 带 `defaultEffect: "deny"`

### Requirement: 全领域服务清单真实业务角色契约
`rbac/services/*.json` 的 22 份服务清单 SHALL 全部通过 `validateServiceManifest`；除 `facet-host` 外每份服务至少包含 2 个非泛化业务角色，角色非空、非 `*`、含读写动作，并保留 `viewer/admin` 基线；关键领域业务角色必须有实际权限切分，且每个业务角色生成的策略模板 MUST 通过 `validatePolicy`。

#### Scenario: 22 份清单业务角色契约复跑
- **GIVEN** 仓库内 `rbac/services/*.json` 与 `test/rbac-business-roles.test.mjs`
- **WHEN** 运行 `node --test test/rbac-business-roles.test.mjs`
- **THEN** 3 项契约测试全部通过：22 份清单校验通过、关键领域角色切分有效、全部业务角色策略模板通过 `validatePolicy`

### Requirement: AI 生成 CRUD 内嵌统一裁决
`generateCrudRouterSource` 生成的 CRUD 路由 SHALL 让 list/create/modify/delete 全部经 `evaluate()` 统一裁决并强制使用当前主体作为 owner；读/改他人行必须 403 `RBAC_OWNER_DENIED`、未授权 agent 写操作必须 403 `RBAC_DENIED` 且行数不变；生成物 MUST NOT 自带 `roleTable/role_permissions` 等独立角色表；决策日志 MUST 可按 `crud:<name>` 资源名过滤出对应条目。

#### Scenario: 生成 CRUD 三态授权与源码审查
- **GIVEN** `test/rbac-crud-gen.test.mjs` 中的含 owner 字段与四动作规格
- **WHEN** 运行 `node --test test/rbac-crud-gen.test.mjs`
- **THEN** 2 项测试通过：user 读写自己的行通过、读他人行 403、agent 未获写授权 403 且行数不变；源码仅以 `evaluate()` 为鉴权出口且无独立角色表

### Requirement: ERP 真实业务角色按面收窄与本地栈契约
`rbac/services/erp.json` SHALL 保持 enforce 清单 154 条动作与 7 个角色，其中 `sales/procurement/warehouse/finance` 按业务面授权；`scripts/rbac-local-stack.mjs` 的 `verifyErpRoles()` SHALL 覆盖六项业务角色检查（sales/finance/warehouse/procurement 面内 allow 或越面 deny）；`rbac-onboarding check --service erp` SHALL 返回 `actions=154 errors=0 warnings=0`。

#### Scenario: ERP 业务角色清单与六项隔离契约
- **GIVEN** `rbac/services/erp.json`、`scripts/rbac-local-stack.mjs` 与 `test/rbac-local-stack.test.mjs`
- **WHEN** 运行 `node --test test/rbac-local-stack.test.mjs && node scripts/rbac-onboarding.mjs check --service erp`
- **THEN** 契约测试 5/5 pass，确认 ERP 四业务角色按面隔离且 `verifyErpRoles()` 六项检查齐全；onboarding 输出 `RBAC_ONBOARDING_CHECK OK services=1 actions=154 errors=0 warnings=0`
