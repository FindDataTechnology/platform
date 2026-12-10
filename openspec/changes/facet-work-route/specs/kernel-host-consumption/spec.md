# Spec Delta

## RENAMED Requirements

- FROM: `### Requirement: 四路由各自有唯一实现归属`
- TO: `### Requirement: 五路由各自有唯一实现归属`

## MODIFIED Requirements

### Requirement: 五路由各自有唯一实现归属

对 harness / capability / memory / economic / work 五条路由，系统 SHALL 能指名**唯一**的实现在哪，且任一宿主的消费点 MUST 落在该实现上。宿主内出现第二条同语义实现（函数名与行为相同、互不 import）SHALL 被判为副本分叉并点名两个文件。

五路由的归属 SHALL 作为数据声明（每条：路由名、权威文件、宿主消费点文件、消费形态），供体检、探针与文档读同一份。

#### Scenario: 同名函数两份实现判红

- **WHEN** 宿主某文件导出的函数与内核某路由的函数在名字与行为上等价，且宿主未 import 内核
- **THEN** 体检判红，点名宿主文件与内核文件，并要求改为 re-export 或删除其中一份

#### Scenario: 消费点可枚举

- **WHEN** 审查某条路由是否被宿主采用
- **THEN** 能列出该路由的全部宿主消费点文件，而不是靠全仓 grep 注释文字去猜

#### Scenario: 单路由可被单独核对

- **WHEN** 只改一条路由的实现归属
- **THEN** 其余四条路由的判据结果不变，体检只对该路由给出新的结论

#### Scenario: 工作路由入册

- **WHEN** 审查工作路由的归属
- **THEN** 台账能指出其权威实现文件与至少一个宿主消费点（或明确记为尚未接入）

## ADDED Requirements

### Requirement: 路由清单变化必须与内核导出一致

归属台账声明的路由集合 SHALL 与内核公开包实际导出的路由集合逐条一致；包新增或删除一条路由而台账未同步时 MUST 判红并点名差异，MUST NOT 让台账静默停留在旧路由数。

#### Scenario: 新增路由未登记

- **WHEN** 包已导出 `work` 路由，而台账仍只列四条
- **THEN** 体检判红并点名缺失的路由 `work`

#### Scenario: 台账多列已删路由

- **WHEN** 包已移除某路由，而台账仍列出它
- **THEN** 体检判红并点名该陈旧条目
