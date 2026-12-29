# Tasks: team-member-knowledge-role-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-team-member-knowledge-stories.mjs`：`us-tb-member-knowledge-role` 两条场景的真实可复跑探针（真实模板解析/建队实化 + 真实 SQLite `fleets-db` + 真实 `applyMemberOverrides` 下发 library MCP env + 真实 `server/library-mcp.js` 子进程 + 真实本地知识库目录 + 真实回环 HTTP 路由）——A1 甲只读 audience=A / 乙读写 audience=B：甲读 A 成功（负例对照）、甲读 B 被拒、甲写 A 与新建页被拒且 A 页未变、乙写 B 成功并可读回、新建页自动落 audience=B、乙读/写 A 被拒；A2 越权知库声明在模板解析 / 蓝图校验 / 建队校验 / 真实 HTTP `from-template` 与岗位 `PATCH`·`POST` 写面均返回 `team_knowledge_exceeds_team_grant` 并逐条点名超出条目（`exceeding` 列表 +「不静默截断」），被拒模板不建队、被拒写面不改写既有声明且不建新岗位行
- [x] 1.2 新增 `openspec/changes/team-member-knowledge-role-evidence/acceptance.yaml`，以 `command-succeeds` 声明覆盖 `us-tb-member-knowledge-role.A1` / `.A2`
- [x] 1.3 新增 `specs/team-member-knowledge-role-evidence/spec.md` 规格增量（Purpose + 3 条 ADDED Requirement），锁住逐岗裁决与负例对照、越权逐条点名 fail-closed、可复跑探针与双侧登记口径
- [x] 1.4 核对既有实现 `lib/team-knowledge.js` / `server/fleet-template.js` / `server/fleet-provisioner.js` / `server/blueprint-validate.js` / `server/routes/fleets.js` / `server/routes/fleets-db.js` / `dsh-profile.js` / `server/library-mcp.js` 与测试 `scripts/test-team-knowledge-role.mjs` 覆盖 A1/A2，无需改运行时行为
- [x] 1.5 在 `product-blueprints/team-builder.yaml` 为 `us-tb-member-knowledge-role` 登记 `links.changes: [team-member-knowledge-role-evidence]`，蓝图 version 8→9 并追加 history v9（故事正文与 `status: ready` 保持不变，不手改 verified）

## 2. 验证

- [x] 2.1 `node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A1` → `pass us-tb-member-knowledge-role.A1`
- [x] 2.2 `node scripts/test-team-member-knowledge-stories.mjs --story us-tb-member-knowledge-role --scenario A2` → `pass us-tb-member-knowledge-role.A2`
- [x] 2.3 `node --test scripts/test-team-knowledge-role.mjs` → `tests 7 / pass 7 / fail 0`
- [x] 2.4 `node scripts/check-story-acceptance-decl.mjs team-member-knowledge-role-evidence` → `team-member-knowledge-role-evidence: 2 scenario declaration(s) valid`
- [x] 2.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml` → strict 通过（version 9）；`openspec validate team-member-knowledge-role-evidence --strict` → valid
- [x] 2.6 `node scripts/openspec-ensure-purpose.mjs --root . --change team-member-knowledge-role-evidence` → 已在 delta spec 带 Purpose；`git diff --check` 无输出

## Workflow follow-up

- 归档时把 `specs/team-member-knowledge-role-evidence/spec.md` 合并进 `openspec/specs/team-member-knowledge-role-evidence/spec.md`，由 Tide gate/verdict 按场景证据判定故事状态。
- 故事 `status: ready` 的 adoption 由人/蓝图流程决定，本包不手改为 verified。