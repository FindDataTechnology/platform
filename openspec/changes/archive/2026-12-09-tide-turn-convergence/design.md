# Design

## Context

派发链现状（`server/tide-dispatch.js`）：`claimTask → startTask → runner.runTask → settleTask(reason:"ok")`。`AcpTaskRunner` 一个 attempt 一个 session、一轮 `session/prompt`，`finally` 排空并 `releaseSession`。ACP adapter（`agent-runner/harness/acp.js`）在 `turn()` 里收集 `agent_message_chunk` 文本，空文本抛 `-32005`，其余正常返回——**返回值的唯一「成功」证据就是非空文本**。

真实失败形态（本机复现，2026-12-09）：claude-code-acp 收到任务后回一句「我先看看仓库…」即 `end_turn`，工具一次没调、文件一个没改。adapter 认为回合正常（文本非空），派发记为 ok。闸门阶段才看到「白名单 0 变更」——但那时任务已 `ready`，波次把它当作已尝试的单元，读者无法区分「跑了但没交付」与「做完了」。

另一处噪声：claude-code-acp 对 SDK 的 `system` 未知子类型（`thinking_tokens`）逐条 `logger.error("Unexpected case: …")`；adapter 以 `stdio: inherit` 启动子进程，把它原样放大进 runner 日志，一轮几十行。

既有约束：
- `TERMINAL_REASONS` 是**封闭**终止词表（`lib/turn-claim.js`），`settleTask` 只接受词表内的 reason；`SCRIPTS/test-turn-claim.mjs:82` 钉住数组形状。
- 任务状态机（`TASK_STATES`/`TASK_TRANSITIONS`）与闸门归 `lib/wave-ledger.js` + `server/tide-gate.js`；`ok` 落 `ready`（`done` 只能由闸门 pass 产生）。
- `prompt/turn` 协议由 ACP 固定：一条 `session/prompt` → 一个 `stopReason`。本 change 不动它。
- `deliverable` 只有派发侧看得见：runner 拿不到工作区状态，工作区的 git 事实只能由持有 `cwd` 的派发侧探测。

## Goals / Non-Goals

**Goals**
- 回合结束证据化：`stopReason` + 交付观察 + 任务声明三件套，判据纯函数、可单测。
- 不收敛**同一 attempt 内续跑**（不重新 claim、不涨 attempt），轮数有上限、可配置、可回滚。
- 耗尽仍不收敛 → `incomplete`（与 `interrupted` 同族：落 `ready`、不进失败分母、读面「未跑完」）。
- 每轮收敛理由与交付观察落 `task_events`，排障不靠猜。
- ACP 未知 subtype 静默；agent 侧已知良性噪声按 kind 计数，不逐行放大。

**Non-Goals**
- 不做「质量」判定：收敛只回答「这一轮有没有真实交付」，质量仍归 `runTideGate`（CI/验收/openspec/白名单）。
- 不修 vendored `claude-code-acp`（`node_modules` 内的 `unreachable()` 打印），只让 adapter 不放大它。
- 不新增任务状态、不改 ACP 回合协议、不改闸门判定。
- 不做「文本分类/语义判断」——文本在此判据里**不是输入**。

## Decisions

**D1 — 判据三输入、零文本：`classifyConvergence({ stopReason, deliverable, declaration })`。**
理由：假成功的定义就是「文本非空但没交付」；任何以文本为输入的判据都会重现这个 bug。文本只作为续跑提示词的「上一轮进度」材料，不参与判定。判定表：

| stopReason | 交付观察 | 声明 | 判定 | reason |
|---|---|---|---|---|
| 任意 | `observed:true` | 任意 | converged | `deliverable_observed` |
| `end_turn` | `observed:false` | required | **not_converged** | `opening_only_no_deliverable` |
| `end_turn` | `observed:false` | none | converged | `declared_no_deliverable` |
| `max_tokens`/`max_turn_requests`/`refusal` | 非 true | 任意 | not_converged | `ended_prematurely` |
| `end_turn` | `observed:null` | required | inconclusive | `deliverable_unobservable` |
| 缺失/未知 | — | — | inconclusive | `stop_reason_missing` / `stop_reason_unknown:*` |
| `cancelled` | — | — | inconclusive | `cancelled`（派发侧已先结 cancelled） |

`observed:true` 压过一切（包括 `max_tokens`）：判据回答「工作区里有没有真交付」，半成品也算「有东西落地」，质量由闸门判。这是刻意的分工，不是漏判。

**D2 — 交付观察用一次 git 读，探不到就 `inconclusive`，绝不判失败。**
`probeDeliverable({ cwd, baseSha, fileWhitelist })`：
- `git status --porcelain --untracked-files=all` 取全部改动（含未跟踪）；
- `git diff --name-only <baseSha>`（工作树 vs 基线，覆盖已提交+未提交）与 `git rev-list --count <baseSha>..HEAD`（分支领先提交数）；
- `observed = 白名单命中 > 0 || commits > 0`；`anyFiles`/`commits` 原样进 evidence。

