# Design: agent-decided-learning-loop

## Context

动机见 `proposal.md`。这里只记约束——它们决定了下面每个决策的形状：

- **判例车道的零件已齐**：委托裁决有六道服务端闸（身份归因 → 本舰队 deputy → 条目 route →
  类别策略 → severity 上限 → 日预算），裁决落 `resolved_by` / `resolved_by_model` /
  `ruling_evidence`。缺的不是护栏，是「护栏之后的结论算不算数」。
- **`decision_items` 已有全部所需列**（`member_id` / `resolved_by` / `resolved_by_model` /
  `auditor_verdict` / `auditor_note` / `ruling_evidence` / `precedent_grade` / `detail` JSON）。
  `resolved_by` 是裸 `TEXT`，无 CHECK 约束 —— 写 agent 坐标零迁移。
- **唯一把「人」写死的是一行 SQL**：`listCitablePrecedents` 的 `resolved_by = 'owner'`。
- **A/B 盲比已存在且已上产**（`server/skill-eval.js`：两臂、judge 只见匿名 transcript、
  arm 名不出模块）。判定车道只有一条解析链（`resolveJudgeLane`），好事——不会有第二套答案。
- **按岗位解析模型已存在**（`server/fleet-reports.js`：`member.model → fallbackModel →
  fleet.defaultModel → cellDefault`，逐轮解析不落任务记录）。
- **晋升断链**：`skill-evolution.js` 的 `promote()` 直接 SQL INSERT，不走 `addCustomSkill`；
  注释宣称 materializer 会镜像，但 `skills_changed` 全仓只有一个广播点、零服务端消费者；
  真正的落盘只在 boot 与 `routes/extensions.js` 的 CRUD；`symlinkSync` 允许悬空链 ⇒ 症状全绿。
- **不可降级档已存在**：`lib/personal-mandate.js` 的 `NON_DOWNGRADABLE = ["destructive", "publish"]`。

## Goals / Non-Goals

**Goals**

- 「一个结论能否被引用」由结构事实判定，任何一环都不需要人。
- 独立性是可机检的图性质，不是一个需要被相信的声明。
- 晋升动作的**返回值**等价于「技能现在就能用」，不再等价于「库里有一行」。
- 人的现有能力（读链、暂停、撤销不可降级档）一个都不减。

**Non-Goals**

- 不改记忆四轴的消费（`memory.read.scope` 仍无消费方；与「能不能学」正交）。
- 不把 focus overlay 变成工具面（等本变更证明「晋升落盘」这条路走得通）。
- 不打通 `delegate_task` 跨 cell（a2a 的延迟与成本未实测，未测的数字不进设计）。
- 不新增表、不新增判定车道、不改判定端点的现有六道闸。

## Decisions

### D1 独立性是两档判定：席位条件决定 ok，复核质量只决定 verified

```
ok := proposer ≠ decider
    ∧ decider  ≠ grader          （无 grader 时跳过这一条）
    ∧ 坐标链无环

verified := 有 grader ∧ grader.model ≠ decider.model ∧ grader 输入盲
```

**为什么不是五条件合成一个布尔**：`ok` 回答「这是不是自己给自己背书」，`verified` 回答「有没有人
真的复核过」。压成一个布尔，会让「复核了但用了同模型」和「自己判自己」落成同一档——系统反而对
复核得最认真的记录最苛刻。这一条在写代码时被自己的测试抓出来：初版把 `modelDiffers ∧ blind` 写进
了 `ok`，于是「同模型复核」被判 `agent-self`，与 spec 的「同模型不得充作独立验证 → 落 unverified」
直接冲突。冲突的根源在 spec 的措辞（它把五个条件并列为 ok 的定义），已一并改成两档。

**为什么不是「三者必须互不相同」就够**：一支舰队可以同时提供提案者、裁决者、验证者三个不同
坐标，形式上全绿。`lib/precedent-grade.js:17-28` 记的正是这一族事故的另一个版本。环检查是唯一
能挡住"结构上分散、实质上是自己"的手段。

**为什么缺验证者时降级而不是否决**：强制要求验证者会让日常判定因"没人验"全部不可引用，等于
没改。`agent-independent-unverified` 让「验过」与「没验过」在判例库里可区分，而不是一个二元开关。

