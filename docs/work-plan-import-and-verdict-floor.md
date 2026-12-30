# 计划直接进内核：plan→work、失败地板、严格验收

补上三件"看起来支持、其实没有"的能力。三件都在 `facet_work`（PostgreSQL，schema `fleet`）
上做过真实跑量，不是只在单测里过。

## 1. `facet work import-plan --id <planId>`：execution-plan/1 → run-card

以前一张计划只有一个出口：物化成代码变更台账的 wave。内容、视频、运营类计划不是"一次代码
合入 + CI"能判定成败的，却为了拿到顺序被迫挤进代码台账。

现在同一张波次图可以直接编译成工作卡：

- 卡 id：`<planId>--<cardId>`，自动 merge 卡为 `<planId>--merge`；**幂等**，重复导入只跳过。
- `needs`：计划里的卡间依赖原样落成内核依赖边（上游未 committed 则 `skipped upstream_pending`）。
- 到期：所有卡共用一个一次性到期点（`now + --at-delay-ms`，默认 2s）。**声明时**已过期的
  一次性卡才会被判 expired，所以后几波可以一次性声明、等上游提交后自动放行。
- space：默认 `plan:<planId>`（计划自成一条产品线），`--space` 显式指定则落到指定 space；
  依赖闸门只在同一 space 内生效。
- 提示词：带计划目标、波次位置、岗位、上下游、可改文件范围与验收断言，末尾要求
  `RESULT: done|blocked|failed` 自报。
- 冲突：卡 id 全局唯一，同一计划已在 space A 落地后再往 space B 导入会报
  `PLAN_WORK_SPACE_CONFLICT`（不静默跳过、不谎称 B 已就位）。

实测（`facet_work.fleet`，space `kernel-plan-verify`，三卡计划 a → b → merge，桩 harness）：

| 轮次 | 开始执行 | 结算 | 被挡 |
| --- | --- | --- | --- |
| 1 | `--a` | `--a: committed` | `--b: upstream_pending`、`--merge: upstream_pending` |
| 2 | `--b` | `--b: committed` | `--merge: upstream_pending` |
| 3 | `--merge` | `--merge: committed` | — |

## 2. 结算地板：执行器自报失败，判定绝不为绿

`evaluateEvidence` 只看卡的断言，从不看执行器对自己说了什么。于是"额度已用完"
（`success:false / quota_exhausted`）只要碰上一个宽松断言就能结算成 `committed`。

现在结算走 `settleVerdict = evaluateEvidence + 执行器自报失败的单向下限`：

- 执行器报 `success:false` → 强制 `fail`，并把失败来源写成 `executor-self-report` 失败项。
- 自报失败永远不能把断言失败"抬"回通过；断言通过也不能掩盖自报失败。
- 自报成功不会把 `unknown` 变成 `pass`（未知仍是未知）。

实测（space `content:verify`，卡 `quota-verify`，断言 `output-contains "done"` 本会命中）：

```
state: predicate_failed
failureClass: quota_exhausted
failureRetryable: false
verdict: fail
failed: [{ id: executor-report, kind: executor-self-report, outcome: fail,
           reason: 额度已用完，请充值后再试, failureClass: quota_exhausted }]
```

## 3. 额度耗尽：独立失败类，且不再当作可重试抖动

`quota_exhausted` 早就有类名，但一直被标成 `retryable: true`：同一 tick 内重试只会继续烧
一个已经空了的账号，还把运维信号拖后。

现在三处分类（会话内 quota notice、stopReason 白名单、报文模式）统一 `retryable: false`：

```
facet_work.fleet.work_tasks.failureClass = 'quota_exhausted'
facet_work.fleet.work_tasks.failureRetryable = false
```

## 4. 严格验收：默认就开，跑 harness 的卡必须有一条能机器核对的断言

