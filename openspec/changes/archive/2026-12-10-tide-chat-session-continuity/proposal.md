# Proposal

## Why

facet chat 的会话连续性目前以 **cwd 为键**：`.facet-chat-session.json` 与 `.facet-acp-sessions.json` 都写在会话工作目录下（facet.js:5179-5187）。这有两个实测后果：① worker 在 git worktree 里开会话，会话状态文件成为 worktree 里的未跟踪垃圾（`paas-tide/.facet-chat-session.json` 已被 git status 抓到）；② `tide ask` 无法知道 worker 当时的 cwd——任务卡按设计不携带执行面地址（tide-task-card.js:4），ask 只能默认 REPO 起会话（tide.mjs:254），而 ACP 续接要求同 cwd 才命中 transcript（`~/.claude/projects/<cwd>/<uuid>.jsonl`），于是「续问 worker」经常接不上，技能文档只好甩一句「去 worker 的 cwd 用 facet chat --resume last」——断点甩给了用户。上百台机器规模下，每个 worker 一个 worktree，这个摩擦按任务数线性放大。

## What Changes

- 会话状态从 cwd 迁到 `~/.facet`：session store 按 workdir 路径索引（key = 规范化 workdir → sessionId），`--resume last` 与 ACP adapter 的 reattach 都从全局 store 解析，不再依赖 cwd 里的文件。
- 任务台账记下 worker 的 runCwd（dispatch 时注入，task 记录新增字段）：`tide ask` 自动用任务的 runCwd 起会话，无需 `--cwd` 手动传；resume 命中失败时报告「该目录无此会话的旧 transcript」而不是静默新开会话。
- worktree 里不再产生会话状态文件（一次性迁移：老 cwd 文件读一次转全局 store后可留可删）。

## Capabilities

### New Capabilities
- `chat-session-continuity`: facet chat 会话状态的存储位置与工作目录解耦——resume 与 ACP reattach 全局可查、ask 可按台账自动落位，worktree 零状态残留。

### Modified Capabilities

（无——`facet chat --resume` 的用户面语义不变，只改存储与解析路径）

## Impact

- `facet/cli/facet.js`：facetChatSessionStore/resolveChatSessionId 改全局 store 按 workdir 索引
- `task-engine.js` / wave ledger：task 记录新增 runCwd 字段（dispatch 注入）
- `scripts/tide.mjs`：ask 用任务 runCwd
- 技能面：tide-ask 技能删「去 worker 的 cwd」兜底段（fetch 不再需要）