**备选被否**：把独立性做成一个由调用方提交的布尔。那就是把判据变成声明，而 `resolved_by` 今天
的问题恰恰是声明替代了事实（`classifyProvenance` 只看 `resolvedBy` 字面值）。

### D2 坐标是 (fleetId, memberId)，环检查沿坐标链走

命题者/裁决者/验证者的坐标用 `fleetId + memberId` 两个值，不用预设名。理由：预设名可以跨舰队
重名（`check_live_fleets.py` 的 L2 判据就是逐岗对位），坐标必须能被机器比较。

环检查的实现是「从 decider 出发，沿 `proposer` 与 `grader` 两个字段扩展至多 N 跳（N=3），看是否
回到已出现坐标」。N=3 是因为签名链的实际深度不超过三段；超过的按不成立处理并如实报。

**备选被否**：全图遍历。签名链不是图，是每次判定现算的一条路径；为它建图是过度设计。

### D3 反事实仅在不可降级档生成，且由判定者自己产

`destructive` / `publish` 两档额外落 `detail.counterfactual`。来源是判定者自己在盲比报告里的
一段话，不额外起一次生成调用。其余档位省略该字段。

**为什么不是全都生成**：反事实 = 一次额外推理。全量生成会让每次判定成本翻倍，而收益只在
不可回退的决定上成立（可回退的决定，撤销就是它自己的反事实）。

**为什么不是全都省略**：`publish` 与 `destructive` 的回滚成本远高于一次推理；这两档的判断
「当时如果反着来会怎样」是唯一能事后回答"这个决定当时是否合理"的材料。

### D4 等级集合从 3 扩到 5，历史值惰性重分类

```
owner-authored                 可引用
owner-approved                 可引用
agent-independent              可引用（图成立 + 有独立验证）
agent-independent-unverified   可引用（图成立 + 无验证，标注未验证）
agent-self                     不可引用（图不成立）
```

存量的 `deputy-ruled` 在读取时重分类：有独立性信息按信息判，没有的一律落 `agent-self`。
不写迁移脚本：写入侧从本变更起只产出新值，读侧兼容旧值。

**备选被否**：写一次性 UPDATE 迁移全部存量。`precedent-grade.js:62-68` 记过一次同类事故——
管理面从不发 `sourceKind`，结果 346 条全落成 `deputy-ruled`，含两条主人亲裁。迁移会在不知道
产生路径的前提下把旧记录重新编号，等于用今天猜的理由改写历史。惰性重分类至少承认"这条当时的
信息不足"。

### D5 晋升必须在同一动作内物化，失败即回滚

`promote()` 改为：写 DB → 调 `writeSkill()` → 校验磁盘存在 → 才返回成功。任一步失败则删掉
刚写的 DB 行并如实返回原因。

**为什么不接 `skills_changed` 的服务端消费者**：广播是异步的、可丢的、跨进程的。让晋升的成败
依赖一条可能没人听的广播，是同一个 bug 换个形状。写入方直接物化，广播只保留给前端刷新。

**为什么失败要回滚 DB 行**：留下的后果是「库里有一行、盘上没有、状态是 promoted」——
这正是本变更要消灭的那类记录。宁可让调用方重试。

### D6 人的位置：端点授权改为「独立性或人」，高影响类别由使用者显式解锁

三个写入口（技能晋升、人格晋升、代理裁决）今天都要求人类主体。改法一致：授权来自
`independence.ok ∨ 人类主体`。

**关于「谁决定代理能做什么」（5.4 修订，2026-11-21）**：原先 `config-change`/`hr`/`spend`
被硬编码不可委托，`lib/action-registry.js:623` 原文写「one UPDATE must never be able to
unlock a destructive or publish action」。这条规则防的是「一次误写/带外改数据悄悄放开高影响
动作」，但它顺手把**使用者本人**也挡在外面——代理能替主人决定什么，应当由使用软件的人决定。

改后的形状把两件事分开，而不是简单把开关交出去：

