# Proposal

## Why

自动化状态散在四处：待办（等你拍板）、舰队（open decisions / 健康）、房间「运行」行（agent 工作汇报）、流转（arrangement）。用户问「**我现在系统在干嘛、什么卡住、什么等我**」时，没有一处能一眼答出，得挨个面翻。这是意图优先工作台的下一层：从「去某处」到「看全局此刻」。

## What Changes

- 新增一个跨 lane 的 **「此刻 / Now」聚合视图**：一屏回答三件事——
  - **在跑**：正在工作的 agent / 舰队 / 房间；
  - **等我**：待拍板决策、待处理待办（含异常/高危）；
  - **卡住**：失败/阻断（failing、budgetPressure、MCP 断开、异常 run）。
- 复用既有读取面聚合（`/api/fleets` 的 openDecisions/health、待办 inbox、房间运行行），**不新建重型后端**；确需聚合时先探明数据是否已够。
- 每类来源降级独立：某源不可用则该项缺席，不阻塞整体、不伪造。
- 落点倾向：① 待办 inbox 顶部一个「此刻」区块（inbox 本就是"什么需要你"）；或 ② 独立的紧凑 Now 面。二选一由 design 定。

## Capabilities

### New Capabilities
- `run-now-view`: 跨 lane 的「此刻」聚合——把在跑/等我/卡住收敛成一屏可扫读状态，数据来自既有读取面。

### Modified Capabilities
（无）

## Impact

- 代码：新增聚合视图（`web/src/components/` 一组件 + 落点到 inbox 或新面）；读取各既有接口，不新增后端（若不足则加一个只读聚合路由，单独评审）。
- 规格：新增 `run-now-view`；不改 `agent-fleet-runs` / `zhiyu-room` 等既有行为，只读消费。
- 风险：数据口径与新鲜度不统一 → 先做探查 spike（见 design Open Questions）。
