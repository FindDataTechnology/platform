---
lane: fix
stories:
  - us-rbac-role-inheritance
---

# Change: agent-rbac-role-inheritance-evidence

## Why

`us-rbac-role-inheritance`（团队授权由岗位继承，岗位只许收窄）的实现与判据已经落地在基线 `fc152f4841`：

- `lib/rbac-roles.js` 提供岗位继承的纯函数校验：`rolePrincipalId` / `parseRolePrincipalId`（岗位 id 规范为 `<teamId>:<roleId>`，同名岗位不跨团队串味）、`teamGrantsFor`、`resourceCovers`（子集语义：团队 `*` 覆盖任何；岗位声明 `*` 只有团队也授 `*` 才在界内，不得被任意前缀授权误判覆盖；团队精确授权不覆盖更宽的前缀声明）、`validateRoleDeclaration`（岗位声明逐 action 对拍团队授权，越界条目 `{action, resource, reason}` 逐条点名）与 `roleScopeReport`（读面回报声明与越界条目）；
- `lib/rbac-decision.js` 的 `evaluate()` 实现运行期「只收窄」：岗位一旦有 allow 声明即构成允许清单，未覆盖的 `action × resource` 以「岗位声明收窄」拒绝；带 `teamId` 的 Agent 还要求命中项被团队当前生效的 allow 策略覆盖（含 `conditions` 求值于同一 `context`），否则以「岗位声明越界：团队 `<id>` 的授权未覆盖 `<action> <resource>`」拒绝；岗位声明全部删除后回到团队继承；
- `facet/rbac-routes.js` 的 `POST /api/rbac/policies` 对 `principal.kind=role` 强制团队归属（`400 ROLE_PRINCIPAL_INVALID` / `ROLE_TEAM_MISMATCH` / `ROLE_TEAM_REQUIRED`），裸 id 配 `teamId` 归一化为 `<teamId>:<roleId>`，调 `validateRoleDeclaration()` 越界返回 `400 ROLE_OUT_OF_TEAM_SCOPE` 并逐条点名 `violations`、不落库不截断；`DELETE /api/rbac/policies/:id` 软撤销岗位声明；`GET /api/rbac/role-scope` 同口径回报 `declarations` 与 `outOfScope`；
- 判据也已存在：`test/rbac-role-inheritance.test.mjs`（8 条自包含单测，含 A1/A2、运行期越界兜底与条件团队授权、`resourceCovers` 子集语义、保存面路由 400 点名/不落库/裸 id 归一化与跨团队隔离）与 `scripts/test-rbac-role-inheritance.mjs`（真 PostgreSQL 独立临时 schema + 真 Express loopback HTTP 的 A1/A2 探针，pkt-164 落地、pkt-102 扩展）。

但蓝图故事 `us-rbac-role-inheritance` 没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，两条验收场景没有声明到任何可判的 change 上，实时缺口扫描（`lib/goal-loop-scanner.js` 的 no-carrier 判定）因而持续把它列为 story gap，证据链无法闭合。

本 change 只补故事证据载体与可复跑验收声明：不改已经生效的岗位继承/收窄/越界拒收行为，不改故事正文与 `status: ready`，不把故事手改成 `verified`（由 Tide gate/verdict 按证据判定）。

## Stories

- `us-rbac-role-inheritance` — 作为 r-owner，给团队授一次权，其下岗位缺省继承；岗位自己的声明只能收窄，不能超出团队范围，以便团队扩编不用逐岗重配，且不存在「岗位声明悄悄放大团队权限」。

## What Changes

