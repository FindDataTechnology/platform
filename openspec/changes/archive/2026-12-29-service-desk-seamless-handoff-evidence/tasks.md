# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `scripts/test-service-desk-seamless-handoff.mjs`：`us-sd-seamless-handoff.A1` / `.A2` 两条可执行场景判据（真实临时 SQLite 文件 + 真实 express 路由 + 回环 HTTP；A1 覆盖两轮多轮对话/在线心跳/转人工 assigned/完整历史与转接记录/人工续聊 AI 静默/客户无需重述/重复转人工幂等/重开文件仍在，A2 覆盖无客服在线 waiting 异步工单/owner 不假人手/如实告知等待/收件箱 waiting/等待期追问不触发 AI/过期心跳不假接手/上线认领 assigned/重开文件仍在）
- [x] 1.2 `facet/task-threads.js` 的 `requestHandoff` `assigned` 分支补顶层 `ticketId: handoff.ticketId`（与 `waiting`/duplicate 分支一致）；`facet/task-threads.test.mjs` 与 `facet/task-thread-routes.test.mjs` 各补一条断言钉住该契约
- [x] 1.3 新增 `openspec/changes/service-desk-seamless-handoff-evidence/`：`.openspec.yaml`、`proposal.md`（frontmatter `stories:` + `## Stories`）、`acceptance.yaml`（2 条 `command-succeeds` 场景声明）、`tasks.md`、`tasks.yaml`、`specs/service-desk-seamless-handoff-evidence/spec.md`
- [x] 1.4 `product-blueprints/service-desk.yaml` 为 `us-sd-seamless-handoff` 追加 `links.changes: [service-desk-seamless-handoff-evidence]`（双侧登记；version 3→4 + history 追记；status 保持 `ready`，不改故事正文与场景）

## 2. 验证

- [x] 2.1 实跑 `node scripts/test-service-desk-seamless-handoff.mjs --story us-sd-seamless-handoff --scenario A1` 与 `--scenario A2`（两条均 pass，exit 0）
- [x] 2.2 复跑既有 `node --test facet/task-threads.test.mjs facet/task-thread-routes.test.mjs`（39/39 pass）
- [x] 2.3 实跑 `node scripts/check-story-acceptance-decl.mjs service-desk-seamless-handoff-evidence`（`2 scenario declaration(s) valid`，exit 0）
- [x] 2.4 实跑 `openspec validate service-desk-seamless-handoff-evidence --strict`（valid，exit 0）
- [x] 2.5 实跑 `node scripts/check-product-blueprint.mjs product-blueprints/service-desk.yaml --strict`（OK / strict 通过，exit 0）
- [x] 2.6 `git diff --check`（exit 0）

## Workflow follow-up

- 归档时用 `openspec archive service-desk-seamless-handoff-evidence --yes` 合并 `specs/service-desk-seamless-handoff-evidence/spec.md`。故事保持 `ready`，由 Tide gate/verdict 按归档证据判定是否 verified。