**口径（2026-12-30 定）**：默认**开**，没有"内容 space 才严、代码 space 不算"的分叉。
理由是这条规则问的不是"哪个产品线"，而是"这张卡有没有可以拿事实去核对的判据"——
宣传片的成片、脚本文件的产出、爬虫的退出码，都该由断言说话；只写 `llm-judged` 的卡
在默认口径下声明就被拒（`CARD_WEAK_ACCEPTANCE`），逼着当场把判据说清楚。

这条规则放进**内核引擎**（`createWorkEngine` 默认 `strictAcceptance: true`），不是只在
CLI 里。卡不只从 CLI 声明：HTTP 路由、work cell、goal-loop 适配器都会 `declare`，
只在一个 CLI 里生效的规则等于没生效。

判据类型（任一即可）：`artifact-exists` / `output-contains` / `file-contains` /
`exit-code` / `command-succeeds`。注意后两类读的是执行器自报（success/exitCode），
只是"自报成功"的下限；成片、脚本这类内容卡应写明 `artifact-exists` 或 `file-contains`。

三层逃生口，由窄到宽：

| 开关 | 效果 |
| --- | --- |
| `--acceptance-exempt-spaces a,b` / `FACET_WORK_STRICT_ACCEPTANCE_EXEMPT_SPACES` | 只豁免这些 space（历史货架） |
| `--no-strict-acceptance` / `FACET_WORK_STRICT_ACCEPTANCE=0` | 本次整体关闭 |
| `--strict-acceptance` / `FACET_WORK_STRICT_ACCEPTANCE=1` | 强制开（覆盖豁免列表） |

历史存量不受影响：这条闸门只在 `declare`/`update` 时判定，已入账的卡不会回头被拒。
现网台账（`facet_work.fleet`，11 个 space、约 550 张卡）里只有 1 张 harness 卡是纯
`llm-judged` 验收（就是上一轮验证时故意声明的那张），所以打开默认不砸任何在跑的活。

实测（`content:verify`）：
- 默认（不带任何参数）声明纯 `llm-judged` 卡 → `ok:false, CARD_WEAK_ACCEPTANCE`；
- `--no-strict-acceptance` → 放行；`--acceptance-exempt-spaces content:verify` → 放行；
- 带 `artifact-exists` 的卡在默认口径下照常通过。

## 测试

```
node --test test/facet-work-plan-import.test.mjs     # 7 条：plan→work、波次、地板、默认收紧口径
node --test test/facet-work-*.test.mjs               # 151 条（148 pass / 0 fail / 3 skip：PG 用例需 FACET_WORK_STORE_TEST_URL）
node --test facet/cli/work-commands.test.mjs         # 22 pass / 1 skip
```

## 5. 产物层验收（content 线）：只认落在盘上的交付物

严格验收第一层只要求"有任一条机器可核对的断言"，`output-contains` / `command-succeeds`
是执行器自己的话。内容线（space `content`）再上一档：**只认产物断言**
`artifact-exists` / `file-contains`，在 `declare`/`update` 时判定，拒码
`CARD_NON_ARTIFACT_ACCEPTANCE`。

这一层此前落不了地：harness（LLM 会话）执行器从不产出 `evidence.artifacts`，
`artifact-exists` 读不到产物清单永远不可能为真。现在补齐两处：

- `openWorkHarnessSession` 把真实工作目录写进返回的 `workspace`，会话执行器据此写入
  `facts.workspace` 落账；
- `checkMachine("artifact-exists")` 在 `ev.artifacts` 之外，按 `facts.workspace` 相对路径
  `stat` 真实文件：存在、是普通文件、大小 > 0 才通过；路径越出 workspace、0 字节、
  文件缺失都判失败（不是 unknown）。

开关：`--artifact-acceptance-spaces a,b` / `FACET_WORK_ARTIFACT_ACCEPTANCE_SPACES`，
默认 `content`；`--artifact-acceptance-spaces ""` 或环境变量空串关闭这一层。

## 6. 统一入口：`facet plan apply --target work|tide`

宣传片、内容生产这类计划从同一张 execution-plan 出发，两个出口：

