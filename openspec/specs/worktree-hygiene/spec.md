# worktree-hygiene Specification

## Purpose
TBD - created by archiving change harden-coding-infrastructure. Update Purpose after archive.

## Requirements

### Requirement: Worktrees are classified liveness-first, and stale phantom dirt is not dirt

worktree 卫生检查 SHALL 按存活度分类每棵登记的树：**DEAD**（目录已不存在）、**越界**（不在约定根内）、**LIVE**（干净且有相对远端独有的提交）、**未推**（有未推送提交）。分类与回收 SHALL 复用既有 `check_worktree_hygiene` 的判据，不得另起一套。

判定一棵树的「未提交改动」时，SHALL 区分**真改动**与 **stale-checkout 幻影**：对每个改动文件，比较其 `git hash-object` 与 `<远端跟踪分支>:<path>`——相等即工作树内容已是远端版本（本机 checkout 停在旧提交造成的幻影），MUST NOT 计入脏、MUST NOT 阻止回收、MUST NOT 作为"有改动"上报。卫生报告 SHALL 单列幻影条数，使"52% 未提交是假的"这类事实可见。

#### Scenario: 幻影不计脏

- **WHEN** 某树的 `git status` 报 N 个改动，但逐文件 hash 与 origin/main 一致
- **THEN** 该树判为干净（幻影 N 个单独列出），可回收、不视为有未提交

#### Scenario: 真改动仍计入

- **WHEN** 某树某文件的 hash 与 origin 不同
- **THEN** 计入真改动，树判 LIVE/未推，不被误回收

#### Scenario: 生成物造脏不挡回收

- **WHEN** 某树只差生成物（`graphify-out/`、`.pyc` 等被过滤后缀）
- **THEN** 不视为活，回收不被阻塞（沿用既有过滤）

### Requirement: The main checkout is a read-only base; edits go through a worktree

主 checkout（`main` 分支的根检出）SHALL 作为**只读基座**：其工作树相对远端跟踪分支存在非幻影改动、或本地 `main` 与 `origin/main` 有分叉时，卫生/提交前置 SHALL **阻止在该 checkout 上提交**，并指向「开一个 worktree 提交」（既有 `EnterWorktree` / `git worktree add`）。

理由：今天两次提交落到落后 16 提交的旧故事实证明——在主 checkout 上提交会把历史推回干扰共享分支。记忆里多会话协定第 4 条（遇分叉用 worktree）是**建议**，本要求把它升为**闸**。

#### Scenario: 主 checkout 有分叉时拦住提交

- **WHEN** 用户在主 checkout 且 `origin/main..HEAD` 非空（或工作树有非幻影改动）时尝试提交
- **THEN** 提交前置拒绝，提示开 worktree，并给出 worktree 路径约定

#### Scenario: 干净的主 checkout 不阻塞只读操作

- **WHEN** 主 checkout 无分叉、无非幻影改动
- **THEN** 拉取、查看、跑只读检查照常，不产生"必开 worktree"的噪音

### Requirement: Out-of-bounds worktrees are reported for reclamation, never silently kept

登记在工作区约定根之外的 worktree（如 `/private/tmp/*`）SHALL 被识别并**点名上报**为越界，供回收；系统 MUST NOT 把越界树当作正常在册状态静默保留。回收 SHALL 保留分支 ref（`git worktree remove` 只删目录、ref 留 `.git`），带未推提交的树可安全回收并可 `worktree add` 拉回。

#### Scenario: 越界树被点名

- **WHEN** 一棵登记树落在约定根之外
- **THEN** 卫生报告列为越界并计入待整改，不在"健康在册"里

#### Scenario: 回收保留 ref

- **WHEN** 回收一棵有未推提交的越界树
- **THEN** 其分支 ref 仍在 `.git`，可重新 `worktree add` 复原
