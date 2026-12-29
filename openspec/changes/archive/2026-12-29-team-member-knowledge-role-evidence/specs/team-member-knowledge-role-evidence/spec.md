# team-member-knowledge-role-evidence Specification

## Purpose

锁定 team-builder 蓝图故事 `us-tb-member-knowledge-role`（建队时为岗位选择知库权限）两条验收场景的可执行判据：甲岗只读 `audience=A`、乙岗读写 `audience=B` 时，甲读 B 被拒、甲写 A 被拒、乙写 B 成功且保留负例对照（A1）；某岗声明的知库权限超出团队授权时，保存团队模板 / 建队校验被拒并逐条指名超出的 audience / permission，不静默截断（A2）。探针 `scripts/test-team-member-knowledge-stories.mjs` 直接驱动真实实现（`lib/team-knowledge.js` + `server/fleet-template.js` + `server/fleet-provisioner.js` + `server/blueprint-validate.js` + 真实 SQLite `fleets-db` + `dsh-profile.js` 的 `applyMemberOverrides` + 真实 `server/library-mcp.js` 子进程 + 真实回环 HTTP 路由）取证，并由 `acceptance.yaml` 声明与蓝图 `links.changes` 双侧关联。

## ADDED Requirements

### Requirement: 逐岗知库声明按 audience + 动作裁决且只收窄不放宽

团队模板 SHALL 以 `fleet.knowledge.grants` 声明授权的 audience 与允许动作（`read` / `write` / `review`），岗位层以 `member.knowledge: {audience, permissions}` 声明该岗可见范围；建队实化 MUST 把团队授权与逐岗声明原样落库（`fleets.knowledge_grants` / `fleet_members.knowledge`），并经 `applyMemberOverrides` 下发为成员私有 library MCP 的 `LIBRARY_AUDIENCE` / `LIBRARY_KNOWLEDGE_PERMISSIONS` env。运行期 read / write / review 裁决 MUST 以岗位声明的「本岗 audience + 本岗 permissions」为界（fail-closed）：audience 不在声明内按不存在拒绝，动作未授予明确拒绝；岗位声明 MUST NOT 放宽到团队未授权范围。

#### Scenario: 甲只读 A、乙读写 B 的裁决与负例对照

- **WHEN** 运行 `node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A1`
- **THEN** 退出 0：真实 `provisionFleetFromTemplate` + 真实 SQLite `fleets-db` 实化团队（`fleet.knowledge.grants` 授权 A 只读 / B 读写；甲岗 `{audience:A, permissions:[read]}`、乙岗 `{audience:B, permissions:[read, write]}`）且声明与授权原样落库；真实 `applyMemberOverrides` 产出甲 env `LIBRARY_AUDIENCE=A` / `LIBRARY_KNOWLEDGE_PERMISSIONS=read`、乙 env `LIBRARY_AUDIENCE=B` / `LIBRARY_KNOWLEDGE_PERMISSIONS=read,write`；真实 `server/library-mcp.js` 子进程中 — 甲读 A 成功（负例对照）、甲读 B 被拒（`does not exist`）、甲写 A 被拒、甲新建页被拒且 A 页内容未变；乙写 B 成功并可读回、新建页自动落 `audience=B`，乙读 A / 写 A 均被拒

### Requirement: 岗位知库声明越出团队授权时校验与写面拒绝并逐条点名超出条目

当岗位声明的知库权限超出团队授权（audience 未授权、动作未授权或团队未声明任何授权）时，模板解析（保存团队模板）、蓝图校验、建队校验与岗位 HTTP 写面 SHALL 返回 `team_knowledge_exceeds_team_grant` 并携带 `exceeding` 条目列表、在错误文本中逐条点名超出的 audience / permission 且明确「不静默截断」；被拒模板 MUST NOT 建队，被拒写面 MUST NOT 改写既有声明或新建岗位行。

#### Scenario: 越权知库声明在模板/蓝图/建队/HTTP 写面均被拒并点名超出条目

- **WHEN** 运行 `node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A2`
- **THEN** 退出 0：模板解析对动作越权（甲声明 `read/write/review`，团队只授 `read`）返回 `code=team_knowledge_exceeds_team_grant`、`exceeding=["permission:A:write","permission:A:review"]` 且错误含 `member 'jia'`、两项 `permission ... is not granted` 与 `不静默截断`；audience 越权（乙声明 `C`）返回 `exceeding=["audience:C"]` 并点名 `audience 'C' is not granted`；团队未授权时 fail-closed 点名 `["audience:A","permission:A:read"]`；蓝图校验给出同 code 的 fleet 段错误并点名超出条目；建队校验被拒且 `db.listFleets` 仍为 0；真实 HTTP `POST /api/fleets/from-template` 400 带 `code` + `exceeding` 且不建队；真实 HTTP `PATCH /api/fleets/:id/members/:mid` 与 `POST /api/fleets/:id/members` 对越权声明同样 400 并带逐条超出条目，既有 `knowledge` 声明保持不变且不建新岗位行

### Requirement: 故事场景判据以真实实现的可复跑探针为证据并双侧登记

`scripts/test-team-member-knowledge-stories.mjs` SHALL 直接加载并调用本仓真实实现（`lib/team-knowledge.js`、`server/fleet-template.js`、`server/fleet-provisioner.js`、`server/blueprint-validate.js`、`server/routes/fleets-db.js`、`server/routes/fleets.js`、`dsh-profile.js`、`server/library-mcp.js` 子进程、真实本地知识库目录与真实 SQLite 团队库）执行场景判据，任一断言不成立 MUST 具名 fail 非零退出；change `acceptance.yaml` MUST 以 `command-succeeds` 绑定 `us-tb-member-knowledge-role` 的 `A1` / `A2`，且与蓝图 `links.changes` 双侧登记；故事 `status` 保持 `ready`，不手改 verified。

#### Scenario: 两条场景判据可复跑且声明与双侧登记校验通过

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs team-member-knowledge-role-evidence` 与两条探针命令
- **THEN** 声明校验输出 `team-member-knowledge-role-evidence: 2 scenario declaration(s) valid`，两条探针分别输出 `pass us-tb-member-knowledge-role.A1` / `.A2` 并退出 0；`product-blueprints/team-builder.yaml` 的 `us-tb-member-knowledge-role` 的 `links.changes` 含 `team-member-knowledge-role-evidence` 且 status 仍为 ready