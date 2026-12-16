---
story: none
story_exempt_reason: "worktree 生命周期=调度机制面（进程/磁盘资源治理），产品故事由 tide 蓝图另行承接"
---
# Proposal: add-worktree-lifecycle

## Why（数据）

- **滞留规模实测（2026-12-13，本 worktree @ 444987dd5，`git worktree list` 共 87 棵）**：
  `paas-tide-drive-*-wt` 29 棵；其中分支已合入集成线 `integrate/tide`
  （=`33aafb736f1c389f96f29831756d1ad9c451e38e`，与 `origin/main` 不 common——
  见 design「锚点」）的 24 棵。24 棵中按本提案判据（见下）**3 棵可直接回收**
  （`drive/blueprint-chan`、`drive/dispatcher-ins`、`drive/watch-notify`），
  其余 21 棵有真脏/未跟踪交付（点名见 design「复跑」）。
  磁盘：29 棵树共 **6.8 GB**，其中已合并分支的 24 棵 **6.2 GB**（`du -sk`）。
  在途 change 73 个、worktree 87 棵 ⇒ 现值 1.19×，memo 目标 ≤2× 当前不红，
  但「已合并 = 可回收」从未发生一次（见缺席证明），泄压阀为零。
- **memo §B6 已定修法**：`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:50-53`
  ——「drive 收编（merge done / change 归档）后自动 `git worktree remove`
  （判据：分支已合入 main 且无未提交文件）；每周一次 worktree 清点报告」。
- **缺席证明（双端，均对集成线 `integrate/tide`）**：
  `git grep -n 'worktree", "remove"\|worktree", "prune"' integrate/tide -- scripts/` ⇒ **rc=1 零命中**；
  `tide` 全部脚本只 `worktree add`（`scripts/tide-drive.mjs:476`），从不 remove。
  仓内唯一 remove 在 `lib/run-worktree.js:158`，属 run-workbench 域（platform 运行的工作台），
  与 tide drive 树的路径约定（`~/finddata/paas-tide-drive-<slug>-wt`）不重叠——不是可复用的现成件。
- **判据要防的假阳性（负向对照，实测）**：`worktree-hygiene` 已归档规格
  （`openspec/specs/worktree-hygiene/spec.md`）记录本机大面积 **stale 幻影**：
  工作树 `git status` 报改动、但文件内容已等于远端版本（checkout 停在旧提交造成）。
  实测：`drive/add-ops-bluepr` 的 `product-blueprints/ops.yaml` 是未跟踪文件（`??`），
  在 `integrate/tide` 上已存在 ⇒ 数它进脏会永久挡住回收。所以「无未提交文件」判据
  MUST 逐文件对 `hash-object` vs `<集成线>:<path>`，相等即幻影、不计脏。
  同时 `.facet-acp-sessions.json` 是 tide 自己的会话存储（tracked、每轮都写），
  MUST 排除，否则每棵已合并树都恒脏、回收永不触发——这是本提案最重要的负向对照。

## What Changes

1. **纯函数 `reclaimableWorktrees({ worktrees, isMerged, dirtyOf })`**（新文件
   `scripts/lib/worktree-lifecycle.mjs`，无副作用）：输入 worktree 清单
   （`{ path, branch }[]`）与注入口（`isMerged({branch})`、`dirtyOf({path, ref})`
   返回「真脏文件（已扣幻影与忽略面）`string[]`」），输出
   `{ reclaim: [{path, branch, reason}], keep: [{path, branch, blockers}] }`。
   `reclaim` 的判定 = 分支已合入集成线 ∧ 真脏文件为空 ∧ 目录在
   `~/finddata/paas-tide-drive-*-wt` 约定根内（越界树不自动删，只报）。
2. **`tide worktree sweep [--dry-run]` 动词**（接线在 `scripts/tide.mjs` 的新子命令 +
   新脚本 `scripts/tide-worktree-sweep.mjs`，读 `git worktree list --porcelain` 与
   `git merge-base --is-ancestor` 作两个注入口）：对 `reclaim` 集执行
   `git worktree remove`（不 `--force`），保留分支 ref；`keep` 集逐棵打印点名阻塞项
   （真脏文件前 3 个），使「为什么没回收」可读。
3. **drive 收编后自动扫**：`scripts/tide-drive.mjs` 在每轮结尾（`planned.length` 处理完后、
   非 dry-run）调用一次 sweep—每轮最多删 5 棵（限速，避免一轮把机器打满 IO）；
   任何异常只打警告不阻断 drive。
4. **TIDE_WORKTREE_AUTORECLAIM 默认关**：自动删目录是不可逆动作，首版默认只报告
   （`--dry-run` 等价），环境变量设为 `1` 才真删——与 `tide-cancel` 的显式确认风格一致。
5. **不碰** `lib/run-worktree.js` 的 run-workbench 域、不删非 `paas-tide-drive-*` 树、
   不删分支 ref。

## Impact

- 代码面：`scripts/lib/worktree-lifecycle.mjs`（新）、`scripts/test-worktree-lifecycle.mjs`
  （新）、`scripts/tide-worktree-sweep.mjs`（新）、`scripts/tide.mjs`（子命令接线）、
  `scripts/tide-drive.mjs`（轮尾调用）。
- 状态面：无 schema 变更；sweep 结果只打印 + 一条 `wave_events`
  （kind=`drive.worktree_sweep`，detail 含 reclaimed/kept 计数）供 `tide status` 读。
- 行为面：默认零删除（报告模式）；`TIDE_WORKTREE_AUTORECLAIM=1` 时每轮最多删 5 棵
  已合并且真净的 drive 树。分支 ref 保留，`git worktree add` 可随时拉回。
- 基线锚点：本地 HEAD=`444987dd503bd3bfa945b7b2234c8c3397cca550`；集成线
  `integrate/tide`=`33aafb736f1c389f96f29831756d1ad9c451e38e`（本地 HEAD 是其祖先，
  `git merge-base --is-ancestor` rc=0）。**`origin/main` 落后本工作线**（`main`=`fadca1377`、
  `origin/main`=`85ee4de47`，本地 HEAD 均不在其中），所以本提案判「合入」用集成线而非
  main——memo 原文的「已合入 main」按其运行语义应指 tide 的合并落点，见 design D2。

## 判据

- `node --test scripts/test-worktree-lifecycle.mjs` rc=0，覆盖四类负向对照：
  ① 分支未合入 ⇒ keep；② 真脏文件存在 ⇒ keep 且 blockers 点名它；
  ③ 幻影脏（hash 等于集成线）⇒ reclaim；④ 目录越界（不在约定根）⇒ 不回收、只报。
- `node scripts/tide-worktree-sweep.mjs --dry-run` 在本机 rc=0，输出 3 棵可回收
  （`blueprint-chan`/`dispatcher-ins`/`watch-notify`）+ 21 棵 keep 各带阻塞原因——
  与 design「复跑」的真实输出一致（真脏计数可复现）。
- `npx openspec validate add-worktree-lifecycle --strict` rc=0。