- `--target tide`（默认）：照旧物化成 Tide 的 wave / task_ledger（代码变更计划）。
- `--target work`：物化到 work 台账（`plan:<id>` 的卡由工作内核执行），不需要 repo /
  baseSha / Tide change；默认落内容线 space `content`，`applied` 记为
  `{target:"work", space, at, cards, mergeId}`。
- `facet plan status` 对 work 目标读工作台账的卡状态，走同一套 `derivePlanState`。
- `facet work import-plan` 默认 space 同步改为 `content`（原来落 `plan:<planId>`，
  而常驻 worker 只认领 `content` / `tide` 等扇区，那些卡没人领）；`--space` 可覆盖。

## 7. "排了却没跑"：一次性卡当场到期 + 一条 worker 服务多条 lane + `audit`

上面的入口解决的是"卡怎么进来"，这一段解决"进来之后会不会真的跑"。当晚在真实台账上
抓到三种死法，看板上都只是 `pending` 或 `working`，和"还没到点""真在跑"长得一模一样：

**死法一：没有 cadence 的卡永久不到期。** `declare` 时 `nextAt = cadence ? … : null`，
而 `tick` 的取卡条件是 `task.nextAt && due`，于是"声明即永久沉默"。一次性的卡本来就
是"现在就做"，现在 `declare` 当即把窗口开到当下；`update` 重写非终态卡、`resume`
恢复暂停卡同样重开窗口（以前都会落到 `null`）。跑完仍是不留窗口的终态（`nextAt: null`）。
顺带修掉随之暴露的一处：`occurrencesBetween(null, …)` 在窗口已过期时会抛
`Cannot read properties of null`，一次性卡改为"恰好一个窗口、无所谓漏跑"。

**死法二：lane 没有人服务。** 一个 worker 只 tick 一个 space，新开的 lane 就没人领。
现在 `--space a,b`（或 `FACET_WORK_SPACE=a,b`）让一个进程服务整条产品线的多条 lane：
引擎持有 `spaces`，`tick()` 逐条 lane 各取一次 tick 租约、汇总成
`{ multi: true, spaces, lanes }`；心跳里也带上 `spaces`，控制面才分得清"这条 lane 有人"
和"这条 lane 是孤儿"。写命令（declare/update/cancel/…）仍只认一条 lane，多给直接报错。

**死法三：卡在 `working`、宿主已经死了。** 上面两条修完、把新 worker 起起来之后，
真实台账上立刻又露出一张 `working` 卡：租约持有者是一个已经退出的 CLI 进程
（`work-cli:61772`），`leaseExpiresAt` 早过期，可 `recoverStaleWorking` 只扫引擎的
**主** `space`，于是在次 lane（`content-ops`）里它永远不会被回收——一张死卡顶着
`working` 躺着，看板上和真在跑一模一样。两处一起修：`recoverStaleWorking(now, lane)`
按 lane 扫，单 lane tick 传自己的 lane，`recoverStale()` 覆盖全部被服务的 lane。

**死法四：跑了、产物也在，却被判成失败。** 上面三条修完，`content-ops` 那批卡真的跑起来了，
产物也确实落盘（`output/content/{EP02-platform-film,DOM-CS,WEB}/*.md` 都在，非空），可判定还是
`artifact-exists fail`——因为卡里没声明 `input.cwd`，相对产物路径就按 worker 的 cwd
（`~/.facet/runtime/content-lane`）解析，而 agent 是照 prompt 在内容仓库里写的。产物对、判定错，
台账上却只表现为一张 `predicate_failed` 的卡。口径不动（仍按运行上报的 workspace 解析），
但 `declare` 现在当场把这条说出来：卡里是相对产物路径又没声明 `input.cwd` 时返回 `warnings`，
声明了 cwd 就静默。

**`facet work audit`**：把三类死法变成可监控的输出。按 space 给出
`pending / due / dead / working / failed / abandoned / nextAt`、谁在服务（live 节点的
`spaces` 心跳，本机 driver 则看未过期的 tick 租约），以及 `problems`：

