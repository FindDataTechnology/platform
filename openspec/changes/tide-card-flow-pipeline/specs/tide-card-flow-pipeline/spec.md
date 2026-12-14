# tide-card-flow-pipeline Specification

## Purpose

tide 的卡流过去只有一个全局天花板（`TIDE_SESSION_MAX_LIVE`）与整卡级依赖（`needs` 只认
上游卡 `done`）。实测 2026-12-13 02:28：在途 136 张只 running 6 张、75 张 `queued` 等
`needs`、段配额 44/61/31、65 个多卡 change 里 36 个在 60 秒内整批立账。本规格把卡流从
「按 change 排队」改成「按件流」：依赖落在产出件、在制品按段限量、换段摊平、段工人常驻。

## ADDED Requirements

### Requirement: needs 以产出件为边

每张卡的每条 `needs` 边 MUST 声明 `via ∈ {card, artifact}`。`via=artifact` 的边 MUST 满足：
被点名的产出件路径在 change 目录中存在，且该路径出现在上游卡的 `file_whitelist` 或下游卡的
`acceptance.target` 之一。满足时，下游卡 MUST 可被 offer，**不看上游卡的 `status`**。
上游卡为 `failed`/`blocked` 且产出件不存在时，下游卡 MUST 保持 `queued`，且 offer 事件
MUST 点名缺失件路径，MUST NOT 静默等待。

#### Scenario: 上游头阻但产出件已落地，下游照常 offer

- **WHEN** 某 review 卡的 `needs` 为 `[{task: x-1.1, via: artifact, path: notes/diff.md}]`，该文件存在，
  而 `x-1.1` 的状态为 `blocked`
- **THEN** 该 review 卡被 offer（`task_ledger.status` 从 `queued` 变 `offered`），offer 事件带
  `needs_paired_by=artifact`

#### Scenario: 缺件保持排队并点名

- **WHEN** 同上但 `notes/diff.md` 不存在
- **THEN** 该 review 卡保持 `queued`，`task_events` 出现 `needs_pending`，detail 含该缺失路径

#### Scenario: 旧口径边不被悄悄降级

- **WHEN** 一条 `needs` 边没有 `via` 字段
- **THEN** 按 `via=card` 解释（整卡 `done` 才放行），MUST NOT 当作 `artifact` 放行

### Requirement: 段级在制品上限（CONWIP）

调度 MUST 为 `implement`/`review`/`verify`/`merge` 四段各维持一个在制品许可数
`segmentPermits`。段成员 MUST 按阶段取：前三段按 `task_ledger.kind`，`merge` 段 MUST 按
`task_id LIKE '%--merge'` 取（台账里 merge 卡的 `kind` 是 `review`，按 `kind='merge'` 取会恒 0 行）。
一次 admission MUST 同时取得「全局空槽」与「该段空许可」，可 admit 数
MUST 等于 `min(全局空槽, 该段空许可)`。某段打满 MUST NOT 减少其它段的 admission 机会。
许可 MUST 在卡离开该段（settled 为 `done`/`blocked`/`failed`/`cancelled` 任一）时释放，
MUST NOT 只在 `done` 释放。

#### Scenario: 全局有空槽但某段满，别段照进

- **WHEN** 全局空槽 2，`review` 段 `used=3/permits=3`，队列里有 1 张 implement 与 1 张 review
- **THEN** implement 卡被 admit，review 卡不被 admit，输出点名 `segment=review 3/3 refused`

#### Scenario: blocked 卡不吃许可

- **WHEN** 一张 review 卡 settled 为 `blocked`
- **THEN** `review` 段的 `used` MUST 减 1（该段其它卡可继续进入），且判据读面能看到释放事件

#### Scenario: 段上限之和受全局天花板约束

- **WHEN** `segmentPermits` 之和大于 `maxLive`
- **THEN** 调度启动 MUST fail-loud（rc≠0 并打印两组数字），MUST NOT 静默截断到 maxLive

