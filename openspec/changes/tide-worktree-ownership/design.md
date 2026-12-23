# Design: tide-worktree-ownership

## 核心决策

**D1 — Tide 拥有自己的 worktree 根目录，不再和 `~/finddata` 混放。**
默认根：`os.homedir()/.facet/worktrees`，可用 `TIDE_WORKTREE_ROOT` 覆盖。
路径：`<root>/<repoKey>/<slug>-<generation>-wt`，其中 `repoKey` 由 repo git common dir
的 realpath 哈希得到，`slug` 由 changeId 归一化，`generation` 单调递增或随机短 token。
这样同一 change 重新派发时不会复用旧路径；旧 GC 记录即使残留，也因路径/marker/token
不匹配而无法删除新树。

**D2 — 所有权登记采用「每树一文件 + gitdir marker」，不以路径/分支命名推断。**
登记目录：`<root>/registry/<token>.json`，每文件一个 entry，原子写（tmp + rename）。
entry 至少包含：
```
version, token, state, path, repoCommonDir, branch, changeId, waveId, taskId,
createdAt, updatedAt, retireRequestedAt, mergeSha, archiveDir, createdBy
```
`state ∈ creating|active|retire_requested|archived|removing|removed`。
树创建成功后，在该 worktree 的 per-worktree gitdir（`git -C <wt> rev-parse --git-dir`）
写 `tide-worktree-owner.json`，含 token/path/repoCommonDir；不写入工作区，不弄脏 git status。
任何 GC 候选必须同时命中登记表、marker、realpath、git common dir，缺一不可。

**D3 — 创建入口统一，历史树不自动取得资格。**
所有新的 persistent lane worktree（`tide-drive.mjs::ensureLaneWorktree` 与
`tide-slot-worker.mjs` 的隔离重建）通过 registry helper 创建；helper 在 `git worktree add`
前写 `creating` 记录，成功后写 marker 并转 `active`；若建树失败只清理本 helper 创建且
token 匹配的残留。
对已存在的旧路径（不在登记表或 marker 缺失）：允许只读复用，但绝不登记为可回收；
新派发到该 change 时若旧 branch 被旧 worktree 占用，按既有 `branchPathOf` 逻辑保留旧树，
不删除、不接管。
如果目标路径已被用户手工目录占用且无 Tide 凭证，创建失败并报告，严禁覆盖/删除。

**D4 — 回收由合并阶段 + 维护阶段两段式完成。**
- 主理人合并阶段（`stewardOneShotScript`）：在 `git merge`、`openspec validate`、
  `openspec archive`、`git push`、`post-merge admit` 全通过，且 merge 卡 `review-state`
  成功之后，调用 `scripts/tide-worktree-maintenance.mjs --retire --path "$WT" --change "$CH"
  --merge-sha <sha>`（或等价 CLI 入口）。幂等；未登记路径返回 no-op 成功，不报错不删。
  **绝不在脚本里直接删除 worktree**。
- 维护阶段（泵 maintenance 定时执行 `node scripts/tide-worktree-maintenance.mjs --apply`）：
  只遍历登记表，找 `state=retire_requested` 的条目。
  对每条检查以下全部条件，全部通过才进入 `archived`：
  1. 路径在托管根内，realpath 与 entry.path 一致（拒绝 symlink 逃逸/路径替换）；
  2. marker 存在且 token/path/repoCommonDir 与 entry 一致；
  3. `git worktree list --porcelain` 中该路径存在、未 `locked`、分支与 entry.branch 一致；
  4. 分支 tip 仍是已合入集成分支的状态（`git merge-base --is-ancestor <branch> <integrationRef>`），
     且分支 tip 与 merge 时记录的 sha 相同（合入后又产生新提交 → keep 并报 `new_commits_after_merge`）；
  5. 没有活跃进程以该目录为 cwd（macOS/Linux 读 `lsof -a -d cwd -Fpn` 或 `/proc`；找不到进程工具时
     保守视为 active，blocker=`process_check_unavailable`）；
  6. 台账里没有非终态 task、没有 active claim、没有 open wave 引用该 path/change；
     优先使用 `lib/wave-ledger.js` 读 API（`getWaveDb()`/`listTaskLedgerAcrossWaves`/
     `listWaves`/`listWaveClaims`），不允许手写 SQL 改台账；
  7. 距 `retireRequestedAt`（及最后任务更新时间）已过静默期（默认 30 分钟，CLI
     `--quiet-minutes` 可配，测试可设 0）；
  8. entry 不是 `legacy`/未登记。
  任何一项失败或不明确：保留原状态（或转 `keep` 报告，不删），在 JSON/日志中点名 blocker。

