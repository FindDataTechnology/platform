# Tasks: team-member-memory-choice-evidence

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-team-member-memory-stories.mjs`：`us-tb-member-memory-choice` 两条场景的真实锚——A1 真实 `provisionFleetFromTemplate` + 真实 SQLite `fleets-db` 实化甲（专属区）/乙（pack 共享只读）两岗，各经 `runMemberMemoryTurn` 触发一轮（甲只召回专属区；乙读共享成功、读甲专属区被拒 `sibling_own_memory_forbidden` 落决策记录、写共享被拒 `member_memory_read_only`），并经真实 express 路由核对生效机制与决策回查；A2 模板解析 / 建队校验 / HTTP PATCH 写面对未知 store/scope 与越出团队授权 scope fail-closed 点名岗位与字段、不静默降级、不建队、不改写既有声明
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/team-member-memory-choice-evidence/spec.md`，以 `command-succeeds` 声明覆盖 `us-tb-member-memory-choice.A1` / `.A2`
- [x] 1.3 `server/routes/fleets.js` 岗位建岗与 PATCH 的 `normalizeMemberMemory` 传入 `member '<岗位>' memory` 上下文，使未知 store/scope 错误同时指名岗位与字段；`scripts/test-team-member-memory-routes.mjs` 补断言锁定
- [x] 1.4 在 `product-blueprints/team-builder.yaml` 为 `us-tb-member-memory-choice` 登记 `links.changes: [team-member-memory-choice-evidence]` 并追加蓝图 history v6（version 5→6，故事正文与 status 保持 ready，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-team-member-memory-stories.mjs --story us-tb-member-memory-choice --scenario A1` 与 `--scenario A2`，两条均 `pass`
- [x] 2.2 复跑 `node --test test/team-member-memory-choice.test.mjs scripts/test-team-member-memory-routes.mjs` → 6/6 通过
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs team-member-memory-choice-evidence`（2 条场景声明 valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/team-builder.yaml`、`openspec validate team-member-memory-choice-evidence --strict`

## Workflow follow-up

- 归档时把 `specs/team-member-memory-choice-evidence/spec.md` 合并到 `openspec/specs/team-member-memory-choice-evidence/spec.md`；故事 status 保持 ready，由 Tide gate/证据链判定 verified，Goal Loop 扫描不再出现该 change 缺口。