### Requirement: 段利用可读

调度每次 admission 输出 MUST 打印各段的 `used/permits`，并 MUST 打印被段闸拒绝的卡及其段名。
读面 MUST 让运维在不读源码的情况下看出「哪一段满了」，MUST NOT 只给一个全局 free 数。

#### Scenario: 打满的段在输出里可指名

- **WHEN** 任一时刻 `verify` 段 `used=2/permits=2`
- **THEN** 同一次调度输出中出现 `verify 2/2`，且被拒绝的卡带 `segment=verify`

#### Scenario: 无拒绝时也打印配额

- **WHEN** 所有段都没打满
- **THEN** 输出仍含四段 `used/permits`（可读面不因无事件而消失）

### Requirement: 换段分批抑制

一次 promotion sweep 中，同一 change MUST NOT 让多于 1 张卡跨段进入下一段
（`implement→review→verify→merge` 前进一步计一次跨段）。超出的卡 MUST 保持 `queued`，
并 MUST 落 `task_events(kind=tasks.segment_switch_deferred)`，detail 含 `change`、`segment`
与被推迟的卡 id。抑制 MUST 按 change 计，MUST NOT 因某 change 被抑制而推迟其它 change 的卡。
同段内重派（rework 不换段）MUST NOT 计入抑制。

#### Scenario: 三张 review 同 sweep 齐备，只放一张进 verify

- **WHEN** 同一 change 的 3 张 review 卡在同一 sweep 都满足进入 verify 的条件
- **THEN** 恰好 1 张进入 verify 队列，另 2 张保持 `queued`，台账出现 1 条
  `tasks.segment_switch_deferred` 且 detail 列出这 2 张

#### Scenario: 抑制不跨 change 连坐

- **WHEN** change A 已在本 sweep 用掉它的 1 次跨段，change B 的 1 张卡也满足跨段条件
- **THEN** change B 的卡正常进入，不被 A 的抑制影响

#### Scenario: 同段重派不计入

- **WHEN** 一张 implement 卡因 rework 在同段内重新排队并被再次 offer
- **THEN** 不产生 `tasks.segment_switch_deferred`，不受每 change 1 张的限制

### Requirement: 段工人常驻化

每段 MUST 由一个跨卡存活的常驻 worker 顺序消费本段队列（pull 模型），worker 生命周期
MUST NOT 以单卡为界。台账 MUST 记录三类事件：worker 启动 `segment_worker.start`、每张卡
`segment_worker.card`、空置超时退出 `segment_worker.idle_exit`（缺省 300 秒，可配置）。
退出 MUST 留事件，MUST NOT 静默消失。

#### Scenario: 连续三张卡只起一个 worker

- **WHEN** 某段连续处理 3 张卡，间隔都小于空置超时
- **THEN** 台账出现 `segment_worker.start` 1 次、`segment_worker.card` 3 次——
  session 数是 1 而不是 3

#### Scenario: 空置超时退出留痕

- **WHEN** 某段队列空置超过 300 秒
- **THEN** 台账出现 `segment_worker.idle_exit`，detail 含该段名与空置时长

#### Scenario: 逐卡新建可被台账辨出

- **WHEN** 某段 3 张卡对应 3 次 `segment_worker.start` 而无跨卡 `card` 事件
- **THEN** 判据 MUST 判该段未常驻（判据可在真实台账上红）

#### Scenario: 回落开关（逐卡语义）

- **WHEN** 环境为 `TIDE_SEGMENT_RESIDENT=0`
- **THEN** 调度回落逐卡新建（现行行为），不落任何 `segment_worker.*` 事件；此开关
  是「同一份测试在两种调度语义下都跑」的公共面：断言逐卡会话记账的测试 MUST 显式
  钉它，断言常驻共享的测试 MUST 在默认模式下跑（2026-12-14 三片红语义连带实证）。
