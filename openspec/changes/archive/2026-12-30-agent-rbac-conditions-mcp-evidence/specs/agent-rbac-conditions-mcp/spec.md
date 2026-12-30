# Delta for agent-rbac-conditions-mcp

## Purpose

补齐 agent-rbac 故事 `us-rbac-conditions-mcp` 的验收证据载体：锁定「条件策略（属性/参数级）在统一裁决点求值、所有执行面带上下文走同一颗裁决点、MCP 只投影工具面并在转发前强制裁决、未识别主体/策略读面异常一律 fail-closed」的声明口径，并声明自包含判据与真 PostgreSQL/MCP 探针的复跑要求。

## ADDED Requirements

### Requirement: 条件策略在统一裁决点按上下文求值且 fail-closed

带 `conditions` 的 allow/deny 策略 MUST 由 `lib/rbac-decision.js` 的唯一纯函数裁决点 `evaluate()` 按调用上下文求值：`args.*` 等属性/参数级条件（如 `args.amount <= 1000`、`env.tenant == "acme"`）满足时 allow 命中并放行，不满足或缺上下文时 allow 不命中并按默认档（`default-deny`）拒绝；条件非法（未知运算符/非法字段路径/非法值/嵌套过深）或 deny 条件无法求值时 MUST fail-closed（allow 不命中、deny 按命中）；保存面 `POST /api/rbac/policies` 对非法条件 MUST 直接返回 400 且不得落库。`validateConditions` / `validatePolicy` 是保存面与声明面的同一把校验尺。

#### Scenario: A1 条件 allow 满足/不满足/缺上下文与非法条件 400
- **GIVEN** 一条带条件 `args.amount <= 1000` 的 agent allow 策略
- **WHEN** 同一主体分别以 `amount=300`、`amount=3000` 与不传上下文（无 body/args）调用 Facet 写路由与 `POST /api/rbac/authorize`，并向 `POST /api/rbac/policies` 提交非法条件
- **THEN** 满足时放行（200 / `decision=true`、`verdict=allow`）；不满足时被拒（403 `RBAC_DENIED` / `verdict=default-deny`）；缺上下文时 allow 不命中并按默认档拒绝；非法条件保存面返回 400 `INVALID_POLICY` 且不落库；脏/非法 deny 条件按命中 fail-closed

### Requirement: MCP 共享卫星 host 只投影授权工具面并在转发前裁决

MCP 共享卫星 host（`server/mcp-satellite-host.js`）MUST 注入统一 RBAC adapter（`lib/rbac-mcp-adapter.js` 的 `createMcpRbacAdapter`）：成员携带可信身份头调用时，`tools/list` MUST 只投影授权工具面（条件 allow 仍列出以便按调用参数裁决，无条件 deny 与未授权工具隐藏；无身份或策略读面异常返回空工具面）；`tools/call` MUST 在转发到卫星业务路由前裁决，只有 `allowed=true` 才转发；超条件参数、未授权工具、无身份请求、策略读面异常 MUST 返回 `RBAC_DENIED` 或 fail-closed；每次判定 MUST 落决策记录且 `channel=mcp`。

#### Scenario: A2 MCP tools/list 投影与 tools/call 前强制裁决
- **GIVEN** 共享 MCP satellite host 注入统一 RBAC adapter，成员携带可信身份头，策略包含无条件 allow、条件 allow（`args.amount <= 1000`）、无条件 deny 与未授权工具
- **WHEN** 成员调用 `tools/list` 与 `tools/call`（满足/超条件参数、未授权工具、无身份请求、策略读面抛错）
- **THEN** `tools/list` 只列出授权工具（超条件 allow 工具保留、无条件 deny/未授权隐藏），无身份或策略异常返回空工具面；`tools/call` 仅在满足全部条件时转发到卫星业务路由，超条件/未授权/无身份/策略异常均返回 `RBAC_DENIED` 且不转发；所有判定记录 `channel=mcp`

### Requirement: 建队模板条件编译到成员 rbac 并在团队授权与本地 facet 面一致裁决