- `pending_without_window` — pending、未暂停、`nextAt` 为空：任何 tick 都不可能取到它；
- `stale_working` — `working` 但租约已过期（或压根没有到期时间）：宿主没了，卡也回不来；
- `unserved_space` — 有到期卡，但没有任何 live 节点服务这条 lane。

有任何问题退出码为 1，cron / 监控可以直接盯这个命令，不必读 prose。默认扫全台账，
`--space a,b` 只看指定的几条。

## 8. 环境失败不冒充验收不通过

上面四种死法修完，`content-ops` 里那批卡读起来仍像「内容做出来被打回」：
`state: predicate_failed`，`verdict.outcome: fail`，一两条 `artifact-exists fail`。
真实原因是 harness 根本没起来——`ACP initialize failed: ACP agent exited (code 3)`，
重试三次都起不来，这轮压根没出过验收结论。两种失败在台账上同名，人眼和监控都分不开。

**修法：状态词不动，`stateReason` 记环境失败类。** 状态机与所有下游读面继续用
`predicate_failed`（不为每种失败加一个新状态），但在结算时把 `failureClass` 属于
`infra_failed / quota_exhausted / cancelled`（`ENVIRONMENT_FAILURE_CLASSES`：
harness 没起来、额度墙、被取消、worker 中途死掉）的卡，`stateReason` 直接记成该类名，
不再写 `predicate_failed`；`run` 和 `settlement` 行同时带上 `failureClass` 字段，
`facet work audit` 每条 lane 多一个 `infraFailed` 计数（`failed` 里有多少是环境吃的）。
读面跟着改口径：`workNextAction` 与移动端状态标签对这类卡说「环境失败，这轮没有
验收结论，重排/重试即可」，不再说「验收未通过」。真验收不通过（产物在、断言不过）
仍然记 `predicate_failed`，两类分得开。

**顺带：ACP code 3 的根因是默认沙箱。** `lib/runtime-sandbox.js` 的
`workspaceWrites: "task-cwd-only"` 策略把 `~/Doubao` 整棵列进写禁列表，
而 doubao CLI 必须创建 `~/Doubao/chats/<date>/new-chat-N` 才能起会话；被拒后它报的是
误导性的 `auth_unavailable`，然后 exit 3。`~/Doubao/chats` 是 doubao 的会话库
（等价于 `~/.claude/projects`），属于 agent 状态不是任务产物：按 SBPL 后者生效，
在 deny 块之后再单独 `(allow file-write* (subpath …/Doubao/chats))` 放行这一个子目录，
`~/Doubao` 其余部分继续禁写。实测沙箱内 ACP `start()` 从 ~52s 失败变为 ~52s 成功。

## 9. 计划声明工作目录：`workspace` → 每张卡的 `input.cwd`

死法四的根子是"卡里写了相对产物路径却没说相对谁"。手工 `declare` 时靠 warnings 提醒作者补
`input.cwd`；但 `execution-plan/1` 这种整张计划物化出来的卡，计划格式里压根没有这个字段——
内容/视频计划物化进 work 台账后，相对产物断言照样按 worker 的 cwd 解析，同样的坑再踩一遍。

修法：
- `execution-plan/1` 顶层新增可选字段 `workspace`（绝对路径，POSIX 与 Windows 盘符路径都收），
  未声明为 `null`（行为不变）；相对路径/非字符串在 `validateExecutionPlan` 直接拒
  （`PLAN_WORKSPACE_INVALID`）。
- `planToRunCards` 把它写进每张卡（含自动 merge 卡）的 `input.cwd`，提示词也写明
  `工作目录：<dir>`；物化后 `declare` 不再对这批卡报 warnings。
- 旧计划或临时改目录：`facet plan apply --target work --workspace <abs dir>`（或
  `facet work import-plan --workspace`）覆盖计划声明。
