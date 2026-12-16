# task-pool Specification

## Purpose
TBD - created by archiving change tide-task-pool. Update Purpose after archive.

## Requirements

### Requirement: 任务与槽位解耦

系统的派发单元 SHALL 是**任务**（一次 agent 会话的工作单位，携带 1–N 张卡），
MUST NOT 是 change 或 lane。槽位（slot）SHALL 仅承担执行容量语义：任务启动时才
进入槽位，任务结束槽位立即归还并取下一任务。任何「为某 change 起一条 lane、而该
lane 内没有可立即工作的卡」的行为 MUST 判为失败（空转）。

#### Scenario: 池喂满

- **WHEN** 任务队列中有 ≥18 个可启动任务且槽位空闲 18 个
- **THEN** 18 个槽位在 5 分钟内全部被启动，每个任务携带 ≥1 张真可派卡
- **AND** 台账中不存在「零可派卡任务」的启动记录

#### Scenario: 空 change 不占槽（负例自证）

- **WHEN** 某 change 的全部卡处于 needs-blocked 或等待外部判词
- **THEN** 该 change 不产生可启动任务、不占用任何槽位
- **AND** 对照：旧「lane=change」路径会为它起 lane 且零工作退出——该行为在
  本 change 上线后 MUST NOT 出现

### Requirement: 批化规则按角色配置化

任务构建器 SHALL 按角色族把可派卡聚合成任务，规则可配置：
implement 1–3 卡/任务（同 change needs 相邻）、review/verify 1–5 卡/任务（可跨
change）、CI 修复类 ≤10 卡/任务、steward/merge 1 卡/任务。新增角色族 MUST 只改
配置，不改任务构建代码。

#### Scenario: review 批量跨 change

- **WHEN** 池中有 5 张不同 change 的 review 卡均可派
- **THEN** 可以生成一个携带这 5 张卡的 review 任务（受每任务上限约束）
- **AND** 任务完成后逐卡走各自 gate，卡状态机不受任务聚合影响

#### Scenario: 实施串段（负例对照）

- **WHEN** 同 change 内 2.1(done) → 2.2(ready) 相邻
- **THEN** 2.2 可与同角色相邻卡合成一个任务连续做（1–3 卡上限内）
- **AND** needs 未满足的卡 MUST NOT 被纳入任何任务

### Requirement: 主动调控面

系统 SHALL 提供任务队列的主动调控：promote（提权到队首）、pause（暂停某
change 的全部卡入队）、pin（指定任务到指定槽位）、reprioritize（重排）。
调控 MUST 只影响队列序位与可启动性，MUST NOT 直接改写卡的状态机。

#### Scenario: 暂停优先

- **WHEN** 操作员对 change X 执行 pause
- **THEN** X 的卡不再进入任务队列
- **AND** 已在槽中的 X 任务不受影响（跑完为止），或被 drain 指令显式收回

### Requirement: 事件驱动的槽位回填

槽位空闲 SHALL 由事件触发取任务（任务结束、启动失败回收、新任务入队、调控
事件），MUST NOT 依赖「按固定间隔扫 change」的派发拍。

#### Scenario: 结束即回填

- **WHEN** 某槽任务结束（settle 或失败）
- **THEN** 该槽在同一 tick 内取队首可启动任务，空闲时间 <15s
- **AND** 队列空时槽位空闲是合法状态（并产生「池已空」的可观测事件，
  不许静默）

### Requirement: 批化与槽位策略归 facet 配置面

批化规则（每任务卡数/聚合键）与槽位策略（slots/并发/路由优先级）SHALL 是 facet
配置面的可配置数据（`~/.facet/pool-policy.json`，读写面与 role-prefs 同构：
GET/PUT `/api/tide/pool-policy`，校验在 facet 保存时）。tide 池构建器与 launcher
SHALL 热读该配置；缺文件时用内置默认（ships-dark）。批化数字 MUST NOT 以硬编码
形式出现在 tide 代码路径。

#### Scenario: 改配置即生效

- **WHEN** 操作员经 PUT 把 review 的每任务上限从 5 改为 2
- **THEN** 下一轮池构建按新上限聚合（无需重启）
- **AND** 看板同源读面立即反映新值

#### Scenario: 非法规则写入时拒收（负例）

- **WHEN** PUT 提交的规则会造成 needs 串行性与批聚合死锁（如 implement 批上限
  允许跨 needs 边界聚合）
- **THEN** facet 保存面返回校验错误并保留原配置
- **AND** 池构建器不受影响（配置从未落盘）

#### Scenario: 缺配置即默认（ships-dark）

- **WHEN** `pool-policy.json` 不存在
- **THEN** 池构建器用内置默认规则表运行，行为与本 change 发布时一致
