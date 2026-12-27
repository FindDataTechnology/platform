# Tide Fast Sprint（facet sprint，facet-sprint/1）

2026-12-27 新增。目标是给项目一个「快速迭代模式」：从实时缺口拆工作包，每个工作包一个独立 git worktree + 一个持久 `doubao-acp` 会话，最多 18 路并发；全部产出先落到各自分支，再通过一个串行集成工作树验收合并。

## 不依赖历史台账

`sprint plan` 调用 `lib/goal-loop-scanner.js` 的实时扫描（`facet goal scan` 同一来源）：

- 默认扫 `product-blueprints/*.yaml` 中非 verified、无活跃载体的 ready 故事；
- `--include-changes` 额外纳入 `openspec/changes/<id>/` 未勾选任务缺口；
- 不读取 Tide PG 的历史 `changes` / `task_ledger`。

默认按蓝图轮转取前 N 个（避免 18 个会话都挤在同一个蓝图上）；默认 `--limit` = `--capacity` = 18。

## 命令

```bash
# 1. 实时盘点 + 生成 sprint（~/.facet/sprint/<id>.json）
node facet/cli/facet.js sprint plan --repo . --limit 18 --capacity 18

# 2. 18 路并发：每包独立 worktree + 持久 doubao ACP 会话
node facet/cli/facet.js sprint run --id <sprintId> --harness doubao-acp --capacity 18

# 3. 看每个包的状态 / 会话 / 分支 / 改动
node facet/cli/facet.js sprint status --id <sprintId>
node facet/cli/facet.js sprint show --id <sprintId>

# 4. 串行合并到 sprint/<id>/integration，并跑验收命令（失败回滚该包合并）
node facet/cli/facet.js sprint integrate --id <sprintId> --verify-command 'node --test test/<file>.test.mjs'
```

调试/重跑：

- `facet sprint run` 会先串行创建全部 worktree，再并发跑会话（本仓 2.6 万文件，18 个并发 `git worktree add` 会抢锁/超时）；
- 默认只跑 `queued` / `interrupted`；`--only pkt-001,pkt-002` 或 `--force` 可重跑 `blocked` / `failed` / `no_changes`；
- 同一工作包复用 worktree 和 `sessionId`；额度提示会通过 `scripts/lib/quota-continue.mjs` 在同会话自动发「继续」；
- 状态：`queued` → `running` → `awaiting_integration`（有提交） / `blocked` / `no_changes` / `interrupted`（额度或超时）/ `failed`；
- `facet sprint integrate` 默认只合并 `awaiting_integration` 的包到 `sprint/<sprintId>/integration` 分支，不改主分支；验收命令通过 `--verify-command` 传入（省略时只做 `git diff --check`）。

## 当前 v0 边界

- **文件归属是拆包策略，不是内核锁**：v0 靠按蓝图轮转 + worktree 隔离降低冲突；真正冲突在 `integrate` 串行合并时显式暴露为 `merge_conflict`，不会静默覆盖。
- **验收**：v0 只做集成后的命令验收（可选）+ whitespace check；每个故事自己的完整测试/可见面证据仍应按仓库现有测试补齐。
- **不直接合并主分支**：集成结果是 `sprint/<id>/integration` 分支 + 集成 worktree，便于人工复核后再合入。
- **dashboard**：目前通过 `facet sprint status/show/list` 的 JSON 可见，未接 Tide 看板面板。

## 验证

```bash
node --test test/facet-sprint.test.mjs
```
