# tide-batch-dispatch — spec delta

## ADDED Requirements

### Requirement: Same-class cards merge into one lane batch with a batch-level harness decision

派发规划 SHALL 聚合同类卡（同 kind ∧ 同仓 ∧ 白名单互不冲突 ∧ needs 已满足）
为批，每批一次 lane 调用（复用段常驻 worker 的会话）。批的 harness MUST 按批
聚合决策（大卡占比 >50% → claude，否则 doubao），卡级 `harness:` 声明优先于
批决策。审计 MUST 逐卡（每张卡独立 claimed/settled/gate 事件；批不是审计单位）。

#### Scenario: same-class cards form one batch

- **GIVEN** 候选池有 5 张同 kind=implement、同仓、白名单互不冲突的卡（可跨 change）
- **WHEN** drive 规划本轮派发
- **THEN** batchPlanOf 把它们聚成 1 批，lane 一次跑整批
- **AND** 白名单冲突或不同仓的卡留在不同批

#### Scenario: batch harness follows the majority weight

- **GIVEN** 一批含 3 张大卡（acc≥3）+ 2 张小卡
- **WHEN** 决策该批 harness
- **THEN** 整批单 harness 执行（大卡过半 → claude）
- **AND** 批内不混 harness；声明了 harness 的卡按声明合并（声明不一致不合并）

#### Scenario: batch failure does not chain

- **GIVEN** 一批 5 张卡执行中 1 张失败
- **WHEN** 该卡结算
- **THEN** 其余 4 张照常结算（逐卡 settle，不连坐）
- **AND** 关掉批派发（`TIDE_BATCH_DISPATCH=0`）时行为与现状字节等价