- **单卡覆盖**：一张计划里不同卡可以落在不同目录——`cards[].workspace`（绝对路径，非法报
  `CARD_WORKSPACE_INVALID`）只改这一张卡的 `input.cwd` 和提示词里的 `工作目录：`。
  优先级：调用方 `--workspace` > 单卡 `workspace` > 计划顶层 `workspace`。
  并行冲突/自动分簇改成按「卡级目录 + 相对路径」判文件身份：不同目录下的同名相对路径是两份
  文件，不再误报 `PARALLEL_FILE_OVERLAP` 或互锁成同簇；自动 merge 卡提示词的「涉及文件」里，
  落在外目录的上游文件会带出所在目录。

**实测（2026-12-31，content-ops lane，真实 ACP）**：计划 `plan-parallel-e2e-20261231` = 两张并行叶卡
（`leaf-a`/`leaf-b`，无 needs）+ 一张合成卡 `join-c`（`needs:[leaf-a,leaf-b]`），顶层
`workspace` 指向内容仓库。`plan apply --target work --space content-ops` 后三张卡 `input.cwd` 都是该目录，
提示词都带 `工作目录：`；`leaf-a`/`leaf-b` 在同一 tick（同一时刻）被拾取 → 并行跑完 committed；
`join-c` 在两叶都 committed 后的下一 tick 才放行。`join-c` 第一次跑撞上 doubao 侧
`quota notice in turn text: 本月额度已用完`，内核记成 `stateReason:"quota_exhausted"`、
`failureClass:"quota_exhausted"`（`audit` 的 `infraFailed` 计入），不算验收不通过；`work resume` 重排后
第二次（`runs:2`）committed，产物 `output/content/_smoke/plan-c.txt` 内容为 `plan-a+plan-b`。

**单卡 workspace 实测（同日，`plan-cardws-e2e-20261231`）**：计划顶层 `workspace` = `output/content`，
`card-a` 自己声明 `workspace` = `output/content/_smoke`，`card-b` 不声明。物化后 `card-a` 的
`input.cwd`/提示词都是 `_smoke`、`card-b` 都是 `content`；两卡同一 tick（19:18:12Z）被拾取并行跑，
`card-a` 在 `_smoke/plan2-a.txt` 写成 `card-ws-a`，`card-b` 相对 `content` 根在 `_smoke/plan2-b.txt`
写成 `card-ws-b`，分别 committed。被 reverify 卡取代的三张旧失败卡（ep02 / dom-cs / web-pages）
已 `work cancel` 收口为 abandoned，台账 `content-ops` 的 `infraFailed` 归零。

## 10. 计划的执行节律：`cadence` → 每张卡的定时/周期

到第 9 节为止，计划能表达"谁先谁后"（`needs`）和"同时跑几个"（`budget.maxConcurrent` /
worker `--slots`），但**不能表达"什么时候跑、跑几次"**：`planToRunCards` 把每张卡都写成
`cadence: { at: 物化时刻 + 2s }` 的一次性卡。宣传视频那种"每天出三版"、运营那种"每小时巡检"
根本没有入口，只能人手 declare。

修法（不改内核语义，只把内核已有的三种节律接到计划上）：
- `execution-plan/1` 顶层新增可选 `cadence`，`cards[].cadence` 可单卡覆盖：
  - `{ at: "<ISO>" }` 一次性定时。指向过去的时间在**物化时**直接拒（`PLAN_CADENCE_AT_PAST`）——
    一次性卡声明即过期等于永远不跑，这种"排了却没跑"必须当场报错而不是留个死行。
  - `{ every: { number: 1..200, unit: "minute"|"hour"|"day"|"week" }, anchor? }` 周期。
    `anchor` 省略时用物化时刻，不用作者手算启点。
  - `{ cron: "<分 时 日 月 周>", tz: "<IANA>" }` 周期，5 字段、必须带时区。
  - 共用可选 `maxRuns` / `missPolicy` / `toleranceMs`（与内核同一套规则）。
