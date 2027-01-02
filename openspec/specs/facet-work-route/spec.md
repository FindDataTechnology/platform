# facet-work-route Specification

## Purpose
FACET 执行底座的第五路由：宿主无关的任务与节奏契约——任务信封、封闭状态机、节奏声明与单时钟、分派与租约、结算与证据，以及无执行器时的诚实降级，使排期在没有壹座的机器上同样成立。

## Requirements

### Requirement: 工作路由不以内置任何宿主为前提

内核 SHALL 暴露 `work` 路由，任一宿主通过它与其余四路由消费同一套任务能力；work 路由的接口与运行 MUST NOT 要求某个特定 harness、进程模型或宿主私有概念（会话、cell、home 布局）先存在。

#### Scenario: 无宿主也能加载与声明

- **WHEN** 只安装内核包、不安装任何宿主产品
- **THEN** work 路由可被列举，任务与节奏可被声明、状态可被查询，不因缺宿主加载失败

#### Scenario: 无 AI harness 也能执行

- **WHEN** 一台机器没有任何 AI harness，只有 tool 执行器，且声明了一条到期的 tool 任务
- **THEN** 该任务按节奏触发并执行，不要求先装壹座或任一兼容 harness

#### Scenario: 宿主可替换而不改路由

- **WHEN** 把消费 work 路由的宿主从 A 换成 B
- **THEN** 任务信封、状态集合、节奏与判定语义不变，只有执行器接入适配变化

#### Scenario: 负例——要求宿主私有概念即违约

- **WHEN** work 路由的接口要求调用方具备某宿主的私有概念（如某产品的进程/会话模型）
- **THEN** 判定为违约，须下沉到该宿主的适配层

### Requirement: 任务信封复用既有卡片格式，不另定第二套字段

work 路由 SHALL 以 `task-contract` 的 Run Card 为唯一任务信封，字段与拒收规则沿用该能力；MUST NOT 另定一套并行的「任务」「卡片」字段。信封 MUST NOT 内嵌执行者地址、会话或宿主内部句柄。

#### Scenario: 同一卡片在内核与宿主间往返

- **WHEN** 一张 Run Card 从内核声明后交给任一宿主执行，再以同一标识读回
- **THEN** 卡片字段与约束不变，不产生第二条任务记录

#### Scenario: 另定第二套字段即违约

- **WHEN** work 路由接受一种与 Run Card 字段不兼容的任务定义
- **THEN** 判定为第二套任务模型，须改为复用卡片格式

### Requirement: 任务地址稳定且状态取自封闭集合

每个任务 SHALL 有稳定地址，能在不同进程与不同机器上指向同一任务；状态 MUST 取自封闭集合 `pending / leased / working / produced / committed / predicate_failed / abandoned / not_executed`（沿用 `agent-run-ledger`），MUST NOT 新增同义状态或把未执行折成成功。

#### Scenario: 跨进程同址

- **WHEN** 在两个不同进程中查询同一任务标识
- **THEN** 得到同一地址与同一状态，不依赖内存或上下文

#### Scenario: 非法状态被拒

- **WHEN** 一次状态写入使用闭集外的取值
- **THEN** 以结构化错误拒绝并给出合法集合

#### Scenario: 未执行必须带唯一原因

- **WHEN** 任务进入 `not_executed`
- **THEN** 附带且只附带一个原因（守卫为假 / 守卫未结算 / 上游未执行 / 无执行器 / 已过期）

### Requirement: 节奏声明只接受三种可移植形式

节奏声明 MUST 是以下三种之一：`cron`（5 字段 + 显式 IANA 时区）、一次性绝对时刻、`every` 间隔（1–200 × minute/hour/day/week，带锚点）。声明 MAY 附最大运行次数、错窗策略（默认跳过，显式声明才补跑一次并给容差）与暂停状态；暂停期间 MUST NOT 触发，恢复 MUST 从下一次未来触发继续。6 字段/秒级/宏表达式 MUST 被结构化拒绝，MUST NOT 被静默折算成近似 cron。

#### Scenario: 暂停不触发，恢复不补账

- **WHEN** 一条排期在暂停期间跨过若干触发窗口后恢复
- **THEN** 暂停期间不产生触发，恢复后从下一次未来触发继续，不补跑暂停期窗口

#### Scenario: 间隔按规则推进，不折算 cron

- **WHEN** 一条任务声明 `every` 40 days
- **THEN** 触发按锚点每 40 天步进，不出现「每 40 天」被折算成月 cron 的近似

#### Scenario: 达到上限即退役

- **WHEN** 一条声明最大运行次数为 3 的任务完成第三次执行
- **THEN** 任务不再触发、进度读作 3/3，历史保留三次执行

#### Scenario: 错窗默认跳过

- **WHEN** 停机跨过一次触发，且声明没有显式要求补跑
- **THEN** 该次不执行，任务记录一条 missed，下一次正常触发

#### Scenario: 显式补跑只补一次

- **WHEN** 声明了补跑与容差，且错过的触发在容差内
- **THEN** 只补执行一次并带补跑标记，不批量重放多窗

