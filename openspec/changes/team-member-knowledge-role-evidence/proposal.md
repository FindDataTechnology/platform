---
lane: fix
stories:
  - us-tb-member-knowledge-role
---

# Change: team-member-knowledge-role-evidence

## Why

`product-blueprints/team-builder.yaml` 的故事 `us-tb-member-knowledge-role`（建队时为岗位选择知库权限）的实现已在基线落地（上一批 pkt-072）：

- `lib/team-knowledge.js`：纯函数层（零 import，gateway-safe）——`normalizeTeamKnowledgeGrants` 团队授权形状闸（`fleet.knowledge.grants: [{audience, permissions}]`，audience 不可重复、动作限 `read` / `write` / `review`），`normalizeMemberKnowledge` 岗位声明形状闸（`{audience, permissions}`），`checkMemberKnowledgeAgainstGrants` 越出团队授权时 fail-closed 并逐条点名超出的 `audience` / `permission`（超出的条目列表 + 「不静默截断」），`evaluateMemberKnowledgeAccess` 运行期裁决（audience 不匹配或动作未授予一律拒绝），`memberKnowledgeEnv` / `parseMemberKnowledgeEnv` 在岗位声明与 library MCP env 之间往返。
- `server/fleet-template.js` + `server/fleet-provisioner.js` + `server/blueprint-validate.js`：模板解析（保存团队模板）、建队实化 / 升级、蓝图校验复用同一套形状闸与子集判定，越权返回 `team_knowledge_exceeds_team_grant` 并带 `exceeding` 条目；导出模板 round-trip 保留 `fleet.knowledge.grants` 与逐岗 `knowledge`。
- `server/routes/fleets-db.js` + `server/routes/fleets.js`：团队授权随 `fleets.knowledge_grants`、逐岗声明随 `fleet_members.knowledge` 落库；岗位 POST/PATCH 写面（及 from-template 拒收响应）复用同一套闸，越权 400 并带 `code` + `exceeding`。
- `dsh-profile.js` + `server.js` + `server/library-mcp.js`：岗位 `knowledge` 声明经 `applyMemberOverrides` 落到成员私有 library MCP 行的 `LIBRARY_AUDIENCE` / `LIBRARY_KNOWLEDGE_PERMISSIONS` env；运行期 `read_page` / `write_page` / `create_knowledge_page` / `verify_page` / `link_pages` / `search_feed` / `search_library` 都按岗位声明裁决，不回退到全员一刀切。
- `scripts/test-team-knowledge-role.mjs`（7 条 node:test）覆盖纯裁决、形状闸、模板解析/导出、建队实化、成员 patch env 与真实 library MCP 子进程 A1 路径。

但蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml` 场景声明，Tide 的实时缺口扫描持续把该故事判成 story gap，场景证据链无法闭合。本 change 只做验收收口：补独立可复跑的 story 场景探针、建立 story-evidence change 并登记 `links.changes`，不重复实现业务逻辑、不改故事正文与 `status: ready`（不手改 verified），也不改历史归档。

## Stories

- `us-tb-member-knowledge-role` — 建队时为岗位选择知库权限（r-owner / r-agent，yizuo-platform）。

## What Changes

1. 新增 `scripts/test-team-member-knowledge-stories.mjs`：两条场景的真实可执行判据（独立探针，带 lane-skip 标记）：
   - `A1`：以模板（`fleet.knowledge.grants` 授权 A 只读 / B 读写；甲岗 `{audience: A, permissions: [read]}`；乙岗 `{audience: B, permissions: [read, write]}`）经真实 `parseFleetTemplate` + 真实 `provisionFleetFromTemplate` + 真实 SQLite `fleets-db` 实化并确认团队授权与逐岗声明原样落库；再经真实 `applyMemberOverrides` 把落库岗位声明下发为 library MCP 行 env（`LIBRARY_AUDIENCE` / `LIBRARY_KNOWLEDGE_PERMISSIONS` / `LIBRARY_PROJECT_ID`），分别起真实 `server/library-mcp.js` 子进程对真实知识库种子页（audience A / B）执行工具调用——甲读 A 成功（负例对照）、甲读 B 被拒（`does not exist`）、甲写 A 与新建页被拒且 A 页内容未变；乙写 B 成功并可读回、新建页自动落 audience=B，乙读 A / 写 A 均被拒。
   - `A2`：越权声明在保存团队模板 / 建队校验均被拒并逐条点名超出条目（不静默截断）：模板解析对动作越权（甲声明 `read/write/review`，团队只授 `read`）返回 `team_knowledge_exceeds_team_grant` 且 `exceeding=["permission:A:write","permission:A:review"]`，对 audience 越权（乙声明 `C`）返回 `exceeding=["audience:C"]`，团队未授权时 fail-closed 点名 `["audience:A","permission:A:read"]`；蓝图校验（保存团队模板）给出同 code 的 fleet 段错误并点名超出条目；建队校验被拒后不建队；真实 HTTP `POST /api/fleets/from-template` 400 带 `code` + `exceeding`，真实 HTTP `PATCH /api/fleets/:id/members/:mid` 与 `POST /api/fleets/:id/members` 对越权声明同样 400、既有声明不被改写、不建新岗位行。
2. 新增 `openspec/changes/team-member-knowledge-role-evidence/acceptance.yaml`：以 `command-succeeds` 声明覆盖 `us-tb-member-knowledge-role.A1` / `.A2`。
3. 新增 `openspec/changes/team-member-knowledge-role-evidence/specs/team-member-knowledge-role-evidence/spec.md` 规格增量（Purpose + 4 条 ADDED Requirement）。
4. `product-blueprints/team-builder.yaml`：为 `us-tb-member-knowledge-role` 登记 `links.changes: [team-member-knowledge-role-evidence]`，蓝图 `version: 8 → 9`、`updated: 2026-12-29` 并追加 history v9；故事 `status` 保持 `ready`、正文与两条验收场景不变。

## 判据口径

- `A1`：`node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A1` → `pass us-tb-member-knowledge-role.A1`（exit 0）：甲读 A 成功、甲读 B 被拒、甲写 A 被拒、乙写 B 成功（乙读/写 A 亦被拒）。
- `A2`：`node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A2` → `pass us-tb-member-knowledge-role.A2`（exit 0）：模板解析 / 蓝图校验 / 建队校验 / 真实 HTTP 写面对越权声明均返回 `team_knowledge_exceeds_team_grant` 并逐条点名超出的 audience / permission（不静默截断）。
- `node --test scripts/test-team-knowledge-role.mjs` → 7/7 通过。
- `node scripts/check-story-acceptance-decl.mjs team-member-knowledge-role-evidence` → 2 scenario declaration(s) valid。
- `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 9）。
- `openspec validate team-member-knowledge-role-evidence --strict` → valid。

## Non-goals

- 不改 `lib/team-knowledge.js`、`server/library-mcp.js`、`server/fleet-template.js`、`server/fleet-provisioner.js`、`server/blueprint-validate.js`、`server/routes/fleets.js`、`server/routes/fleets-db.js`、`dsh-profile.js`、`server.js` 的既有知库权限运行时行为与 schema；
- 不改 `product-blueprints/team-builder.yaml` 的故事正文 / acceptance 文本 / `status: ready`；
- 不改历史归档 change，不把故事手改成 verified（由 Tide gate/证据链判定）；
- 不覆盖线上真实知库集群或生产 PG 数据（探针以真实本地知识库目录 + 真实 SQLite 团队库 + 真实 library MCP 子进程 + 真实回环 HTTP 验证）。

## Impact

- 文档：`product-blueprints/team-builder.yaml`（links.changes + version 9 + history v9）、`openspec/changes/team-member-knowledge-role-evidence/*`。
- 测试探针：`scripts/test-team-member-knowledge-stories.mjs`（独立探针；无参被单元分片收集时按 lane-skip 约定退出 0）。
- 既有测试回归：`scripts/test-team-knowledge-role.mjs`。