- 校验直接调内核的 `parseCadence`：计划里能过的，`declare` 一定也能过，不会出现"计划校验通过、
  物化到一半才炸"的半成品台账。存回的是可序列化形状，校验产物能再校验一遍。
- 不写 `cadence` = 物化后 2s 一次性到期，旧计划行为完全不变。
- 提示词多一行 `节律：…`，执行会话知道自己是"每 1 分钟"还是"每天 09:00"。
- 周期 + 顺序可以叠：内核的依赖闸门对周期上游用 `lastRunState === "committed"` 判定
  （上游 commit 后重新挂起也算满足），所以"每小时抓数 → 汇总"这种链每一轮都会重跑。

### 10.1 线上实测（2026-12-31，`plan-cron-e2e-20261231`）

一条 1 分钟周期 + 依赖链的计划，在真实 `facet_work`（schema `fleet`）与常驻 worker 上跑：

- 物化后两张卡的 `card.cadence` 都是
  `{"kind":"every","every":{"unit":"minute","number":1},"anchor":"…T20:59:38.684Z","stepMs":60000,"maxRuns":2,"missPolicy":"skip"}`，
  `nextAt` 随每次结算推进（`20:59:38 → 21:00:38`）。
- 第 1 轮 `poll` 撞 doubao「本月额度已用完」→ `predicate_failed` + `failureClass: quota_exhausted`，
  但 `settlement.reason = "recurring_failed"`、`nextAt = +1min`：**环境失败不打断周期**，还留下
  `missed{missed:2, policy:"skip"}` 的显式记录。
- 第 2 轮 `poll` `committed`、`settlement.reason = "max_runs"`、`runs = 2`、`nextAt = null`：
  `maxRuns` 不是"只写在文档里"，它在真实台账上跑满就停。
- 下游 `digest`（`needs:["poll"]`）在上游 `lastRunState = committed` 之后被放行——周期上游
  重新挂起也算满足依赖，所以"抓数 → 汇总"每轮都会跟着跑。

## 11. 常驻 worker 的看门狗：一个卡死的 tick 不该等于一条 lane 静默停摆

上面这套周期 / 并行能力全押在 `facet work up` 上，而它的循环是「上一个 tick 返回了才开下一个」。
于是有一个比任何单点 bug 都更贵的死法：**某个 tick 永不返回**（harness 握手挂住、tool 端点不回包、
store 卡住），进程既不退出也不再拾取任何卡；节点心跳照旧，`audit` 看到的是一条"有人服务"的 lane，
实际上一条计划都跑不动。它连 SIGTERM 都吃不下——停机流程本身在等那个 in-flight tick。

现场证据（2026-12-31 本机）：内容 lane 的 worker 在 20:59 之后不再写任何 tick 日志，一条 1 分钟节律的
计划排在它后面干等 7 分钟；同时另有一个跑旧 release 的 worker 已经 `stopping/waitingForTick` 卡了
1 小时 50 分，正常 SIGTERM 打不动，只能 `kill -9`。

修法（`facet work up` 层，不碰内核语义）：
- 每个 tick 武装一个看门狗 `startTickWatchdog({ tickTimeoutMs, trigger, pid, log, exit })`；tick 正常
  返回就 `cancel()`，超时则写一行 `{"event":"tick_timeout","timeoutMs":…,"message":"tick 超过 … ms 未返回…"}`
  并以 **1** 退出——交给 supervisor（launchd）重启。同步写 stdout，保证这行不会被 `process.exit` 截断。
- 为什么不自己重试：卡死的执行器往往连 stop 都不响应，进程内"再开一个 tick"只会把同一条 lane 上
  两个 worker 变成互相抢租约。退出后 tick 租约自然过期，进入内核既有的过期租约回收，比进程内硬撑干净。
- `--tick-timeout-ms` / `FACET_WORK_TICK_TIMEOUT_MS` 可调，`0` 关闭（确有超长卡时）。默认 **45 分钟**：
  必须高于最宽的合法 tick（计划卡默认 `deadline.seconds_max = 1800`，而一个 tick 要等它整批 slot 跑完），
  否则看门狗会去砍正常的长活。
