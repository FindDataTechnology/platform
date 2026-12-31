# agent-rbac-role-inheritance Specification

## Purpose

锁定 agent-rbac 故事 `us-rbac-role-inheritance` 的验收口径：团队授权由岗位缺省继承，岗位自己的声明只能收窄、不能超出团队范围——运行期岗位 allow 声明构成只收窄允许清单并对团队当前授权做覆盖兜底（越界即拒，绝不放大团队权限），保存期对拍岗位声明 ⊆ 团队授权并逐条点名拒收越界条目（不静默截断）；作为该故事的声明与执行证据口径。

## Requirements

### Requirement: 岗位缺省继承团队授权，岗位声明只收窄允许面

岗位没有自己的 allow 声明时，团队授权 MUST 直接被该岗位的 Agent 继承（团队策略 principal `{kind:"team", id:teamId}` 覆盖同 `teamId` 的 agent）。岗位一旦有 allow 声明（principal `{kind:"role", id:"<teamId>:<roleId>"}` 匹配该岗位），这些声明 MUST 构成一张「只收窄」的允许清单：`evaluate()` 对未被岗位声明覆盖的 `action × resource` MUST 返回 `verdict=deny`、`decision=false`、`enforced=true`，`reason` MUST 点名「岗位声明收窄」；岗位声明的 `deny` 只收窄被点名条目，MUST NOT 清空继承面。岗位声明全部撤销（`DELETE /api/rbac/policies/:id` 软撤销）后，`evaluate()` MUST 回到团队继承语义（同一操作恢复放行）。同名岗位的声明 MUST 带团队前缀，MUST NOT 覆盖其他团队的同名岗位。

#### Scenario: A1 岗位声明收窄继承面；删除声明后恢复团队继承（负例对照）
- **GIVEN** 团队 `legal` 授权含工具 A（`tool:team-a` call）、目录 D（`fs:/team/d/*` read/update），以及岗位甲的候选范围工具 B（`tool:team-b` call）、目录 E（`fs:/team/e/*` read/update）；岗位甲初始没有任何岗位声明
- **WHEN** 读取岗位甲的裁决（应继承团队放行 A/D），随后保存岗位甲只声明工具 B 与目录 E 的策略，再调 A / 写 D / 调 B / 写 E，最后删除岗位甲的两条声明并重调 A / 写 D
- **THEN** 未声明时调 A、写 D 放行（团队继承）；保存 B/E 声明后调 A、写 D 被拒（`decision=false`、`verdict=deny`，`reason` 匹配「岗位声明收窄」），调 B、写 E 放行；删除两条声明后调 A、写 D 恢复放行（继承恢复的负例对照）

### Requirement: 岗位声明不得越出团队当前授权（运行期兜底）

即便岗位 allow 声明已存在于策略集合（历史行、绕过保存面直写、或团队后续撤销/收窄），当该 Agent 带 `teamId` 时，`evaluate()` MUST 要求命中的岗位声明同时被团队当前生效的 allow 策略覆盖（含 `conditions` 求值于同一 `context`）；未被团队授权覆盖的 MUST 返回 `verdict=deny`、`decision=false`，`reason` MUST 点名「岗位声明越界」并给出未被覆盖的 `action`/`resource` 与团队 id。团队条件未满足（如 `args.env` 不匹配）时岗位声明 MUST NOT 越过团队条件放行；团队授权整体撤销后岗位声明 MUST NOT 独立放行。由此杜绝「岗位声明悄悄放大团队权限」。

#### Scenario: 越界岗位声明在运行期仍被拒，绝不放大团队权限
- **GIVEN** 团队 `legal` 只授权工具 A/B/C（`tool:team-c`）而未授权 `tool:team-z`；策略集合中存在一条绕过保存面写入的岗位声明 `tool:team-z` allow，另有一组团队条件授权（`args.env=prod` 才放行 `tool:team-b`）
- **WHEN** 岗位乙的 Agent 调 `tool:team-z`、调团队已授权的 `tool:team-c`、在 `args.env=staging` 与 `args.env=prod` 下分别调 `tool:team-b`，以及团队授权被移除后再调 `tool:team-z`
- **THEN** 调 `tool:team-z` 被拒且 `reason` 匹配「岗位声明越界」与「团队 legal 的授权未覆盖 call tool:team-z」；岗位声明只写 Z 时调团队已授权的 C 仍被拒（`reason` 匹配「岗位声明收窄」）；`staging` 下调 B 被拒（「岗位声明越界」），`prod` 下放行；移除团队授权后调 Z 仍被拒（「岗位声明越界」）

### Requirement: 保存期强制岗位声明的团队归属并规范化

`POST /api/rbac/policies` 收到 `principal.kind=role` 的声明时 MUST 先规范化团队归属：`principal.id` 须能解析出 `roleId`（否则 `400 ROLE_PRINCIPAL_INVALID`）；`principal.id` 的团队前缀与请求体 `teamId` 矛盾 MUST 返回 `400 ROLE_TEAM_MISMATCH`；既无团队前缀又无 `teamId` 的裸岗位 id MUST 返回 `400 ROLE_TEAM_REQUIRED`（防跨团队匹配放大）；裸 `<roleId>` 配 `teamId` MUST 归一化为 `<teamId>:<roleId>` 后再交保存期对拍。

#### Scenario: 岗位声明必须带团队约束且与请求体一致
- **GIVEN** 团队 `legal` 已授权 `tool:team-a`（call）
- **WHEN** 依次提交无团队前缀且无 `teamId` 的裸岗位 id 声明、`principal.id=legal:yi` 但 `teamId=finance` 的声明、以及裸 `yi` 配 `teamId=legal` 的声明
- **THEN** 裸 id 无 `teamId` 返回 `400 ROLE_TEAM_REQUIRED` 且不落库；团队前缀与 `teamId` 矛盾返回 `400 ROLE_TEAM_MISMATCH`；裸 id 配 `teamId=legal` 归一化为 `{kind:"role", id:"legal:yi"}` 后保存成功（`201`）