- 在 `product-blueprints/agent-rbac.yaml` 的 `us-rbac-role-inheritance` 故事上登记 `links.changes: [agent-rbac-role-inheritance-evidence]`（`status: ready` 保持不变），蓝图 `version: 59 → 60` 并追加 `history` v60。
- 新增 change 级 `acceptance.yaml`，以 `command-succeeds` 把蓝图两条验收场景 `A1`、`A2` 绑定到自包含判据命令 `node --test test/rbac-role-inheritance.test.mjs`（纯函数 + 路由捕获，不依赖外部数据库/服务，任何 gate 环境可执行）。
- 新增 `specs/agent-rbac-role-inheritance/spec.md` 规格增量并同步 `openspec/specs/agent-rbac-role-inheritance/spec.md`，锁住 A1/A2 的岗位继承/只收窄/越界拒收口径、自包含判据与真 PostgreSQL 探针的复跑要求。
- 补全 `docs/tide/sprints/sprint-20261229-070653/pkt-022-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。
- 记录本轮真实验证结果：
  - `node --test test/rbac-role-inheritance.test.mjs` → `tests 8 / pass 8 / fail 0 / skipped 0`；
  - 相关回归 16 文件（`rbac-role-inheritance` / `rbac-decision` / `rbac-directory` / `rbac-conditions` / `rbac-projection` / `rbac-pack-layering` / `rbac-runtime` / `rbac-local-directory` / `rbac-manifest-gate` / `rbac-authorize-identity` / `rbac-api-projection-routes` / `rbac-crud-gen` / `rbac-business-api` / `rbac-business-roles` / `rbac-toolface` / `rbac-single-decision-point`）→ `tests 89 / pass 89 / fail 0 / skipped 0`；
  - `node scripts/test-rbac-role-inheritance.mjs --all`（本机 PostgreSQL 127.0.0.1:5432/tide，独立临时 schema，跑完 DROP）→ `PASS us-rbac-role-inheritance A1 — 团队继承允许 → 岗位声明 B/E 收窄（A/D 拒）→ 删除声明恢复（A/D 放行）`、`PASS us-rbac-role-inheritance A2 — 越界条目 400 点名拒收（工具/动作/通配/裸 id）→ 无越界行落库 → 运行期越界声明仍拒`、`RBAC_ROLE_INHERITANCE pass`（退出码 0）。

## 判据口径

- A1：团队 `legal` 授权 `tool:team-a` / `tool:team-b`（call）与 `fs:/team/d/*` / `fs:/team/e/*`（read/update）；岗位甲无声明时继承团队授权（调 A、写 D 放行）；保存岗位甲只声明 B / E 后，调 A 被拒（`verdict=deny`，理由匹配「岗位声明收窄」）、写 D 被拒（目录面 `/api/rbac/dir-check` 同口径 `allowed=false`）、调 B 与写 E 放行；删除岗位甲的两条声明后，同一操作调 A / 写 D 恢复放行（继承恢复的负例对照），`role-scope` 的 `declarations` 与 `outOfScope` 为空；拒绝与放行均落统一决策记录面（`GET /api/rbac/decisions`）。
- A2：岗位乙声明团队授权之外的工具 C（测试以 `tool:team-z` 代表）→ `POST /api/rbac/policies` 返回 `400 ROLE_OUT_OF_TEAM_SCOPE`，`error` 点名 `超出团队 legal 的授权范围` 与 `call tool:team-z`，`violations` 恰为 `[{action:"call", resource:"tool:team-z"}]`，该策略不落库（不静默截断）；动作维度越界（`fs:/team/d/*` read+delete，团队只给 read/update）只点名 `delete`；通配资源 `*` 同样 400；裸岗位 id 无团队约束返回 `400 ROLE_TEAM_REQUIRED` 且不落库，带 `teamId` 时归一化为 `legal:yi` 后校验通过；直接写入的越界岗位声明在运行期仍被拒（「岗位声明越界：团队 legal 的授权未覆盖 call tool:team-z」），绝不放大团队权限。
- 自包含判据：`node --test test/rbac-role-inheritance.test.mjs`（8 条：A1 运行期收窄与删除恢复、运行期越界兜底与条件团队授权、A2 `validateRoleDeclaration` 越界点名、`resourceCovers` 子集语义、保存面 A2 400 点名且不落库/裸 id 拒收/teamId 归一化、保存面 + 裁决联动 A1、跨团队同名岗位不串味、岗位主标识解析）。
- 真 PG 本机实测：`node scripts/test-rbac-role-inheritance.mjs --all` → `PASS us-rbac-role-inheritance A1 — 团队继承允许 → 岗位声明 B/E 收窄（A/D 拒）→ 删除声明恢复（A/D 放行）`、`PASS us-rbac-role-inheritance A2 — 越界条目 400 点名拒收（工具/动作/通配/裸 id）→ 无越界行落库 → 运行期越界声明仍拒`、`RBAC_ROLE_INHERITANCE pass`（2026-12-29，临时 schema 已 DROP）。缺 PG 配置时探针具名 `BLOCKED(needs-environment)` 且退出码 2（需本地 `FACET_PG_URI` 或 `TIDE_PG_*` 与 `express`/`pg` 依赖）。

## Non-goals

- 不改 `lib/rbac-roles.js`、`lib/rbac-decision.js`、`facet/rbac-routes.js` 的运行时裁决/保存/撤销语义；
- 不改 `product-blueprints/*.yaml` 中故事正文与 `status: ready`，不改历史归档 change；
- 不在本轮重发生产或跑集群端到端。

## Impact

- 文档/规格：`product-blueprints/agent-rbac.yaml`（links + version 60 + history v60）、`openspec/changes/agent-rbac-role-inheritance-evidence/*`、`openspec/specs/agent-rbac-role-inheritance/spec.md`、`docs/tide/sprints/sprint-20261229-070653/pkt-022-change-summary/instance.json`。
- 测试：复用 `test/rbac-role-inheritance.test.mjs`、`scripts/test-rbac-role-inheritance.mjs`（既有判据，不新增依赖、不改运行时实现）。