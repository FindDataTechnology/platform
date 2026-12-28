# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `acceptance.yaml`，以 `command-succeeds` 声明覆盖 `us-cw-isolated-workspace.A1` / `us-cw-isolated-workspace.A2`，target 指向已存在的真跑判据 `scripts/test-coding-workspace-stories.mjs --story us-cw-isolated-workspace --scenario A1|A2`
- [x] 1.2 新增 `specs/coding-workspace-evidence/spec.md` 规格增量（同 capability 下的新 Requirement：并行任务各自独占工作区/分支互不可见；未收集产物回收前先落分支或指明保留路径）
- [x] 1.3 `product-blueprints/coding-workspace.yaml` 为 `us-cw-isolated-workspace` 登记 `links.changes: [coding-workspace-isolated-workspace-evidence]`（`status: ready` 与故事正文/验收场景保持不变），version 2→3、updated 2026-12-29，并追加 history v3

## 2. 验证

- [x] 2.1 `node scripts/test-coding-workspace-stories.mjs --story us-cw-isolated-workspace --scenario A1` → 退出 0（并行两任务各自 worktree + 分支 `workbench/claim-a` / `workbench/claim-b`，互不可见对方改动且基线工作树未被污染）
- [x] 2.2 `node scripts/test-coding-workspace-stories.mjs --story us-cw-isolated-workspace --scenario A2` → 退出 0（未收集产物先落分支 `workbench/claim-a2`；sweep 孤儿同样落分支再回收；非 git 工作区保留并指明保留路径）
- [x] 2.3 `node scripts/test-coding-workspace-stories.mjs --all` → 4 条场景全部 pass（us-cw-artifacts-persist.A1/A2 + us-cw-isolated-workspace.A1/A2）
- [x] 2.4 `node --test test/isolated-workspace.test.mjs` → tests 8 / pass 8 / fail 0（含并行同 task id 不复用、落分支失败保留目录、无产物不建分支、非 git 目录 sweep 保留等边界）
- [x] 2.5 `node scripts/check-story-acceptance-decl.mjs coding-workspace-isolated-workspace-evidence` → `2 scenario declaration(s) valid`
- [x] 2.6 `openspec validate coding-workspace-isolated-workspace-evidence --strict` → `Change 'coding-workspace-isolated-workspace-evidence' is valid`
- [x] 2.7 `node scripts/check-product-blueprint.mjs --strict product-blueprints/coding-workspace.yaml` → `OK — 2 story(ies), version 3`，strict 通过；`node scripts/check-product-blueprint.mjs changes --strict` 无本 change/本蓝图的错误或告警
- [x] 2.8 Goal Loop 实时扫描（blueprint=coding-workspace）→ `story:coding-workspace:us-cw-isolated-workspace` 不再出现，转为活跃载体候选 `change:coding-workspace-isolated-workspace-evidence`（收尾归档待后续包）

## Workflow follow-up

- 归档时把 `specs/coding-workspace-evidence/spec.md` 合并进 `openspec/specs/coding-workspace-evidence/spec.md`，确认 Goal Loop 扫描不再出现该 change 缺口；由 Tide gate/verdict 按场景证据判定故事状态（不手改 `status: ready`）。