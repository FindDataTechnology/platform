# 续问的会话解析与错误码（agent 用）

`SKILL.md` 只给命令与三种用法；这一份是 session 解析顺序、目录解析与失败码。

## 会话 id 从哪来（`scripts/tide.mjs` 的 `ask`）

按顺序取第一个可用值：

1. 事件 `task.session` 的 `detail.facetSessionId`（facet runner 在回合结束时写入）；否则
2. `task.gate.facetSessionId`；否则
3. `task.facetSessionId`；否则
4. 显式 `--session <sid>`。

拿到就 `facet chat --resume <sid>`，接回**同一个 worker 会话**。都取不到时 CLI 不猜：打印「该任务无记录 sessionId」，并给出两条路——到该 worker 的目录里 `facet chat --resume last`，或 `--session <sid>` 显式指定。

## 落点目录（`resolveAskWork`）

1. 显式 `--cwd` 永远优先（操作员覆盖），`path.resolve` 后使用；
2. 否则用派发时记在卡上的 `runCwd`（`card.source.tide.runCwd`）；
3. 两者都没有 → `TASK_RUN_CWD_MISSING`，**不猜目录**（猜成 tide 仓会静默开到另一段会话），要求 `--cwd <worker 的 worktree>`。

目录不存在（worktree 已删）→ CLI 直接拒，提示用 `--cwd` 指定实际目录。

## `--harness` 的域

- `tide ask --harness` = **harness / tide 通道名**（`dsh`/`acp`/`doubao`/`claude`/`codex`/`doubao-cdp`…），不限于 `dsh|acp`。不传时用 `FACET_HARNESS` env 或配置 priority 的首个本机可用项（通常 `doubao-cdp`/`doubao-acp`）。经 `canonicalHarnessName` 归一（`doubao`→`doubao-cdp`、`claude`→`claude-acp`），再由 `facetHarnessName` 映射为 facet catalog 名（`doubao`/`claude`/`codex`/原样）透传 `facet chat --harness`。
- `tide dispatch --harness` = **worker 通道名**（同一套别名，`doubao|claude|...`）。
- `--model` 同样透传给 `facet chat`。

## 参数拼装（`facetChatArgs`）

唯一构造器：`[launch.prefix..., "chat", "--harness", harness, (--json), (--work), (--resume), (--model), (--pack), (--agent), "--prompt", text]`。`FACET_BIN` 可以是 PATH 上的可执行（`facet`）或打包入口（`…/facet.js`）——后者用 `process.execPath` 起。

## 错误码

| code / 输出 | 含义 | 处置 |
|---|---|---|
| `TASK_RUN_CWD_MISSING` | 升级前派发的任务没有 `runCwd` | `--cwd <worker 的 worktree>` |
| 「会话目录不存在」 | worktree 被删 | `--cwd <实际目录>` |
| 「无记录 sessionId」 | acp runner 非 facet，或回合未产会话 | `--session <sid>` 或到 runCwd 里 `facet chat --resume last` |
| `no task <id>` | taskId 写错 | `tide list --all` 找行尾括号里的 id |

## 续问之后

worker 的回复照常影响它自己的树与台账。要它重新过 gate：等它继续跑，或按需重派；`tide ask` 本身不会重跑 gate，也不会改台账状态。

## 追问操作手册（正文骨架的完整版）
### 什么时候用
- gate blocked / unknown：先弄清原因，再决定重派还是人工修。
- worker 干到一半停住（回合超时、会话断开）：续上同一会话让它接着做。
- 已完成产物要小修补：不值得重开波次。

### 失败了怎么办
- 「无记录 sessionId」：用 `--session <sid>` 显式指定，或到 runCwd 里 `facet chat --resume last`。
- 「会话目录不存在」/ 任务无 runCwd：用 `--cwd <worker 的 worktree>` 指定实际目录。

### 参数与歧义
`<taskId>` 必填（缺省从最近 tide list/status 输出推断）；`--harness` 缺省 acp；`--cwd` 缺省取任务 runCwd。多任务同时跑且 taskId 不明确 → `tide list --all` 列候选让用户选，不要猜。