```
默认                     三类仍路由 owner —— 误配不放开任何东西
解锁                     需策略里同时出现两个独立事实：
                           unlocked 含该类  AND  该类有可委托路由
                         只写 route 不写 unlocked ⇒ 不生效（旧配置静默变宽不可能）
必须带撤销窗             解锁而不给 revokeWindowMinutes ⇒ 写入口 400 拒绝
写入口只认真人           内部桥接身份（agent 自身）⇒ 403 SELF_GRANT_FORBIDDEN
```

**为什么解锁要两个字段而不是一个布尔**：`routes[k] = "deputy"` 是老配置里本来就会出现
的形状（归一化会把它改回 owner）。如果解锁只看这一个键，那么任何一次存在过的、被归一化
压下去的配置，都会在升级后突然生效——一次静默的权限放宽。要求 `unlocked` 显式列出，等于
要求使用者对每一个高影响类别各自说一次「我知道，我同意」。

**为什么撤销窗是解锁的前置而不是可选项**：不可回退的动作没有回退窗口，等于把"先做后报"
变成"做错没得救"。规格是 SHALL，所以写入口直接 400，而不是归一化时悄悄把窗口补上——
后者的表现是「你以为你配了，其实配的是别的值」。

**撤销的语义**：`revoked_at` 是**另一条事实**，不是回滚。原裁决记录（resolvedBy / grade /
依据 / 链）一个字都不改写；撤销另记 `detail.revocation = {at, by, reason}`，下游按
`revokedAt` 判定「这条不再作数」。这样审计上同时看得到「当时判了什么」和「后来被谁撤了」。

**备选被否**：把撤销做成状态回退到 `open`。那会让条目重新进入队列、看起来像从没发生过，
而「发生过、被撤销」和「没发生」是两件不同的事。

**备选被否**：把所有档位都做撤销窗。可回退的动作本来就随时能回退，为它们加窗只是多一层状态。

## Risks / Trade-offs

- **形式独立性**：三个坐标不同但同属一支舰队 → 环检查挡不住「共享同一份上下文/同一个 owner 邮箱」
  这类实质耦合。缓解：独立性结论记录每个子条件的成立情况，审计面能看出「只满足了 ≠，没满足盲」；
  不把 `ok` 当成一个不可再分的布尔。
- **成本**：盲比至少 2 臂 + 1 次评判。全量判定会让成本涨 3 倍。缓解：只在候选落库时排队（既有
  `eval-queue` 已经是这个形状），并保留既有日预算门；`fleet-reports.js:342` 的 `budget_exhausted`
  事故是这条路径上已经发生过一次的下场。
- **等级重分类的不可逆性**：惰性重分类后，旧记录永远无法恢复出「当时的产生路径」。缓解：重分类
  结果与新记录分级并存于同一列，审计面能区分「本变更前」与「本变更后」。
- **晋升回滚的窗口期**：DB 写成功 → 物化失败 → 删行，中间有一个极短窗口里行存在。缓解：三步在
  同一同步调用内完成，不跨 await；物化本身是 `atomicWriteTextSync` 的 temp+rename。

## Migration Plan

1. **前置**：D5 先单独上线并观察一轮晋升（它不依赖任何新等级，可独立验证）。
2. **等级与独立性**：换 `classifyProvenance` 的输入与输出、放开 `listCitablePrecedents` 的 where。
   这一步上线后，历史记录按 D4 惰性重分类，读面立刻可见。
3. **写入口**：三处 `requireUser` 改成 `independence.ok ∨ 人类`，同步上线（三处不一致会让
   "agent 能晋升技能但不能裁事项"这种半截状态存在）。
4. **撤销窗**：最后上，只覆盖 `NON_DOWNGRADABLE`。
5. **回滚**：任一步出问题的回退单位是**该步的镜像版本**。等级重分类的回退必须连同读侧一起回退
   （只回退写侧会让新值落在旧读侧上，表现为判例集忽然变空）。回退前先跑一次
   `openspec validate` 与既有闸。

## Open Questions

- 环检查的 N=3 是估的，没有实测签名链的最大深度。若线上出现更深的链，按不成立处理会被如实报出，
  届时再调。
- 撤销窗的时长沿用既有 `revokeWindowMinutes` 默认值；该默认值对 `publish` 是否合适没有实测依据，
  先沿用，观察后再定。
