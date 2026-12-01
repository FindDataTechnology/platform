# run-now-view Specification

## Purpose
TBD - created by archiving change unify-run-now-view. Update Purpose after archive.

## Requirements

### Requirement: 系统 SHALL 提供跨 lane 的「此刻」聚合视图

系统 SHALL 提供一个聚合视图，一屏回答三件事：**在跑**（正在工作的 agent/舰队/房间）、**等我**（待拍板决策、待处理待办及异常）、**卡住**（失败/阻断：failing、预算压力、lane 错误等）。数据 SHALL 来自既有读取面，MUST NOT 为展示而新建重型后端（确需聚合时须先证既有源不足并单独评审）。

#### Scenario: 一眼看全局

- **WHEN** 用户打开「此刻」视图
- **THEN** 能分别看到在跑 / 等我 / 卡住 三类计数与要点，且可点进对应面

### Requirement: 每个来源 SHALL 独立降级

任一数据来源不可用或未返回时，SHALL 只把对应桶标为未知/缺席，MUST NOT 阻塞其余桶或伪造数据；全部为空时 SHALL 呈现解释性空态。

#### Scenario: 单源失败不拖垮

- **WHEN** 舰队接口失败但待办可用
- **THEN** 「等我」仍显示待办部分，「卡住/在跑」中依赖舰队的项标记未知，整块不崩

### Requirement: 聚合 SHALL 不假装实时

视图 SHALL 标注数据截至时间（或刷新节奏提示），MUST NOT 以「实时」措辞描述有轮询延迟的聚合。

#### Scenario: 新鲜度可见

- **WHEN** 聚合展示各源计数
- **THEN** 显示截至时间（如 HH:MM），用户知晓其为轮询而非实时