非 git 工作区 / cwd 不存在 / git 不可用 → `observed:null`。派发对 `inconclusive` **按既有行为 settle ok**（degrade open，与本仓「能力缺失不拒绝」同一纪律）：把「判不了」变成 `incomplete` 会让没有 git 的宿主（或镜像缺 git）全线失败，代价远大于收益。真实 tide 任务都在 git worktree 里，探测是可用的。
- 备选：先快照再 diff（避免旧脏改动被当本轮交付）——拒绝。tide 的续跑语义本来就承认「上一轮进度」是真实进度；按「工作区是否满足交付」判，比按「本轮是否新增」判更稳定，也少一次读。
- 备选：只认白名单精确路径（与闸门 `whitelist.includes` 同规则）——采纳。glob 另立规则会让收敛与闸门对同一工作区给出不同答案。

**D3 — 续跑在同一 attempt：轮是回合单位，attempt 仍是 claim 单位。**
`AcpTaskRunner.sessionKey(taskId, attempt, round)`：round 0 保持旧 key（`task:<id>:<attempt>`），续跑轮为 `task:<id>:<attempt>:r<round>`。每轮仍是「一个 session、一轮 prompt、finally 释放」，teardown 契约不变；续跑提示词自带上一轮末尾输出与观察。理由：重新 claim 会涨 attempt，把「同一任务的一次尝试」拆成多次，破坏 `attempt` 的语义与重复派发仲裁；而让 session 跨轮存活则要改 `finally` 释放契约（取消/异常会漏 session）。
- 备选：同 session 续轮（上下文更省）——拒绝如上；上下文损失由提示词里的进度摘要补偿。

**D4 — `incomplete` 并入既有终止词表，不新增状态。**
`TERMINAL_REASONS` += `"incomplete"`，`NOT_A_FAILURE` += `"incomplete"`，`SETTLE_TARGET.incomplete = "ready"`（与 `interrupted` 同目标）。读面用 `settleReasonLabel("incomplete") === "未跑完"` 区分「被外部打断」与「跑了没跑完」；`task_events` 的 `task.convergence` 明细给出每轮依据。`deriveClaimState` 把该 reason 归入 `dead`（已关闭、非 ok）。
- 备选：复用 `interrupted`——拒绝：那会让读面无法区分「外部打断」与「收敛失败」，而这正是本 change 要消灭的「静默」。

**D5 — 轮数上限与回滚开关。**
`convergenceRounds` 默认 `TIDE_CONVERGENCE_ROUNDS`（缺省 3，夹在 1..10）；`0` 表示关闭判定（一轮、按旧行为 settle ok）。耗尽即 `incomplete`；每多一轮都是真实模型调用，默认 3 是「开场白 → 续跑 → 再续跑」的经验上限。

**D6 — 任务声明 `deliverable: "required" | "none"`。**
放进 `source.tide`（`TASK_FIELDS.deliverable`），默认 `required`；`none` 的问答类任务允许空白名单（否则只能填假路径，声明就失真），提示词改为「本任务不需要文件交付」。声明只影响判据，不影响闸门（闸门对空白名单仍判 unknown）。

**D7 — ACP 噪声两层处理，且都不改「已知事件」路径。**
- 我方解析层：`#onUpdate` 对未知 `sessionUpdate` 子类型直接返回（不打印、不计数进日志）；计数器 `ignoredUpdateKinds()` 供观测。
- agent 进程层：`stdio` stderr 改为 pipe + 逐行读；`Unexpected case: {…"type":"system"…}` 这类**已知良性**行按 `system.<subtype>` 计数，只在首次告警一次；其余 stderr 照旧转发（不静默真实错误）。理由：`thinking_tokens` 是 SDK 的元数据消息，claude-code-acp 自己会继续跑；逐行打印是它的缺陷，adapter 的职责是不放大。

## Risks / Trade-offs

- **续跑成本**：每轮一次真实模型调用；默认 3 轮最坏 3×。以「假成功烧掉整条波次」换「多两轮 token」，净收益为正；开关 `TIDE_CONVERGENCE_ROUNDS=0` 可即时回滚。
- **探测误判为「已交付」**：共享/脏 worktree 里的旧改动会被当作交付（D2 备选已讨论）。收敛不是质量判据，闸门仍会按白名单/CI 判；误判的代价是少一次续跑，不是假绿。
- **探测误判为「未交付」**：只改了白名单外文件的任务会被判不收敛，多跑两轮后 `incomplete`——但它本来也过不了闸门的白名单检查。可接受。
- **`incomplete` 进词表**：`scripts/test-turn-claim.mjs` 的封闭集 pin 需要同步更新（本 change 内改）。turn 级 claim 不会产生该 reason；只有任务派发会写。
- **stderr 过滤**：只丢弃 `type:"system"` 的 `Unexpected case` 行，其余（含未知 `type`）仍转发；若上游把真实失败也塞进 system 消息，会少一行噪声、但回合仍会以 stopReason/错误暴露。

## Migration Plan

纯增量：无数据迁移。`incomplete` 只出现在新结算行；旧行 reason 不变。回滚 = `TIDE_CONVERGENCE_ROUNDS=0`（代码保留），或回退 `tide-dispatch.js` 的闸门段。

## Open Questions

- 读面（web 任务页）目前没有 tide task 行；本 change 只提供 `settleReasonLabel` 与 evidence 形状，UI 接线留给读面 change。