建队模板四层权限项（成员 `rbac`、团队 `userPreferences`、`teamGrants`、岗位声明）MUST 可携带 `conditions`；`compileTeamRbac` 做四层交集时 MUST 保留条件（同资源多条 allow 条件取 `both` 交集、冲突条件按 fail-closed 处理），编译结果 MUST 落到成员 `rbac.permissions`。团队 `POST /api/fleets/:fleetId/members/:memberId/rbac/authorize` MUST 接受 `args` 与 `context` 并按条件裁决（200 allow / 403 `RBAC_DENIED` `default-deny`）；成员 rbac 撤销（`DELETE .../rbac`）后下一请求 MUST 立即被拒；本地 facet 条件策略创建/授权/撤销 MUST 与 platform 团队面给出同一裁决口径（200 allow / 403 default-deny）。

#### Scenario: A3 模板条件交集保留、团队 authorize 带 args 裁决与撤销即拒
- **GIVEN** 建队模板四层权限项带 `conditions`（如 `args.amount` 上限与 `env.tenant`），编译后成员 `rbac.permissions` 保留条件；本地 facet 通过 `POST /api/rbac/policies` 创建条件 allow 策略
- **WHEN** 经团队 `rbac/authorize` 带 args/context 调用、经本地 facet 写路由与 `/api/rbac/authorize` 带/不带上下文调用，并分别撤销成员权限与 facet 策略后再次请求
- **THEN** 满足上下文均 200 allow；超限、错误租户、缺上下文均 403 `default-deny`；撤销后下一请求即拒（403 default-deny）；platform 与 facet 实测结果一致

### Requirement: Runner 侧共享 MCP satellite host 注入远端 RBAC adapter 且可回滚

Runner pod 上的共享 MCP satellite host MUST 注入远端 RBAC adapter（`agent-runner/fleet-bridge.js` + `lib/rbac-runner-bridge.js`）：`tools/call` 携带 turn_token（或 ACP 岗位头）时 MUST 经 runner bearer 送回平台 `POST /api/runner-fleet/rbac/authorize`，按 `fleet_members.rbac`（含 conditions）编译策略裁决并落 `fleet_rbac_decisions`；无身份、条件不满足或远端裁决异常 MUST fail-closed，被拒请求 MUST NOT 转发到业务路由；`tools/list` 无身份时 MUST 仅做工具面投影、不隐藏工具（仅投影不裁决）；`RUNNER_FLEET_RBAC=0` MUST 能关闭 RBAC 适配器注入以回滚旧行为。

#### Scenario: A4 Runner 远端裁决送达平台、条件生效、失败关闭与回滚
- **GIVEN** Runner 侧共享 MCP satellite host 注入远端 RBAC adapter，平台 `/api/runner-fleet/rbac/authorize` 按 `fleet_members.rbac` 编译含 conditions 的策略
- **WHEN** 成员以 turn_token 调用 `tools/call`（满足/超条件）、无身份调用、远端裁决异常、`tools/list` 无身份调用，以及 `RUNNER_FLEET_RBAC=0`
- **THEN** 允许调用经 runner bearer 送回平台裁决并落 `fleet_rbac_decisions` 后转发；超条件/无身份/远端异常均 `RBAC_DENIED` 且不转发到业务路由；无身份 `tools/list` 仅投影工具面；`RUNNER_FLEET_RBAC=0` 关闭远端 RBAC 注入可回滚

### Requirement: 自包含单测作为场景判据且真 PostgreSQL 探针可复跑

四条场景 MUST 同时具备两层可复跑判据：自包含 `node --test` 用例（不依赖外部数据库/线上服务）作为 `acceptance.yaml` 的 `command-succeeds` 判据命令；真 PostgreSQL + 真 Express/团队路由 + 真 MCP 卫星 host 的探针 `scripts/test-rbac-conditions-mcp.mjs --story us-rbac-conditions-mcp --scenario A1|A2|A3|A4` / `--all` 作为端到端复跑依据。探针缺 `FACET_PG_URI`（或 `TIDE_PG_*`）MUST 具名 `FAIL` 非零退出，不得静默放绿。

#### Scenario: 自包含判据与真 PG 探针分别通过
- **WHEN** 分别运行 `acceptance.yaml` 中各场景 `target` 命令与 `FACET_PG_URI=... node scripts/test-rbac-conditions-mcp.mjs --all`
- **THEN** 自包含用例 `pass / fail 0 / skipped 0` 退出码 0；真 PG 探针输出 `RBAC_CONDITIONS_MCP pass (4/4)` 退出码 0；缺少 PG 配置时探针具名 FAIL 非零退出
