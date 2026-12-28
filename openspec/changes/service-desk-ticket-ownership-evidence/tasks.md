# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-service-desk-ticket-ownership.mjs`：`us-sd-ticket-ownership.A1` / `.A2` 两条可执行场景判据（真实临时 SQLite 文件 + 真实 express 路由 + 回环 HTTP；A1 覆盖转工单/指派/负责人收件箱/改派/重开文件仍在，A2 覆盖静默关闭被拒/结单结论与操作者/收件箱过滤/幂等/重开文件仍在）
- [x] 1.2 新增 `openspec/changes/service-desk-ticket-ownership-evidence/`：`.openspec.yaml`、`proposal.md`（frontmatter `stories:` + `## Stories`）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`tasks.md`、`tasks.yaml`、`specs/service-desk-ticket-ownership-evidence/spec.md`
- [x] 1.3 `product-blueprints/service-desk.yaml` 为 `us-sd-ticket-ownership` 追加 `links.changes: [service-desk-ticket-ownership-evidence]`（双侧登记；version 2→3 + history 追记；status 保持 `ready`，不改故事正文与场景）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-service-desk-ticket-ownership.mjs --story us-sd-ticket-ownership --scenario A1` 与 `--scenario A2`（两条均 pass，exit 0）
- [x] 2.2 复跑既有 `node --test facet/task-threads.test.mjs facet/task-thread-routes.test.mjs`（39/39 pass）
- [x] 2.3 实跑 `node scripts/check-story-acceptance-decl.mjs service-desk-ticket-ownership-evidence`（`2 scenario declaration(s) valid`，exit 0）
- [x] 2.4 实跑 `openspec validate service-desk-ticket-ownership-evidence --strict`（valid，exit 0）
- [x] 2.5 实跑 `node scripts/check-product-blueprint.mjs product-blueprints/service-desk.yaml --strict`（OK / strict 通过，exit 0）
- [x] 2.6 `git diff --check`（exit 0）

## Workflow follow-up

- 归档时用 `openspec archive service-desk-ticket-ownership-evidence --yes` 合并 `specs/service-desk-ticket-ownership-evidence/spec.md`。故事保持 `ready`，由 Tide gate/verdict 按归档证据判定是否 verified。