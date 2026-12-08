## MODIFIED Requirements

### Requirement: 节奏规格物化为任务引擎任务并幂等对账

节奏为岗位的可选属性：每个**有节奏**岗位的节奏规格（cron 表达式、IANA 时区、prompt 模板）SHALL 物化为任务引擎的 recurring 任务，任务记录 SHALL 携带舰队与岗位标识（fleetId/memberId）以区分于普通定时任务。**无节奏岗位（被动岗）** SHALL 不物化任务，仅在受委托或拍板批复唤醒时发起回合。物化 SHALL 幂等：同一节奏规格重复对账不产生重复任务；修改节奏规格后对账 SHALL 更新既有任务而非新建；删除岗位或归档舰队 SHALL 使对应物化任务停止且不再产生新回合。全队暂停 SHALL 批量暂停全部物化任务，恢复 SHALL 逐岗恢复且尊重岗位自身暂停态。

平台启动时 SHALL 对全部舰队执行一次对账，使「有节奏但无物化任务」的岗位在无常驻调度进程的窗口之后重新获得任务（进程重启、停机期间建岗、带外写入三条路径都不会触发既有的写路由与目录变更钩子）。该次对账 SHALL 幂等，SHALL NOT 为已归档舰队物化任务，且 SHALL 在任务引擎尚未就绪时跳过而非失败——启动期自愈 SHALL NOT 成为启动失败的原因。启动对账 MUST NOT 只依赖「catalog 内容发生变化」这一触发条件：catalog 签名未变的进程重启同样是死岗产生的时机；既有 catalog onChange 钩子因签名未变或引擎未就绪而跳过时，启动路径的这次对账仍 SHALL 执行。

#### Scenario: 重复对账无副作用

- **WHEN** 对同一舰队连续执行两次对账而节奏规格未变
- **THEN** 物化任务数量不变，任务的下一次触发时间不变

#### Scenario: 被动岗不物化

- **WHEN** 用户创建不带节奏的岗位「助理岗」
- **THEN** 无物化任务产生，该岗位仅在受委托或拍板批复唤醒时执行回合

#### Scenario: 改节奏即改任务

- **WHEN** 岗位节奏从每小时改为每天 9 点并完成对账
- **THEN** 既有物化任务的调度被更新为新表达式，历史执行记录保留，不出现孤儿旧任务

#### Scenario: 撤掉节奏变被动岗

- **WHEN** 岗位节奏被清空并完成对账
- **THEN** 其物化任务停止并移除，岗位转为被动岗语义，历史保留

#### Scenario: 全队暂停即刹车

- **WHEN** 用户暂停整支舰队
- **THEN** 全部物化任务停止触发，在岗派生呈现暂停态；恢复后各岗位按自身节奏继续

#### Scenario: 重启后补出缺失的物化任务

- **WHEN** 某岗位已有节奏规格却没有任何对应的 recurring 任务（带外写入、或建岗发生在进程停机期间），平台随后启动
- **THEN** 启动期对账为该岗位补出任务，其下一次节奏回合按期触发
- **AND** 同一舰队再对账一次零动作（任务标识不变、不重建）

#### Scenario: 启动期对账不复活归档舰队

- **WHEN** 已归档舰队的岗位仍持有节奏规格
- **THEN** 启动期对账 SHALL NOT 为其物化任务（归档是 stop-and-keep）

#### Scenario: 启动期对账失败不阻断启动

- **WHEN** 任务引擎在启动期对账执行时尚未就绪，或某支舰队的对账抛错
- **THEN** 该次对账跳过/逐舰队记为 error，其余舰队照常收敛，启动流程继续

#### Scenario: catalog 未变的重启也收敛

- **WHEN** catalog 内容签名与上次相同、进程重启，且某带外创建的岗位有节奏却无物化作业
- **THEN** 启动路径仍执行一次全舰队收敛，该岗位获得作业
- **AND** 不得仅因 catalog 签名未变而跳过这次收敛

### Requirement: 重启打断的执行 SHALL 落在回合表里（不只是任务记录）

