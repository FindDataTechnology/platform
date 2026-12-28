---
lane: fix
stories:
  - us-tb-member-memory-choice
---

# Change: team-member-memory-choice-evidence

## Why

`product-blueprints/team-builder.yaml` 的故事 `us-tb-member-memory-choice`（建队时为岗位选择永忆与记忆机制）的实现已在基线落地（上一批 pkt-055）：

- `lib/team-memory.js`：团队级记忆授权（`stores` / `scopes` / `writeAuthorities`）与岗位声明（`store.home` / `read.scope` / `read.budget` / `write.authority` / `guidance`）形状闸，未知值与越出团队授权均 fail-closed 并指名岗位与字段；分类命名空间（`d/<fleetId>/<memberId>`、`d/<fleetId>/shared`、`u/<ownerEmail>`）、召回过滤与读写访问裁决（兄弟专属区永不放开）。
- `server/fleet-template.js` + `server/fleet-provisioner.js`：模板解析与建队实化校验 `fleet.memory.grants` 与逐岗 `memory`；合法声明随舰队行 `memoryGrants` 与岗位行 `memory` 落库，模板导出可 round-trip。
- `server/member-memory.js` + `server/routes/fleets.js` + `server/routes/fleets-db.js`：运行期 `runMemberMemoryTurn` 按声明 `read.scope` 召回、对显式读写请求裁决并把放行/拒绝写入 `fleet_memory_decisions`；HTTP 读面 `GET/POST/GET .../memory*` 与岗位写面（POST/PATCH）复用同一套形状闸与团队授权闸。
- `test/team-member-memory-choice.test.mjs`（4 条）与 `scripts/test-team-member-memory-routes.mjs`（2 条）覆盖 A1/A2。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml` 场景声明，Tide 的实时缺口扫描持续把该故事判成 story gap，场景证据链无法闭合。本 change 只做验收收口：补独立可复跑的 story 场景探针、建立 story-evidence change 并登记 `links.changes`，同时把岗位写面未知 store/scope 的错误信息补上岗位名（原仅报字段 `memory.*`，不满足「指名岗位与字段」口径），不重复实现业务逻辑、不改故事正文与 `status: ready`（不手改 verified），也不改历史归档。

## Stories

- `us-tb-member-memory-choice` — 建队时为岗位选择永忆与记忆机制（r-owner / r-agent，yizuo-platform）。

## What Changes

1. 新增 `scripts/test-team-member-memory-stories.mjs`：两条场景的真实可执行判据（独立探针，带 lane-skip 标记）：
   - `A1`：以模板（`fleet.memory.grants` + 甲=`member/own/private`、乙=`fleet/shared/none`）经真实 `provisionFleetFromTemplate` 与真实 SQLite `fleets-db` 实化团队；两岗各自经 `runMemberMemoryTurn` 触发一轮——甲 4 页只召回自己专属区 `jia-own`；乙只召回 pack 共享 `shared`，读共享成功、读甲专属区被拒（`sibling_own_memory_forbidden`，`layer=other_member_own`）、写共享被拒（`member_memory_read_only`）；再经真实 express HTTP 路由核对两岗生效机制与乙的决策记录（拒绝行可回查）。
   - `A2`：模板解析对未知 store（`memory.store.home`）与未知/越出团队授权的 scope（`memory.read.scope 'person'`、`team_memory_exceeds_team_grant`、`exceeding=["memory.read.scope:person"]`、含「不静默降级」口径）拒收并指名岗位（`member 'jia'`/`member 'yi'`）与字段；建队校验同口径拒收且不产生舰队行；真实 HTTP `PATCH .../members/:mid` 对未知 store 与超授权 scope 均 400、错误点名岗位与字段，且既有声明保持不变。
2. 新增 `openspec/changes/team-member-memory-choice-evidence/acceptance.yaml`：以 `command-succeeds` 声明覆盖 `us-tb-member-memory-choice.A1` / `.A2`。
3. 新增 `openspec/changes/team-member-memory-choice-evidence/specs/team-member-memory-choice-evidence/spec.md` 规格增量。
4. `server/routes/fleets.js`：岗位建岗（POST）与 PATCH 写面的 `normalizeMemberMemory` 传入 `member '<岗位>' memory` 上下文，使未知 store/scope/authority 的 400 错误同时指名岗位与字段（与模板解析/团队授权闸同一口径）。
5. `scripts/test-team-member-memory-routes.mjs`：补一条断言锁定 PATCH 未知 store 错误点名岗位（`member '甲岗'`）。
6. `product-blueprints/team-builder.yaml`：为 `us-tb-member-memory-choice` 登记 `links.changes: [team-member-memory-choice-evidence]`，蓝图 `version: 5 → 6`、`updated: 2026-12-29` 并追加 history v6；故事 `status` 保持 `ready`。

## 判据口径

- `A1`：`node scripts/test-team-member-memory-stories.mjs --story us-tb-member-memory-choice --scenario A1` → `pass ...A1`（exit 0）：甲召回仅 `jia-own`；乙召回仅 `shared`、读共享 `allowed=true`、读甲专属区 `allowed=false/reason=sibling_own_memory_forbidden`、写共享 `reason=member_memory_read_only`；HTTP `GET .../memory` 生效值正确；`GET .../memory/decisions` 命中 `verdict=deny` / `layer=other_member_own` 的拒绝记录。
- `A2`：`node scripts/test-team-member-memory-stories.mjs --story us-tb-member-memory-choice --scenario A2` → `pass ...A2`（exit 0）：未知 store/scope 与超授权 scope 在模板解析、建队校验与 HTTP PATCH 均被拒，错误点名岗位与字段（`memory.store.home` / `memory.read.scope 'person'`），被拒模板不建队、被拒 PATCH 不改写既有声明。
- `node --test test/team-member-memory-choice.test.mjs scripts/test-team-member-memory-routes.mjs` → 6/6 通过。
- `node scripts/check-story-acceptance-decl.mjs team-member-memory-choice-evidence` → 2 scenario declaration(s) valid。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 6）。
- `openspec validate team-member-memory-choice-evidence --strict` → valid。

## Non-goals

- 不改 `lib/team-memory.js`、`server/member-memory.js`、`server/fleet-template.js`、`server/fleet-provisioner.js`、`server/routes/fleets-db.js` 的既有记忆机制行为与 schema；
- 不改 `product-blueprints/team-builder.yaml` 的故事正文 / acceptance 文本 / `status: ready`；
- 不改历史归档 change，不把故事手改成 verified（由 Tide gate/证据链判定）；
- 不覆盖在线 fd-memory 端到端（探针以可注入页面 + 真实 SQLite `fleet_memory_decisions` + 真实 express 路由验证）。

## Impact

- 文档：`product-blueprints/team-builder.yaml`（links.changes + version 6 + history v6）、`openspec/changes/team-member-memory-choice-evidence/*`。
- 测试探针：`scripts/test-team-member-memory-stories.mjs`（独立探针；无参被单元分片收集时按 lane-skip 约定退出 0）。
- 路由：`server/routes/fleets.js`（仅两处错误信息上下文，不改路由表）。
- 既有测试回归：`test/team-member-memory-choice.test.mjs`、`scripts/test-team-member-memory-routes.mjs`。