**D5 — 先归档后删除，失败不删。**
归档目录：`<root>/archive/<YYYYMMDD-HHmmss>/<token>/`。至少写：
`manifest.json`（entry、mergeSha、branch、headSha、generatedAt、files）、
`status.txt`、`tracked.diff`（`git diff HEAD --binary`）、`staged.diff`（`git diff --cached --binary`）、
`untracked-files.txt`、`untracked/` 下未跟踪文件副本（跳过 node_modules/.facet-home 等噪音）、
`symlinks.txt`。写完后验证归档目录与 manifest 存在；任何失败 → `keep` + blocker=`archive_failed`，
不得执行删除。
删除使用 `git worktree remove --force <path>`（因可能含忽略文件），随后 `git worktree prune`；
**保留 branch ref**；然后 entry 转 `removed` 并写审计 JSONL
`<root>/events.jsonl`（字段：at, token, changeId, action, before/after, mergeSha, archiveDir）。
中途崩溃：entry 状态为 `archived`/`removing` 时，下一轮维护按 git worktree list 对账：
树仍在 → 重试删除（归档已存在可跳过）；树已不在 → 标 `removed`；幂等。

**D6 — 关闭旧的路径规则自动删除。**
`scripts/tide-launch.sh` 的 maintenance：
- 移除 `tide-worktree-gc.mjs --apply` 的自动调用；改为调用
  `node scripts/tide-worktree-maintenance.mjs --apply >> /tmp/tide-worktree-maintenance.log 2>&1`
  （节流沿用 1800 或 3600 秒）。
- 可保留旧 `tide-worktree-gc.mjs` 但默认只报告：脚本不再默认执行 `--apply` 删除；
  若保留 `--apply` flag，必须要求 `TIDE_LEGACY_WORKTREE_GC_EXPLICIT=1` 且仍只报告/或直接
  no-op 打印退役提示。优先做法：旧脚本改为 report-only，忽略 `--apply` 并打印 deprecated。
- `scripts/tide-worktree-sweep.mjs` 不再被自动调用（现状未接入），保持 dry-run 默认。
- 旧 `add-worktree-lifecycle` 的 `reclaimableWorktrees` 纯函数可保留给旧测试，但生产维护不得
  再以它或路径/分支前缀作为删除依据。

**D7 — 新 API 约定（供 1.1–1.4 共用，避免各卡各写一套）**
`scripts/lib/tide-worktree-registry.mjs` 导出：
- `defaultWorktreeRoot(env = process.env)` → `<home>/.facet/worktrees` 或 env 覆盖
- `managedWorktreePath({ root, repoBase, changeId, generation })`
- `ensureManagedWorktree({ repoBase, changeId, branch, root, waveId, taskId, now })`
  → `{ entry, reused, created, path }`（创建或复用已登记 active 树；不接管未登记树）
- `readRegistryEntries(root)`、`findEntryByPath(root, path)`、`updateEntry(root, token, patch)`
- `markRetireRequested({ root, path, changeId, mergeSha, now })`（幂等；未登记返回 `{ok:false, reason:'unregistered'}`）
- `assessManagedWorktree(entry, facts)`（纯函数；facts 由 CLI 注入）
- `verifyOwnerMarker(entry)` / `writeOwnerMarker(entry)`

**D8 — 台账读取与测试注入**
为避免维护 CLI 测试依赖真实 PG，`assessManagedWorktree(entry, facts)` 保持纯函数：
facts 至少包含 `pathInsideRoot, markerOk, worktreeListed, locked, branch, branchMerged,
headSha, mergeSha, processCwds, ledgerRefs, now, quietMs`。
CLI 层收集这些 facts（失败/不可读时以 `null`/blocker 表示保守不删）。
测试用临时 git 仓库 + 临时 registry root（`TIDE_WORKTREE_ROOT`）驱动真实 helper 与 CLI。

## 风险与对策

| 风险 | 对策 |
|---|---|
| 用户/其他项目 worktree 同名同分支 | 只扫描 registry 文件；无 token/marker 不进入候选 |
| 合并后还有并发 worker/agent 在使用 | 静默期 + 进程 cwd/claim/非终态 task 检查 + 每树 lock；判不出不删 |
| 合入后又有新提交 | 检查 tip 与 mergeSha/祖先关系，不等则 keep |
| 路径被用户重建/复用 | 路径含 generation，token/marker 强校验；旧登记无法匹配新树 |
| 归档失败/磁盘满 | 归档先于删除，失败 blocking，保留 worktree |
| 主理人回合误删自己的 cwd | retire 只改登记状态，实际删除在后续维护阶段 |
| 维护崩溃/重复执行 | 状态机 + `git worktree list` 对账 + 幂等删除 |
| 旧的路径前缀自动删除仍在运行 | 移除 launcher 旧 `--apply`，旧脚本 report-only，测试静态断言 |

## Migration

无 schema 迁移。部署后只对**新建且已登记**的 Tide worktree 生效；现有 1349 archive
及 66 个历史 worktree 不自动迁移、不自动清理。首次运行维护 CLI 默认报告模式，人工确认
日志后再启用 `--apply`（launcher 中可先用 `--apply`，因为只处理新登记树；验收测试要求
旧/未登记树零删除）。