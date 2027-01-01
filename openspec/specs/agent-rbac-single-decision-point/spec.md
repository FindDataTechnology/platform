# agent-rbac-single-decision-point Specification

## Purpose

锁定 agent-rbac 故事 `us-rbac-single-decision-point` 的验收口径：agent 调工具、读写目录、调业务 API 时，权限都由唯一裁决点 `evaluate()` 判定，并留下同 schema 的 `decisionRecord()` 决策记录；翻转一处岗位声明只影响被声明的那一类资源（工具面被拒时目录面行为不变）。作为该故事的声明与执行证据口径。

## Requirements

### Requirement: 工具/目录/业务动作共用一处裁决点

工具调用（`createMcpRbacAdapter` → `evaluateToolCall` → `evaluate`）、目录读写（`evaluateDirAccess` / `createAcpChatRbac` → `evaluate`）、业务动作（`createFacetAuthzClient` → `POST /api/rbac/authorize` → `evaluate`）的权限判定 MUST 全部由 `lib/rbac-decision.js` 的唯一纯函数裁决点 `evaluate()` 给出：deny 优先、未知动作 fail-closed、不缓存策略。工具资源 MUST 记作 `tool:<server>.<leaf>`，目录资源 MUST 记作 `fs:<abs path>`；不得在工具、目录、业务三面各判各的。

#### Scenario: A1 岗位声明工具 T 与目录 D → 两类放行，未声明岗位被拒
- **GIVEN** 岗位声明 `tool:legal-mcp.search` 的 `call` allow 策略与目录 D 的 `rw` 目录策略（团队与岗位两层均已声明），另一岗位未声明任何工具策略
- **WHEN** 该岗位调工具 T 并写目录 D，另一岗位调工具 T，业务动作经 `POST /api/rbac/authorize` 裁决
- **THEN** 该岗位调 T 放行（`allowed=true`、`verdict=allow`）、真写 D 放行落盘；另一岗位调 T 被拒（`allowed=false`、`verdict=default-deny`）；业务动作虽未声明被拒但同面留痕

### Requirement: 同一决策记录 schema 与同一记录面

每条判定 MUST 经唯一构造器 `decisionRecord()` 产出且 key 集完全一致：`at`、`principalKind`、`principalId`、`teamId`、`action`、`resource`、`verdict`、`decision`、`enforced`、`policyId`、`mode`、`reason`、`channel`、`requestId`；其中 `principal`（`principalKind` + `principalId`）、`action`、`resource`、`verdict`、`reason` MUST 非空。`POST /api/rbac/dir-check` 与 `POST /api/rbac/toolface`（带 `tool`）的判定 MUST 落同一 `rbac_decisions` 记录面，`GET /api/rbac/decisions` 同一响应 MUST 可读出工具与目录两类判定；`channel` 区分来源。

#### Scenario: A1 的工具/目录/业务判定出现在同一记录面且 schema 相同
- **GIVEN** 同一 `rbac_decisions` 记录面已接收工具调用（`channel=mcp`）、目录写入（`channel=acp-fs`）与业务动作（`channel=business-api:erp-ledger`）三类判定
- **WHEN** 读取 `GET /api/rbac/decisions` 同一响应
- **THEN** 4 条判定全部读出，每条 key 集与 `decisionRecord()` 完全一致，均含非空 `principal`（`principalKind=agent` + `principalId`）、`action`、`resource`（`tool:legal-mcp.search` 或 `fs:<abs path>`）、`verdict`、`reason`

### Requirement: 翻转岗位声明只影响被声明的那一类

从岗位声明中移除工具 T 的授权（软撤销岗位工具策略，保留团队工具策略与岗位目录声明）后，同一岗位再次调用 T MUST 被拒：`allowed=false`、`verdict=deny`，且 `reason` MUST 点名「岗位声明收窄」（未覆盖该调用）；同时目录面行为 MUST 不变——同一岗位对目录 D 的真实写入仍 MUST 放行落盘。翻转一处声明 MUST NOT 牵连另一类资源；两条判定 MUST 以相同 schema 落在同一决策记录面。

#### Scenario: A2 移除岗位工具 T 声明 → 同岗位再调 T 被拒，目录面行为不变
- **GIVEN** 岗位声明了工具 T 与目录 D（另有团队层工具授权）；随后仅撤销岗位工具策略 `role-tool`
- **WHEN** 同一岗位再次调工具 T 并再次真写目录 D
- **THEN** 调 T 被拒（`allowed=false`、`verdict=deny`，`reason` 指向岗位声明收窄/未覆盖）；写 D 仍放行且文件落盘；两条判定同 schema 同记录面（`rows=2`、`schema=EQUAL`），且 `role-dir` / `team-tool` 未被撤销（证明拒绝来自岗位声明收窄而非团队授权消失）

### Requirement: 自包含单测作为场景判据

`test/rbac-single-decision-point.test.mjs` SHALL 以 `node --test` 直接执行并覆盖 A1/A2（`evaluate`/`evaluateDirAccess` 的 allow/deny 与记录同 schema、`evaluateToolCall` 装包组门与工具面拒绝同 schema、`createAcpChatRbac` 目录裁决记录与 context 条件透传、MCP 与目录落同一 store 同 schema、真 Express loopback 的 `POST /api/rbac/dir-check` 与 `POST /api/rbac/toolface` 同记录面与 `requestId` 回传），不依赖外部数据库/服务，作为 `acceptance.yaml` 两条 `command-succeeds` 声明的判据命令。

#### Scenario: 自包含判据命令通过
- **WHEN** 运行 `node --test test/rbac-single-decision-point.test.mjs`
- **THEN** `tests 6 / pass 6 / fail 0 / skipped 0`，任一断言不成立时非零退出

### Requirement: 真 PostgreSQL 探针可复跑并在缺配置时报红

`scripts/test-rbac-single-decision-point.mjs` SHALL 支持 `--story us-rbac-single-decision-point --scenario A1|A2` 与 `--all`：在真 PostgreSQL 独立临时 schema（跑完 DROP）上起真 `registerRbacRoutes` + `createRbacStore` + 真 Express loopback，用真 MCP adapter、真 ACP 子进程写盘与真 `createFacetAuthzClient` 执行 A1/A2，并从 `GET /api/rbac/decisions` 同一响应校验判定与同 schema。PG 连接串取 `FACET_PG_URI` 或 `TIDE_PG_*`；缺配置 MUST 具名 `FAIL` 且非零退出（退出码 1），不得静默放绿。

#### Scenario: 真 PG 探针输出 PASS A1/A2
- **WHEN** 在有 PostgreSQL 的环境运行 `node scripts/test-rbac-single-decision-point.mjs --story us-rbac-single-decision-point --scenario A1`（及 A2、或 `--all`）
- **THEN** 输出 `us-rbac-single-decision-point A1 PASS ... rows=4 schema=EQUAL` 与 `us-rbac-single-decision-point A2 PASS ... rows=2 schema=EQUAL`，退出码 0；任一断言不成立或缺少 PG 配置时带具名 `FAIL` 非零退出。