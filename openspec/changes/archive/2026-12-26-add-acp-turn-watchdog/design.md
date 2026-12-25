# Design: add-acp-turn-watchdog

## Context

`AgentSession` 是一个 ACP stdio 会话，回合 = 一次 `session/prompt`。今天这条 RPC 没有期限
（`agent-runner/harness/acp.js:556` 的 `timeoutMs = 0` 默认 + `:864` 不传参），
唯一的收尾在 20/40 分钟之外，而且**不是取消**（`server/tide-dispatch.js:551-566` 只停止等待）。
同时，看门狗这件事在仓里**已经有了**（`packages/facet-kernel/src/session-supervise.js`），
只是挂在 `--runner acp` 上，而 fleet 默认走 `facet chat`。

所以这不是「造一个新机制」，是「把已有的判定语义补到默认车道，并让结算原因能被读到」。

## Goals / Non-Goals

- Goal：任何 ACP 回合在「无进展」达到阈值后被**真的取消**，并在分钟级结算出一个**可区分**的原因。
- Goal：判定与 `pulseCount` 共用一套进展语义（思考是进展，静默不是）。
- Goal：supervised 路径不被两套钟同时切（归属唯一）。
- Non-Goal：不做分级恢复（supervisor 已经有五级 tier，本 change 不重写它）；
  不改 20/40min 的进程级兜底；不给 dsh harness 加钟。

## Decisions

### D1：钟放在 **adapter 的 `turn()`**，不放在 kernel session，也不放在 tide

- adapter 是唯一同时看得见 `session/update` 流与 `#request` promise 的地方，而这两样正是
  「有没有进展」与「要不要取消」的判据。放在别处就得把更新流再转发一次（第二个真相）。
- adapter 被两条路共用：`facet chat`（`facet/cli/facet.js:5936-5937` 自述 adapter 类是 host 的
  `agent-runner/harness/acp.js`）与 tide 的 raw-acp runner。**一处改动覆盖默认车道**。
- 放在 tide 只能救 tide，救不了 `facet chat` 的独立使用与 `run`/REPL 路径。

代价：adapter 变成「有政策的 adapter」。处置：政策全在 env 里、默认值写死、`off` 可关，
并且 supervised 路径显式把自己那份关掉（D3），所以 adapter 的政策只对**没人看管**的回合生效。

### D2：三个阈值而不是一个，因为「慢」有三种形状

| 形状 | 判据 | 默认 | 依据 |
|---|---|---|---|
| 真静默 | 无任何 `session/update` | `ACP_TURN_STALL_MS`=5min | 与 supervisor `stallMs` 同值，操作者只需记一个数 |
| 长工具 | `tool_call` 未闭合 | `ACP_TURN_TOOL_STALL_MS`=20min | 与 supervisor `toolStallMs` 同值；长构建不是停摆 |
| 长思考 | 有脉冲但永不收尾 | `ACP_TURN_MAX_MS`=60min | 与 supervisor `totalBudgetMs` 同值；这是长尾，不是主路径 |

一个阈值必然二选一地错：定 5min 会杀长构建，定 20min 会让静默拖 20 分钟。三个值各自对应一种
可观测形状，且都能被夹具单独驱动（这正是判据里三个负向对照的来源）。

### D3：时钟归属唯一——supervised 路径把 adapter 钟关掉

`agent-runner/acp-task-runner.js` 的 supervisor 已经有 tier 阶梯（nudge→resume→restart），
它自己会用 `cancel` + `cancelGraceMs` 收尾。若 adapter 也开钟，两者的阈值一旦不同就会出现
「adapter 先 cancel，supervisor 以为收到一个可重试错误，于是重启」——一次静默花两次钱。

处置：`adapterSupervisor` 门面转调时传 `stallMs: 0, hardCapMs: 0`（显式关）。
`turn()` 的语义因此是：**参数 > env > 默认**，参数为 0 表示「这条回合不归我管」。

### D4：`TURN_STALLED` 是 code，不是文本

今天 tide 判「环境级失败」靠两样：文本正则 `envKillByText`（
`scripts/tide-run-backlog.mjs:2794`）与结构判据 `envKillByStructure`（无 result 行 + worktree 零增量）。
后者对**静默**恰好为真（静默 = 零增量），于是静默会被当成环境抖动、重试 `ENV_KILL_ATTEMPTS` 次，
每次再静默一遍。这就是「25 分钟无回报」的乘法项。

处置：失败必须带 `code`，从 adapter 一路到 tide 的判定点。链路上今天断在 facet chat
（抛异常、只打印人读文本），所以本 change 必须补 `--json` 的结构化失败信封
（`{ok:false, error:{code,message}}`），否则 tide 侧拿到的还是文本。
**这是一条端到端约束，不是两个独立改动**：没有信封，code 到不了判定点。

### D5：`turn_stalled` 是新的 settle reason，与 `turn_timeout` 并列而非替换

`turn_timeout` 表达的是「我们不再等了」，`turn_stalled` 表达的是「代理确实没在动」。
把两者合并会让「20 分钟干了活被切断」重新变成静默的一种，等于把本条 change 的证据力抹掉。
`settleReasonLabel`（`server/tide-convergence.js:278` 一带）各给一行中文。

### D6：默认值照抄 supervisor 的数字，但**不 import 它**

`DEFAULT_LIMITS` 是 kernel 的常量；adapter 在 `agent-runner/`，两者分层不同
（kernel 的注释自述「host-agnostic，MUST NOT use child_process/fs」）。数字相同是**约定**，
由测试钉住（断言两处默认值相等），不靠 import 制造一条反向依赖。

## Risks / Trade-offs

| 风险 | 处置 |
|---|---|
| 脉冲钟误杀「长命令无更新」 | 工具钟 20min + 只在 `tool_call` 未闭合时启用；判据里两臂都测 |
| hard cap 与 tide 兜底重复 | hard cap 60min > tide 20/40min，正常车道碰不到；它只服务 `facet chat` 独立使用 |
| `off` 拼写与 `envInt` 的 `n>0` 冲突 | 新增 `turnClockFromEnv()` 显式处理 `off`/`0`/空，其余按 `envInt` |
| facet chat 的结构化信封改变既有消费者行为 | 只在 `--json` 且**失败**时新增一行；成功行形状不动（tide 只读成功行的 `stopReason`） |
| 取消后 agent 不收敛 | `cancelGraceMs` 之后无条件以 `TURN_STALLED` 结算；`releaseSession` 仍在 `finally` 里兜底 |
| 与 `add-tide-work-pool-ordering` 同波冲突 | 两条改不同文件集（本条动 adapter/facet/runner/convergence；那条动 ledger/pool/drive/task-plan）；唯一交叠是 `tide-run-backlog.mjs`，分属不同函数（失败分支 vs 建卡分支） |

## Migration

1. 先落 adapter 的钟 + 测试（纯增量，默认值即生效；`off` 可立刻回滚）。
2. 再落 facet chat 的失败信封（仅失败路径新增一行）。
3. 最后落 tide 的判定（结构化 code 优先、`turn_stalled` 入库）。
4. 回滚：`ACP_TURN_STALL_MS=off ACP_TURN_MAX_MS=off` 把钟关掉，行为回到今天；
   信封与 `turn_stalled` 对老回合无影响（老回合没有该 code）。

## Open Questions

（无。）
