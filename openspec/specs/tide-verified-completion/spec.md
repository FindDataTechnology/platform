# tide-verified-completion Specification

## Purpose
任务「完成」由确定性 gate 求值产生，而非执行者自行宣告：gate 对 CI、验收探针、文件白名单与 strict 校验四项机器判据求值，`unknown` 不折算 `pass`，`done` 只由 gate `pass` 产生。本能力把已存在但未接线的裁判（`runTideGate`）、验收求值器（`evaluateAcceptance`）与自转机制接回执行路径，并让 gate 自身成为被定时观测的链探针。

## Requirements

### Requirement: 完成状态只由 gate verdict 产生

任务的 `done` 状态 MUST 仅由确定性 gate 的 `verdict: "pass"` 产生。执行者（worker / ACP session）回合正常结束 MUST 只把任务推进到 `ready`（「跑完但未验」），MUST NOT 直接置 `done`。执行者 MUST NOT 自证完成。

gate 求值映射 MUST 为：`pass → done`、`fail → blocked`、`unknown → 留在 ready 并记录事件`。`unknown` MUST NOT 折叠为 `pass`，也 MUST NOT 折叠为 `fail`。每次 gate 结算 MUST 写一条 `task_events`，携带 verdict 与四项检查各自状态。

#### Scenario: 全项通过才完成

- **WHEN** 一个任务回合结束，gate 的 CI、验收、白名单、strict 四项全部 `pass`
- **THEN** 任务转为 `done`，`task_events` 记录四项检查证据

#### Scenario: 执行者跑完不得自达 done

- **WHEN** worker 回合正常返回但 gate 尚未求值
- **THEN** 任务停在 `ready`，状态 `done` 未被写入，读面显示「跑完未验」

#### Scenario: 判不出不折成通过

- **WHEN** gate 的某项检查返回 `unknown`（如 CI 探针未接线）
- **THEN** 任务留在 `ready`，事件标注 `unknown` 项，MUST NOT 写 `done`

#### Scenario: 判红转阻塞

- **WHEN** gate 的任一检查 `fail`（如文件越界或 CI 红）
- **THEN** 任务转为 `blocked`，事件点名失败的检查项，MUST NOT 进入 `done`

### Requirement: 验收判据由真实求值器求值

gate 的验收检查 MUST 把任务的 `acceptance` 交给既有 `evaluateAcceptance`（`server/task-flow.js`）求值，evidence MUST 采集真实 changedFiles / output / exitCode / workspace，MUST NOT 由执行者 prose 满足。`llm-judged` 判据 MUST 走注入 judge；无 judge MUST 判 `unknown`（fail-closed）。求值词表 MUST 复用 `CARD_ASSERTION_KINDS`，MUST NOT 另造验收 kind。

#### Scenario: 文件判据读真实文件

- **WHEN** 一条 `file-contains` 判据的 `expect` 串不在目标文件里
- **THEN** 该判据 `fail`，任务不得完成

#### Scenario: 不可求值即判不出

- **WHEN** 判据目标文件不可读或路径在 workspace 之外
- **THEN** 该判据判 `unknown`，MUST NOT 判 `pass`

#### Scenario: 无 judge 的 LLM 判据不通过

- **WHEN** 一条 `llm-judged` 判据没有注入 judge
- **THEN** 该判据判 `unknown`，任务不得因它完成

### Requirement: 自转开机且心跳-租约不变量成立

常驻执行路径 MUST 启动 conductor loop；loop MUST 为每个任务传真实心跳周期，MUST NOT 传 0。启动时 MUST 校验 `LEASE_MS ≥ 2 × heartbeatMs`，不成立 MUST 拒绝启动并点名。一个任务的执行时长超过租约时 MUST 由心跳续租，MUST NOT 被过期回收后重复派发。

#### Scenario: 长任务不被双派

- **WHEN** 一个真 ACP 回合的执行时长超过 `LEASE_MS`
- **THEN** 心跳持续续租，该任务只有一次 attempt，不产生 `lease_expired` 重派事件

#### Scenario: 心跳被关则拒绝启动

- **WHEN** loop 以 heartbeatMs=0 或使 `LEASE_MS < 2 × heartbeatMs` 的方式启动
- **THEN** 启动被拒绝并点名该不变量

### Requirement: 任务字段单一来源

`fileWhitelist` / `acceptance` / `baseSha` / `waveId` 这组任务字段名 MUST 有唯一来源常量，卡片构建、台账列映射、gate 读取与任务提示 MUST 引用同一来源，MUST NOT 各处手写字符串。新增或重命名字段 MUST 只改该唯一来源。

#### Scenario: 字段名不漂移

- **WHEN** 卡片构建、台账、gate、提示四处读取同一任务字段
- **THEN** 字段名来自同一常量，任一处的 typo 在测试中暴露，而非静默读到 undefined

### Requirement: 提示级与强制级边界显式

任务提示中「交付纪律」类要求 MUST 被标注为提示级（执行者可不必遵守）；由 gate 强制的判据 MUST 与其分离并显式标注。该边界 MUST 以代码注释形式写在提示构建处与 gate 处，MUST NOT 仅隐含于可读代码。

#### Scenario: 边界可读

- **WHEN** 阅读任务提示构建代码与 gate 代码
- **THEN** 能明确区分哪些是提示级约定、哪些由 gate 强制，无需推断

### Requirement: gate 是带定时读者的链探针

tide gate MUST 登记进 `fd-infra-deploy/tools/chain-probes.json`，由定时任务在集群内对真实在途任务求值并产出 verdict 分布。探针 MUST 用四态退出码（pass / fail / unknown / error），证据 MUST 取 gate 的真实裁决而非改写后的摘要。

#### Scenario: 每日对真实任务求值

- **WHEN** 定时读者触发
- **THEN** 对当前在途波次的真实任务跑 gate，产出 verdict 分布，四态退出码可判

#### Scenario: 判不出与失败可辨

- **WHEN** gate 探针遇到无法求值的检查
- **THEN** 退出码为 unknown 而非 pass，也非 error
