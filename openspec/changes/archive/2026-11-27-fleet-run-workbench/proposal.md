# Proposal

## Why

一个岗位允许并行推进多份工作时，它们必须各占一份工作目录——否则两份运行会互相覆盖彼此写出的文件，而覆盖是静默的。工作区在今天由部署统一决定（所有 worker 继承同一个 `cwd`），所以「并行」这件事缺一个物理前提。

同时，每次运行改了什么文件，现在没有任何归属：跑完只剩一个目录，无法回答「这份表是哪一轮哪一份运行写出来的」。而这恰好是日常事务里最常出、最难查的一类问题。

行业成熟做法已经把这两件事解决了：**每次运行一份独立工作目录**（有 git 时用 worktree，产物就是分支或 commit），**每回合由 git 快照生成变更摘要**。dsh 0.2.0-rc.2 已内置后者（`dsh-workspace-changes`：回合首尾对工作树做 git 快照，逐文件行数与 diff，无 git 时退化为「列出文件工具改过哪些文件」，零 token 成本）；前者只是一次 `git worktree add`。

因此本变更**不发明抽象**：把每次运行的工作目录接进来，把已装好的变更摘要挂上，剩下的交给 git。

## What Changes

- 每次运行拥有一份**独占工作台**，其地址与运行地址一一对应；工作台的生命周期绑到该次运行：认领落库之后、第一个副作用之前创建，运行终态关闭后按保留期回收。
- 工作台后端由平台判定，用户不选：目标目录在 git 仓库内 → `git worktree`（产物是分支/commit）；不在 → 普通目录（产物靠显式晋升：产出物、报数、入库）。两种形态对使用者的契约相同（隔离、生命周期、晋升出口）。
- 挂载 dsh 内置的 `@deepseek-ai/dsh-workspace-changes`，把每回合的变更摘要透出到平台运行台账与 WS：逐文件的路径、行数增减、以及该文件在本回合前后的对比。有 git 时覆盖 shell 改动；无 git 时列出文件工具改动的文件。
- worker 槽的 child `cwd` 改为按运行取工作台（今天所有 worker 共用一个），`workbench = off` 时逐字节走原路径。
- 工作台配额与孤儿回收：单份工作台的磁盘占用有上限，超限即截断并如实报；进程被强杀留下的 worktree 由 sweeper 在一个周期内收敛。
- `project-workspace`（用户手动切换的工作区）与运行工作台的关系：运行工作台是**运行级**的覆盖层，不改变用户选择的工作区偏好，也不改变聊天车道的 `cwd`。

## Capabilities

### New Capabilities

- `run-workbench`：一次运行的工作台契约——地址与运行一一对应、独占不可共享、后端由平台判定、生命周期绑定运行、配额与孤儿回收、无 git 时的晋升出口、变更摘要的归属。

### Modified Capabilities

- `worker-pool`：worker 槽的 child `cwd` 由部署统一值改为按运行的工作台；`workbench = off` 时逐字节不变；工作台随槽位归还而回收。

## Impact

- 代码：`lib/run-worktree.js`（新增）、`server/worker-slots.js`（spawn 处接 cwd 与工作台生命周期）、`server.js`（`workerSpawnParams.cwd` 允许按运行覆写）、`dsh-profile.js`（profile patch 挂 `workspace-changes` 一行）、`platform-workspace-changes-bridge.js`（新增，透出事件与摘要）、`server/routes/files.js`（工作台目录的只读检视根）。
- dsh 依赖：`@deepseek-ai/dsh-workspace-changes`（已在镜像的 dsh 树内，非新增第三方依赖）；需要 `subprocess` 能力，`dsh-base` 已挂 `dsh-subprocess-local`；镜像已装 git（`Dockerfile:42`）。
- 磁盘：新增一个增长点。生产已有两次「单盘余量被吃光触发驱逐」的实祸，配额与回收 MUST 与创建同批上线。
- 契约：`fleet-run-concurrency`（同工作区根 `openspec/changes/`）定义「并行份数」与「不得共享工作台」；本变更提供工作台的物理实现。两者联合验收。
- 不触：聊天车道的 `cwd`、用户的工作区偏好、记忆与身份路径、岗位唯一键。