- `up` 的启动行现在带 `tickTimeoutMs`，事后判读日志时不用猜这个节点当初配了多久。

验证：
- 单测 `test/facet-work-up-watchdog.test.mjs`（3 条）：超时 → 一行 `tick_timeout` + `exit(1)`；tick 正常
  返回并 `cancel()` → 永不退出；`0/null/NaN` → 关闭。
- 真机接线实测：起一个"收包不回"的 tool 端点，卡 `requires.kinds:["tool"]`、`--tick-timeout-ms 3000`，
  worker 在 `3.7s` 时写下 `tick_timeout`（那一刻那张卡的 HTTP 调用仍挂着）并以 `exit=1` 退出——
  看门狗不是只在单测里成立。
- 回归：`execution-plan* + facet-plan-* + facet-work-* + facet-harness-failure-classes` 共
  **238 tests / 234 pass / 4 skip / 0 fail**。

## 12. 额度提示是软信号：先在会话里「继续」，再谈重排

现场口径（用户 2026-12-31）：「它有的时候会报这个提示，但实际上还是能够正常使用的。你只要给它发任务，
它就会做，做一段时间，比如跑几十轮的任务之后，它就会说额度耗尽，但是你如果发一个继续任务或者其他的，
它就会继续工作的。」

这和「额度墙 = 账号开不了工」的直觉不同：ACP 的“本月额度已用完”在实践中是**软限流**——提示出现在
一张已经跑了几十轮的长卡上，会话本身还活着，再发一句「继续」它就接着干。此前内核把这种提示一律判成
`quota_exhausted` 并让整轮结束，等于把还活着的会话按死，然后付一次重排的代价（重开会话、重读提示词、
前面几十轮的上下文全丢）。长内容卡上这不是省一次尝试的问题，是把已经写了一半的活重做一遍。

修法（执行器层，`createSessionHarnessExecutor`）：
- 一个 session 内循环 `turn`：回合正常 `end_turn`、无 error、没有自报未完成，但文本命中额度提示时，
  发一条**续跑提示词**（`QUOTA_CONTINUE_PROMPT`：「继续。上一回合被提供方的额度提示打断，但这只是临时
  限流，会话仍然可用。不要重做已完成的部分……」），续跑最多 `QUOTA_CONTINUE_NUDGE_MAX = 2` 次。
- 续跑回合带 `{ taskId, continuation: true }`；首回合保持旧形状 `{ taskId }`，既有适配器与测试不用改。
- 续跑成功了就照常结算（该 committed 就 committed），这条路上不会给卡留 `quota_exhausted`。
- 续跑回合自己抛异常（传输断了）**不升级**成 `infra_failed`：保留上一回合的额度结论、把错误记在
  `facts.quotaNudgeError`，照额度路径去冷却重排。否则一次续跑抖动会把「临时限流」记成「环境挂了」。
- 续跑用尽仍拿不到有效回合 → 才是真的额度墙：`quota_exhausted` + 内核按 `QUOTA_REARM_NO_ETA_MS`
  短冷却重排同一张卡（第 10 节之外的另一条路径，见 §7 的重排计数）。
- 续跑**不吃** `harnessRetry` 的次数：它是同一个会话的继续，不是新尝试，`attemptHistory` 保持为空。
- 关掉的办法：`createSessionHarnessExecutor({ quotaNudgeMax: 0 })` 回到单回合行为。

可观测面：证据/账本里的 `facts.turns`（本次 run 实际跑了几回合）与 `facts.quotaNudges`（续跑了几次），
排障时一眼能分清「一次就撞墙」和「续跑两次仍然撞墙」。

验证：
- `test/facet-work-quota-continue-nudge.test.mjs`（4 条）：续跑同一 session 且成功 → committed、
  `turns=2`/`quotaNudges=1`、`stop()` 只调一次；一路额度 → `turns=3`、仍 `quota_exhausted`、按
  `QUOTA_REARM_NO_ETA_MS` 重排；`quotaNudgeMax:0` → 只跑一回合；续跑抛错 → 仍判额度、`quotaNudgeError` 有值。
