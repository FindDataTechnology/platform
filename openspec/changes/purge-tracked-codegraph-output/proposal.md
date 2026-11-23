# Proposal

## Why

`graphify-out/`（代码图产物）在 2026-11-10 被写进 `.gitignore`，但**同一批文件在此之前已经提交进 HEAD**——`.gitignore` 对已跟踪文件无效。今天的结果：

```
git ls-tree -r HEAD graphify-out | wc -l      ->  4,811 个文件
git ls-tree -r -l HEAD graphify-out 求和      ->  104.8 MB
.git 体积                                     ->  226 MB（单个 pack 70.8 MB）
```

**影响范围有限且明确**：公开快照链已在 `scripts/make-public-snapshot.mjs:375` 排除它（`"graphify-out/"`），所以生产镜像与客户面不受影响。它伤的是**开发侧每个需要完整工作树的动作**：

- 每次 `git clone` / 新 worktree 都多写 4,811 个文件、105 MB
- CI 用 `fetch-depth: 0` 全历史检出（`ci.yml:78`，为了一条读历史的测试），8 个分片作业每个都要把这 105 MB 物化到工作树
- 任何 `git status` / `git add -A` 都要扫过这 4,811 条路径

`.gitignore:148-155` 的注释已经把这件事判过：「115MB / ~4800 files that record… 「graphify-out/」 in scripts/make-public-snapshot.mjs EXCLUDE_PATHS, verified」。缺的只是把已跟踪的副本剔掉这一步。

## What Changes

- `git rm -r --cached graphify-out`，并把删除提交。文件仍留在本地磁盘（工作树不受影响，`.gitignore` 继续忽略）。
- 在 `.gitignore` 的该条目旁补一行：**已从索引剔除，勿再 `git add -f`**——否则下次有人图省事又会提交回去。
- 加一条闸：`scripts/check-tracked-artifacts.mjs` 断言 `git ls-files graphify-out` 为空（与既有的追踪类闸同形）。这条闸必须有**红证**（在当前 HEAD 上跑即红）与**负对照**（对 `web/src/` 这类应跟踪目录保持绿）——按 `release-gate-integrity` 的既有要求，只有红证或只有负对照的闸都不算数。

## Capabilities

### New Capabilities
（无）

### Modified Capabilities
（无 —— 仓库里跟踪了什么文件不是对外行为。按 schema 要求置 `skip_specs: true`，不发明 requirement。）

## Impact

- `paas/` 仓库索引：−4,811 文件、−104.8 MB（HEAD 树）
- `paas/.gitignore`：一行注释
- `paas/scripts/`：新增一条闸 + 它的红证/负对照
- **对协作者的影响必须说清**：所有现存 clone / worktree 在下一次 `git pull` 后会看到 4,811 条删除。这是预期结果，`git pull` 会正确处理；但如果有人在那些路径上有未提交的本地改动（不该有——它们是生成物），pull 会被挡住，需要先 `rm -rf graphify-out` 再 pull。
- **不改写历史**：不动 `filter-repo` / `bfg`。历史里的 105 MB 留在旧 commit 上，新 clone 只多拉一次 pack（已存在），但工作树不再物化。真要瘦 `.git` 是另一个决定（需要强推、影响所有 fork），不在本 change。

## 非目标

- 不调用 graphify 本身、不改它的输出格式
- 不清 `attic/`、`dist/`、`test-results/` 等其它生成物（它们本来就没被跟踪，`git ls-files` 已确认）