### Requirement: 同一调度空间只有一个 tick 源，同一窗口只触发一次

内核 SHALL 拥有本地时钟；同一调度空间 SHALL 至多一个 tick 源。同一任务在同一触发窗口 MUST NOT 被触发两次，重复推进 MUST 以幂等方式返回。

#### Scenario: 同一窗口只触发一次

- **WHEN** 同一任务在同一触发窗口被两个 tick 源各推进一次
- **THEN** 只产生一次触发，第二次以「本窗口已触发」幂等返回

#### Scenario: 双时钟被拒

- **WHEN** 第二个 tick 源尝试驱动同一调度空间
- **THEN** 只有一个获得推进权，另一个被结构化拒绝并报告当前持有者

### Requirement: 时钟显式注入且导入无副作用

接口推进 SHALL 由调用方以 `tick(now)` 显式传入时间，MUST NOT 依赖真实系统时钟自动推进；导入内核包 MUST NOT 启动定时器或后台循环。同一 `now` 与同一 store 状态 MUST 推进出同一触发集合与同一结算结果。

#### Scenario: 注入时间可复算

- **WHEN** 用同一 `now` 与同一 store 状态重放一次推进
- **THEN** 得到同一触发集合与同一结算结果

#### Scenario: 导入无副作用

- **WHEN** 仅 import 内核包而不调用 `tick`
- **THEN** 不产生任何触发、定时器或后台循环

### Requirement: 分派只从合规挂牌候选集中选

分派 MUST 从满足 `requires` 且挂牌核证状态为 `present` 的候选集合中选择执行者，候选来源沿用 `asset-listing`，承接者类型沿用 `persona / cluster / a2a / tool`，MUST NOT 新增第五种。`allowed_harnesses` 被写死时 MUST 只在其内选；没有合规候选 MUST 保持未分派并如实报告，MUST NOT 回落到任意默认执行者。

#### Scenario: 无合规候选不回落

- **WHEN** 所有候选挂牌都未核证或都不满足 `requires`
- **THEN** 任务保持未分派并报告「无合规候选」，不在无证据的执行者上运行

#### Scenario: 写死 harness 只在其内选

- **WHEN** 卡片声明 `allowed_harnesses` 只含两家 harness
- **THEN** 分派不选中列表外的执行者，即使其能力满足

#### Scenario: 候选集可被第三方重放

- **WHEN** 第三方按同一挂牌与 `requires` 规则重算候选集
- **THEN** 得到与系统一致的候选集合

### Requirement: 执行器分 tool 与 harness 两类

执行器 SHALL 分为两类：tool 执行器（直接调用已挂牌工具，不需要 AI harness）与 harness 适配器（经内核 harness 路由驱动一个回合）。两类执行器对 work 路由 MUST 暴露同一结算契约，使任务语义不因执行器类型而分叉。

#### Scenario: tool 任务不依赖 harness

- **WHEN** 一条任务只要求 tool 类承接者，且机器上没有安装任何 harness
- **THEN** 任务由 tool 执行器执行并按同一契约结算

#### Scenario: harness 任务经适配器执行

- **WHEN** 一条任务声明只允许 harness 执行
- **THEN** 它经 harness 路由的适配器执行，回合结果按同一契约结算

### Requirement: 到期无执行器时诚实降级

任务到期但无可用执行器时 MUST 以 `not_executed`（原因 `no_executor`）结算并可见，MUST NOT 静默跳过、MUST NOT 冒充为已完成或部分成功，MUST NOT 阻塞后续任务的队头。

#### Scenario: 缺执行器如实报告

- **WHEN** 一条任务到期而当前没有满足 `requires` 的执行器
- **THEN** 该任务以 `not_executed` + `no_executor` 结算，读面可见原因

#### Scenario: 执行器恢复后不补跑旧窗口

- **WHEN** 执行器在若干窗口后才恢复可用
- **THEN** 只按新窗口正常触发，不为已错过的窗口批量补跑（补跑须是显式声明）

#### Scenario: 不阻塞队头

- **WHEN** 一条任务因缺执行器未执行
- **THEN** 队列中的下一个任务立即可以推进

### Requirement: 租约跨机互斥且可接管

work 路由 SHALL 以租约裁决执行权：互斥单位是工作台而非任务或岗位（沿用 `work-claim-lease`），租约续约 MUST 单调，超时未确认的工作项 SHALL 可被另一执行器接管，过期 MUST 可见。

#### Scenario: 两机同任务仅一机持有

- **WHEN** 两台机器同时尝试执行同一工作台上的任务
- **THEN** 只有一台获得租约，另一台收到结构化 `busy` 与当前持有者

#### Scenario: 超时可接管

- **WHEN** 持有者的租约超时且未确认
- **THEN** 另一执行器可接管该工作项，重复执行不破坏幂等口径

### Requirement: 完成只由证据包判定

完成结论 MUST 来自对证据包的求值，每条判据给出 `pass / fail / unknown` 三态，MUST NOT 把 `unknown` 折算成 `pass`；执行者的自然语言自述 MUST NOT 单独构成通过（沿用 `turn-acceptance-authority`）。证据包 MUST 可被第三方在不再访问执行者的前提下复算。