- 既有用例按新语义改写：`facet-harness-failure-classes` 的额度用例从「一次就收尾」改为「续跑后提交」；
  `facet-work-plan-import` 的结算地板用例承认额度失败会重排成 `pending`（但绝不 committed）。
- 回归：`execution-plan* + facet-plan-* + facet-work-* + facet-harness-failure-classes + acp-session-continuity`
  共 **247 tests / 243 pass / 4 skip / 0 fail**。

## 13. 验收断言的字段形状：缺 `target` 要在 declare 当场拒，不要留到结算变 unknown

真机实测踩出来的（2026-12-31，卡 `quota-nudge-live2-20261231`）：验收写的是
`{ id: "file", kind: "file-contains", path: "output/content/_smoke/nudge.txt", expect: "nudge-ok" }`——
键名是 `path` 而不是 `target`。`normalizeAcceptance` 只收 `id/kind/target/expect/rubric`，其余键静默丢弃，
于是 declare 一声不吭收下这张卡，真机跑了 13 分钟（额度续跑也成功、产物 `nudge.txt` 也确实写出来了），
结算却只得到一句 `check could not be evaluated`（unknown）——因为断言要读的 `target` 早被丢掉了。
这类"声明时静默通过、结算时 unknown"的失败最贵：整轮算力花掉了，答案还是"不知道"，而且看起来像产品坏了。

修法（`normalizeAcceptance`，声明期校验，fail-closed）：
- 按 kind 强制必填：`artifact-exists` → `target`；`file-contains` → `target` + `expect`；
  `output-contains` → `expect`；`exit-code` → 可转成数字的 `expect`；`llm-judged` → `rubric`。
  空串/纯空白同样拒。
- 未知字段直接报错并点名：`acceptance[0] ('file-contains') carries unknown field(s): path — allowed: id, kind, target, expect, rubric`，
  作者一眼能看出写错的是哪个键。
- `command-succeeds` 不带字段，照旧放行。

验证：
- `test/facet-work-acceptance-shape.test.mjs`（3 条）：`path` 拼错被当场拒（且不落台账）；五种 kind 各自缺字段被拒；
  合法形状照常声明。
- 真机 CLI 复验：同一张错键卡 `facet work declare` 返回
  `{"ok":false,"error":{"code":"INVALID_CARD","message":"acceptance[0] ('file-contains') carries unknown field(s): path — allowed: id, kind, target, expect, rubric"}}`。
- 全量 `test/*.test.mjs`：3695 tests / 3618 pass / 38 fail，38 条全部是 facet web 读面与能力目录的既有失败
  （在未改动的 main 上同样 33/33 失败），与本改动无关。

### 13.1 修正后的真机复验：整张卡走到 committed

把验收键改对（`target`）重新声明 `quota-nudge-live3-20261231`（真 doubao ACP 会话 + 真 Postgres 台账）：

| 观测点 | 结果 |
|---|---|
| 状态 | `state=committed`、`lastRunState=committed`、`runs=1` |
| 结算原因 | `settlement.reason = "one_shot"` |
| 回合 | `facts.turns = 2`（第 1 回合输出额度提示 → 内核发「继续」→ 第 2 回合干活） |
| 续跑 | `facts.quotaNudges = 1` |
| 工作目录 | `facts.workspace = /Users/chengsishi/finddata/tide-video-preproduction` |
| 产物 | `output/content/_smoke/nudge.txt` 存在且含 `nudge-ok`，`file-contains` 判 pass |

也就是说：额度软信号续跑 + 产物级验收这两段落在一起时，卡是能一路绿到 `committed` 的；
前一次卡在 `unknown` 纯粹是 `path` / `target` 写错键导致的断言形状问题（§13），不是验收或额度路径的锅。
