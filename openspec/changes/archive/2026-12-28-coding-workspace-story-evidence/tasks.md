# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/coding-workspace.yaml` 为 `us-cw-artifacts-persist` 登记 `links.changes: [coding-workspace-story-evidence]` 并追加蓝图 history v2（不改故事正文与 ready 状态）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/coding-workspace-evidence/spec.md`，以可复跑命令声明覆盖 `us-cw-artifacts-persist.A1` / `us-cw-artifacts-persist.A2`
- [x] 1.3 新增 `scripts/test-coding-workspace-stories.mjs`：真实 git 仓库 + 真实 worktree 工作台 + 真实磁盘执行 `us-cw-artifacts-persist` 两条场景判据（并随 `--all` 复跑 `us-cw-isolated-workspace` A1/A2）

## 2. 验证

- [x] 2.1 复跑 `node scripts/check-story-acceptance-decl.mjs coding-workspace-story-evidence`，2 scenario declaration(s) valid
- [x] 2.2 复跑 `node scripts/test-coding-workspace-stories.mjs --all` 4 条场景均 pass；`node --test test/workspace-artifacts.test.mjs` 7/7 pass
- [x] 2.3 通过 `openspec validate coding-workspace-story-evidence --strict`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/coding-workspace.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict`

## Workflow follow-up

- 归档时把 `specs/coding-workspace-evidence/spec.md` 合并进 `openspec/specs/coding-workspace-evidence/spec.md`，并确认 Goal Loop 扫描不再出现该 change 缺口。