### Requirement: 保存期对拍岗位声明 ⊆ 团队授权，越界逐条点名拒收且不静默截断

`validateRoleDeclaration()` MUST 对拍岗位声明的每个 action 是否被团队 allow 授权覆盖（`resourceCovers` 子集语义：团队 `*` 覆盖任何；岗位声明 `*` 只有团队也授 `*` 才在界内；团队精确授权不覆盖更宽前缀声明；团队无授权时岗位声明无从收窄亦拒）。越界 MUST 返回 `400 ROLE_OUT_OF_TEAM_SCOPE`，`error` 点名 `超出团队 <teamId> 的授权范围` 并列出越界条目，`violations` 逐条给出 `{action, resource, reason}`；被拒声明 MUST NOT 落库、MUST NOT 静默截断后保存。`GET /api/rbac/role-scope` MUST 同口径回报 `declarations` 与 `outOfScope`。

#### Scenario: A2 岗位乙声明团队授权之外的工具 C → 保存被拒并指明超出条目
- **GIVEN** 团队 `legal` 授权含 `tool:team-a`、`tool:team-b`（call）与 `fs:/team/d/*`、`fs:/team/e/*`（read/update），不含工具 C（测试以 `tool:team-z` 代表团队授权之外的工具）
- **WHEN** 提交岗位乙声明 `tool:team-z`；再提交资源在界内但动作越界的 `fs:/team/d/*` read+delete、通配资源 `*`、以及无团队约束的裸岗位 id 声明；随后查看策略读面与 `role-scope`
- **THEN** 越界声明返回 `400 ROLE_OUT_OF_TEAM_SCOPE`，`error` 点名 `call tool:team-z` 与团队 `legal`、`violations` 恰为 `[{action:"call", resource:"tool:team-z"}]`，该策略不在 `GET /api/rbac/policies?includeRevoked=1` 结果中（不落库、不静默截断）；动作越界只点名 `delete fs:/team/d/*`；通配 `*` 同样 400；裸岗位 id 返回 `400 ROLE_TEAM_REQUIRED` 且不落库；`role-scope` 的 `outOfScope` 同口径点名越界条目

### Requirement: 自包含单测作为场景判据

`test/rbac-role-inheritance.test.mjs` SHALL 以 `node --test` 直接执行并覆盖 A1/A2：`evaluate()` 的团队继承/岗位声明收窄/删除恢复、运行期越界兜底与条件团队授权、`resourceCovers` 子集语义、`validateRoleDeclaration`/`roleScopeReport` 的越界点名，以及经 `registerRbacRoutes` 的保存/删除路由与裁决联动（含 `400 ROLE_OUT_OF_TEAM_SCOPE`/`ROLE_TEAM_REQUIRED`/`ROLE_TEAM_MISMATCH` 与不落库、裸 id 归一化）；不依赖外部数据库/服务，作为 `acceptance.yaml` 两条 `command-succeeds` 声明的判据命令。

#### Scenario: 自包含判据命令通过
- **WHEN** 运行 `node --test test/rbac-role-inheritance.test.mjs`
- **THEN** `tests 8 / pass 8 / fail 0 / skipped 0`，任一断言不成立时非零退出

### Requirement: 真 PostgreSQL 探针可复跑并在缺配置时报红

`scripts/test-rbac-role-inheritance.mjs` SHALL 支持 `--story us-rbac-role-inheritance --scenario A1|A2` 与 `--all`：在真 PostgreSQL 独立临时 schema（跑完 DROP）上起真 `createRbacStore` + `registerRbacRoutes` + 真 Express loopback HTTP 执行 A1/A2（细节见场景）。PG 连接串按 `FACET_PG_URI`/`FACET_PG_URL`/`PLATFORM_PG_URI`/`RBAC_ROLE_INHERITANCE_PG_URI` → `TIDE_PG_*` 解析；缺配置 MUST 具名 `BLOCKED(needs-environment)` 且退出码 2，断言失败 MUST 具名 `FAIL` 且退出码 1，不得静默放绿。

#### Scenario: 真 PG 探针输出 PASS A1/A2
- **GIVEN** 本机 PostgreSQL（`FACET_PG_URI` 或 `TIDE_PG_*`）与 `express`/`pg` 依赖可用
- **WHEN** 运行 `node scripts/test-rbac-role-inheritance.mjs --story us-rbac-role-inheritance --scenario A1`（及 A2、或 `--all`）
- **THEN** 探针真走 HTTP 保存团队授权与岗位甲声明、经 `POST /api/rbac/authorize` 与 `POST /api/rbac/dir-check` 验证继承 → 收窄 → 删声明恢复并核对 `GET /api/rbac/decisions` 与 `GET /api/rbac/role-scope`；A2 真走 HTTP 验证越界工具/动作/通配 `*`/裸岗位 id 均被拒且不落库，并直写越界行验证运行期仍拒；输出 `PASS us-rbac-role-inheritance A1 — 团队继承允许 → 岗位声明 B/E 收窄（A/D 拒）→ 删除声明恢复（A/D 放行）`、`PASS us-rbac-role-inheritance A2 — 越界条目 400 点名拒收（工具/动作/通配/裸 id）→ 无越界行落库 → 运行期越界声明仍拒` 与末行 `RBAC_ROLE_INHERITANCE pass`，退出码 0；缺少 PG 配置时带具名 `BLOCKED(needs-environment)` 非零退出
