## Why

排期触发的舰队回合会**把整轮预算烧在一个没人回答的问询上**，然后以失败落库。查下来是**两个独立的原因叠在一起**，缺一不可修。

2026-11-14 实读（cell `1da519d4c1c0bf89`，`member_turn_events`）：19:15Z–23:45Z 之间 **9 行**失败，全是同一种形态——

```
lastTool=ask_user_question  lastToolWaitedMs≈455-459 秒
elapsedMs=480002  budgetMs=600000  softStopAtMs=480000  budgetSoftStop=true
carrier=worker  carrier_instance=worker-N  error_kind=timeout
```

跨 **6 支在跑舰队**（餐饮行业监测团队 3 次、行业分析团队 / 个人幕僚团 / 工厂集群 / 仓配分销集群（模板）/ 投研晨会集群 各 1 次；23:45Z 那行属第 7 支）。`source` 全部是 `cron`。同日该 cell 共 88 回合 / 15 失败，这 9 条占失败的 60%。

### 原因一（主因，机械）：取消发给了错误的桥

`collectTurn` 里那条「无人值守就取消」的分支**早就有**（`09e7b37c0`，已确认在役基线 `fecfbf198` 的祖先链上），注释写得很清楚：*"A user-questions ask in an unattended session (scheduled task or worker slot — both use this collector) has no human to answer it: cancel immediately"*。但它的实现是：

```js
ctx.dshBridge?.answerUserQuestion?.({...cancelled: true})?.catch(() => {});
```

`ctx.dshBridge` 是 **cell 的主桥**。而 worker 池里每个 worker 有自己的子进程与自己的 `DshBridge`（`worker.bridge`）——这一点同一个文件里的 `cancelSession` 早就显式处理过了，注释还专门写了为什么：

> *The session belongs to THIS worker's child process, not the primary bridge: cancelling the primary would leave the round running (and the slot blocked on `await bridge.prompt`) until it burned the full budget.*

**ask 那条路没有拿到同样的待遇。** 取消被送进 cell 子进程，那里没有这个 `askId`，子进程按 first-wins 语义回 `{accepted:false}` —— 而 `.catch(() => {})` 连抛错都吞掉了。于是：日志里看不出任何异常，采集器看起来「已经取消了」，worker 子进程里的工具调用**照旧挂着**，直到 480 秒软停把整轮判死。

这解释了全部 9 行的共同点：`carrier=worker`。cell 车道（`carrier=cell`）从来不会中这一枪。

### 原因二（独立，同样真实）：没有 viewer 就没有人能答

即便取消发对了桥，还有一类形态它管不到：ask 落到 `dsh-events` 而不是采集器时（会话被 web 路径驱动、采集器已撤、或用户自己发起的回合关掉了标签页），宿主要等一个**只能由 viewer 触发**的答案。`dsh-profile-template/platform-user-questions-bridge.js` 自己的注释写着：

> *the host's wait windows (web: none by design, bots: 10 min)*

bot 通道有 10 分钟窗到点自取消，**cell/web 面没有窗**。没人打开那个会话 ⇒ 结构上不可能有人回答。

### 顺带一条不是判据的防线

投研晨会集群的岗位模板里已经有人手写过「**无人值守约束**：不要调用 ask_user_question——排期轮旁边没有人在回答，问一句会一直等到预算烧完（实测一整轮 577 秒就这么没了）」。但它只写进了那一支舰队，其余六支没有——而按本仓的既有纪律，**一条叮嘱不是判据**。

代价不只是那 480 秒：该岗位这一轮什么都没做成，事件记成失败，失败率被这类行污染（同日 9/15），而无人值守的回合反复失败会让人开始忽略这条读数。

## What Changes

**结构性修复（主因，先做）**

- `collectTurn` 的 ask 分支改为**走这个回合自己的桥**：新增 `answerQuestion` 选项，缺省仍回落到 `ctx.dshBridge`（cell 车道行为不变），worker 车道传 `(p) => worker.bridge.answerUserQuestion(p)`——与既有 `cancelSession` 完全同形。
- **不再吞错**：`{accepted:false}` 打 `[cron] unattended ask not cancelled (unknown to that child) session=… askId=…`，抛错打 `[cron] unattended ask cancel failed …`。这个缺陷能活到今天，靠的就是那一个空 catch。

**宿主闸（第二因，覆盖更广）**

- `userQuestion/ask` 落到宿主后，若该会话**没有任何 viewer 在场**，起一个宽限计时器（默认 90 秒，`DSH_UNATTENDED_ASK_GRACE_MS` 可调，`0` 表示关闭）；宽限内有人打开该会话或答案先到，计时器作废；到点仍无 viewer ⇒ 宿主以一条**显式的「无人值守」回答**结掉它（每条问题 `{id, selected: [], custom: "（无人值守）…"}`），并留一行 `[dsh] unattended-ask resolved session=… askId=… graceMs=…`。
- **判据是「有没有 viewer」，不是「是不是 cron 回合」。** 两者在排期轮上重合，但「没有 viewer」才是**真的没人能答**这个条件本身：用户关掉标签页走开的中断轮同样白烧。按 source 判会漏掉后者，还得把 source 一路穿进 dsh 事件处理。
- **不拆工具，也不改提示词。** 被看着的会话里问一句是正当能力（ADR-0012 的三端渲染就是为了它）。这条闸落在「答案通路的入口」，对所有面一致生效。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `dsh-runtime-bridge`：`Pending asks resolve over the host-to-runtime request channel` 补一条——**没人能回答时必须由宿主主动结掉**（带显式无人值守说明），不得让 ask 一直挂到回合预算耗尽；两个新 scenario（无 viewer 到点结掉 / 宽限内 viewer 出现则不结）。

## Impact

- 代码：
  - `server/cron-runner.js`：`collectTurn` 增 `answerQuestion` 选项；ask 分支走注入的桥并显式报错。
  - `server/worker-slots.js`：传 `answerQuestion: (p) => worker.bridge.answerUserQuestion(p)`。
  - `server/context.js`（`hasViewerFor`）、`server/dsh-events.js`（宽限计时器 + 三处清理）、`server/ws.js`（答案到达时清计时器）。
- 测试：
  - `scripts/test-unattended-ask-lane.mjs`（新，2 例）：注入的桥收到取消、主桥零调用；未注入时回落主桥且语义不变。
  - `scripts/test-user-questions-host.mjs`（+5 例）：无 viewer 到点结掉 / 有 viewer 不结 / 宽限内 viewer 出现不结 / 答案先到不重发 / `0` 关闭。
- 配置：新增 `DSH_UNATTENDED_ASK_GRACE_MS`（缺省 90_000；`0` 关闭；负值/非数字按缺省——拼错 env 不许静默关闸）。
- 数据：无迁移。存量那 9 行不回填——它们记录的是当时真实发生的事。
- 出片：需要重出 platform 镜像并滚四份核心清单（`platform.yaml`×2、`platform-demo.yaml`、`agent-runner-serving.yaml`、`agent-runner-c.yaml`）。