#### Scenario: 自报完成但证据不通过

- **WHEN** 执行者报告完成，而证据求值未达 `acceptance`
- **THEN** 任务不进入完成态，记录失败项与证据引用

#### Scenario: 无判定器即 unknown

- **WHEN** 一条 `llm-judged` 判据没有可用的判定器
- **THEN** 结果为 `unknown` 并说明原因，不显示为 pass

#### Scenario: 第三方复算一致

- **WHEN** 第三方用同一证据包与 `acceptance` 重新求值
- **THEN** 得到与系统一致的结论

### Requirement: 成本只记统一账本

任务执行的模型与工具成本 MUST 记入既有统一账本（`unified-call-ledger`），MUST NOT 另立第二本账；归属于任务的成本 MUST 能按执行窗口读出，窗口重叠时 MUST NOT 重复计。

#### Scenario: 一行一调用

- **WHEN** 任务执行中发生一次被授权的工具或模型调用
- **THEN** 统一账本留下恰一行，可归到该任务

#### Scenario: 窗口重叠不重复计

- **WHEN** 一条用量记录同时落在两个任务窗口内
- **THEN** 两个任务都不含该行，原因写明窗口重叠

### Requirement: 宿主实现任务语义须映射而非并行

宿主 MUST NOT 在自身维护与 work 路由冲突的任务或排期语义；宿主既有任务实现 SHALL 声明为 work 路由的一个实现并映射到同一任务地址，MUST NOT 产生第二条任务记录或第二套状态词。

#### Scenario: 宿主作业映射为内核任务

- **WHEN** 一个宿主把一条既有定时作业接入 work 路由
- **THEN** 读面看到的是同一个任务地址与同一套状态，不出现两条并行记录

#### Scenario: 负例——宿主并行第二套状态即违约

- **WHEN** 宿主在 work 路由之外维护一套与闭集冲突的任务状态
- **THEN** 判定为第二套任务模型，须收敛到 work 路由

### Requirement: harness 执行器必须复用会话运行时而不是裸驱动适配器

内核 SHALL 提供经会话句柄执行的 harness 执行器工厂（`createSessionHarnessExecutor` 或等价导出）：宿主注入 `openSession(task)`，执行器调用 `session.turn(prompt, { taskId })` 并读取 `text`/`stopReason`/`usage` 作为证据；结束时 MUST 调用 `session.stop()`。执行器 MUST NOT 假设 ACP 适配器接受单参数 `turn(prompt)`。成功判定 MUST 排除 `cancelled`/`error` 与未知终态；任何失败 MUST 以 `success:false` 的证据落 `predicate_failed`，不得落 `committed`。

#### Scenario: 会话执行器按 evidence 结算

- **WHEN** 注入的 `openSession` 返回一个 `session.turn` 返回 `{text:"ok", stopReason:"end_turn"}` 的会话，引擎执行到期 harness 任务
- **THEN** 任务落 `committed`，`session.stop()` 被调用一次；ledger 与 evidence 记录含输出 `"ok"`

#### Scenario: 取消不判成功（负向对照）

- **WHEN** 同一会话返回 `stopReason:"cancelled"`，或 `openSession` 抛错
- **THEN** 任务落 `predicate_failed`，`success` 为 false；不出现 `committed`

#### Scenario: 无注入会话时诚实降级

- **WHEN** 宿主未注册 harness 执行器且任务 `requires.kinds=["harness"]` 到期
- **THEN** 任务落 `not_executed`，`reason="no_executor"`，不伪造证据

### Requirement: 过期 working 租约必须在后续 tick 恢复

当任务处于 `working` 且其持久化的 `leaseExpiresAt` 小于等于 `now` 时，`tick(now)` SHALL 将其视为宿主丢失（`worker_lost`）：以失败证据（`success:false`）调用统一结算路径，记录 evidence/run/ledger；周期任务 MUST 把 `nextAt` 推到下一未来窗口，一次性任务 MUST 落 `predicate_failed`。任务 MUST NOT 永久停在 `working`，也 MUST NOT 被静默改判为 `committed`。没有 `leaseExpiresAt` 的 `working` 行不自动恢复（避免误杀正在启动的执行器）。

#### Scenario: 进程死亡后过期行不再粘死

- **WHEN** store 中有一条周期任务 `state="working"`、`leaseExpiresAt` 为过去时间，调用 `engine.tick(now)`
- **THEN** 该任务不再处于 `working`：状态为 `predicate_failed` 且 `nextAt` 为未来窗口；存在失败 evidence 与 run 记录

#### Scenario: 未过期租约不被误回收

- **WHEN** 同一条任务 `leaseExpiresAt` 仍晚于 `now`，调用 `tick(now)`
- **THEN** 该任务保持 `working`，不产生新的失败结算或重复执行

#### Scenario: 过期恢复不伪造成功（负向对照）

- **WHEN** 过期 `working` 任务被恢复
- **THEN** ledger outcome 为 `fail`/非 `pass`；任何把恢复写成 `committed` 的实现判违约