载入时被改写为 `interrupted` 的执行（`running` 遗留 + `error="cell restarted during execution"`）SHALL 在引擎载入之后补落一条舰队回合结果事件，`status=interrupted`、`errorKind=cell_restart`，携带该记录的归属（`sourceTag → origin.fleet` 既有解析）、起止时刻与 `sessionId`。事件的 `startedAt` SHALL 取该轮真正开始过的时刻（记录的 `lastRun`，取不到退检测时刻）；`endedAt` 对本次载入改写的记录取检测时刻，对历史遗留记录（见下）SHALL 取其 `startedAt`（零时长——结束时刻不可考，而回合表 `ended_at` 列 NOT NULL，库内既有 interrupted 行即此惯例）。

理由：所有以回合表为数据源的读面（驾驶舱、健康聚合、presence 派生）都只看见过「跑完的回合」。打断路径不写行时，一次 cell 滚动 × 日频岗位 = **丢一整天，且事后无从查证**（`lastRun` 只保留最新一次）。2026-11-15 实测：877 个作业里 103 个处于该状态，其中 102 个未暂停。

同一条记录 SHALL 只落一次（落盘标记），此后重启不得重复追加。

无舰队归属的普通定时任务 SHALL NOT 产出事件（沿用非舰队回合不产事件的既有规则）。

事件写入失败 SHALL NOT 阻断启动，亦 SHALL NOT 打上「已记录」标记——下一次重启 SHALL 重试。

上述补录 SHALL 由启动路径在任务引擎载入完成后实际调用（与 `agent-fleet-runs` 的「启动自愈的调用必须被『启动路径』判据钉住」同一判据约束）；MUST NOT 只存在可被直接调用的模块函数。2026-11-17 的 `44d551270` 大清理把这两段调用从 `server.js` 整段删除而函数本体仍可被测试直接调用，导致「已归档、已打勾、现网不存在」。

#### Scenario: 重启把在跑的记录改成 interrupted

- **WHEN** 存储里存在一条 `state="running"` 的任务记录，且本次载入把它改写为 `interrupted`
- **THEN** 载入完成后，回合表里 SHALL 出现且仅出现一条该岗位的 `status=interrupted`、`errorKind=cell_restart` 事件，其 `startedAt` 不晚于 `endedAt`，且带该记录的 `sessionId`（若记录里有）

#### Scenario: 同一条记录不会被重复记账

- **WHEN** 同一进程再次执行开机 sweep，或进程重启后再次载入同一批记录
- **THEN** 回合表 SHALL NOT 新增事件（该记录已带「已记录」标记）

#### Scenario: 无舰队归属的定时任务不产出回合

- **WHEN** 被打断的记录只有 `preset`、没有 `sourceTag`/`origin.fleet`
- **THEN** 回合表 SHALL NOT 新增事件，且该记录 SHALL 不因此被判失败

#### Scenario: 历史遗留的 interrupted 记录在首个能看见它们的启动被补记

- **WHEN** 存储里存在一条早已持久化为 `state="interrupted"`、但没有任何 `interruptedAt` 戳的记录（它出自本修复上线之前的重启，载入改写不会对它触发）
- **THEN** 开机 sweep SHALL 对它照常补记一行 `status=interrupted` 事件，`startedAt` 取该轮 `lastRun`（日聚合按 `started_at` 分桶 ⇒ 落回真实丢失的那一天，不堆到今天），并补盖检测戳与「已记录」标记，此后重启不得重复补记

#### Scenario: 同一轮已被其他打断路径记过的记录不双记

- **WHEN** 该轮在回合表里已存在一条该成员的 `status=interrupted` 行（例如槽位认领路径对同一轮写过的行，`started_at` 落在 `startedAt` 容差窗内）
- **THEN** sweep SHALL NOT 再追加事件，但 SHALL 照常打上「已记录」标记（否则每次重启都重查一遍），并以独立计数点名「对账跳过」——不与「落行成功」混计

#### Scenario: 写事件失败不阻断启动且会重试

- **WHEN** 补记事件时存储写入抛错
- **THEN** 启动 SHALL 继续（只告警），该记录 SHALL NOT 被打上「已记录」标记，下一次重启 SHALL 再次尝试

#### Scenario: 启动路径不再调用补记 seam 即红

- **WHEN** 启动入口不再调用打断回合的启动补录（例如大清理把调用整段删掉）
- **THEN** 启动路径判据变红；函数本体测试仍绿 MUST NOT 被视为通过
