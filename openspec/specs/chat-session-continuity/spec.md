# chat-session-continuity Specification

## Purpose
facet chat 的会话连续性 SHALL 与工作目录解耦：会话状态全局可查（按 workdir 索引），`tide ask` SHALL 能按任务记录自动落位 worker 的会话目录，worktree 里 SHALL 不残留会话状态文件。

## Requirements

### Requirement: 会话状态存储与工作目录解耦

facet chat 的 session store SHALL 位于用户主目录（`~/.facet`）并按规范化 workdir 路径索引（workdir → sessionId），MUST NOT 依赖会话工作目录内的文件存在。`--resume [sid|last]` 与 ACP adapter 的会话 reattach SHALL 从全局 store 解析会话，解析结果 MUST 与迁移前一致（同 workdir 同会话继续，不新开会话）。

#### Scenario: 在 worktree 里开会话后换目录续问
- **WHEN** 用户在 git worktree X 里跑 `facet chat --pack … --json` 得到会话，随后在任意目录执行 `facet chat --resume last --work X --json`
- **THEN** 续接的是 X 里的原会话（同一 sessionId、上下文连续），且 worktree X 内未产生 `.facet-chat-session.json` 之类的状态文件

#### Scenario: 老格式状态文件迁移
- **WHEN** 升级后某 workdir 仍残留旧 cwd 内 store 文件
- **THEN** 首次解析时读旧文件、迁入全局 store（读一次即成），此后行为与新格式一致；迁移 MUST NOT 丢失既有 sessionId

### Requirement: tide ask 按任务记录自动落位

任务记录（wave ledger task）SHALL 持久化 worker 的 runCwd（派发时已知），`tide ask <taskId> "text"` SHALL 用该 runCwd 起会话，MUST NOT 默认落到 tide 仓根。无记录 runCwd 的旧任务 SHALL 如实报告「无 runCwd，用 --cwd 指定」，MUST NOT 静默用错误目录续接。

#### Scenario: ask 不需要 --cwd
- **WHEN** 用户对一个有 runCwd 记录的任务执行 `tide ask <taskId> "为什么 blocked"`
- **THEN** 续问发生在该任务的 worktree，命中原 worker 会话（transcript 同目录），无需用户传 --cwd

#### Scenario: 旧任务无 runCwd
- **WHEN** 用户对升级前派发、无 runCwd 字段的任务执行 ask
- **THEN** 命令报错并提示 `--cwd`，而不是在错误目录新开会话静默答非所问
