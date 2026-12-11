# Design

## Context

见 proposal.md — Why。实现形状由事实定：

- `admitSession`/`closeSession`（`lib/wave-ledger.js:853/892`）是纯函数式的（依赖注入 limits/now/perHarness/total），天然可测。
- run-backlog 的派发循环在 `scripts/tide-run-backlog.mjs`，任务创建走 `createWave`→`registerTideCard`→`offerTask`→dispatch；admit 挂在 dispatch 前、close 挂终态后。
- conductor 的接线在 `server/tide-conductor.js:136/149`，本变更零改动。
- 对齐闸 `verify-fleet-capacity-alignment.mjs` 现读源码字面量比对；加语义断言只需 grep 接线。
- 测试夹具风险：既有 `tide-run-backlog` 相关测试与 e2e 用真派发路径，若 admit 用现实默认值（maxLive=7）在并行测试下可能拒绝造红——注入宽松 limits。

## Goals / Non-Goals

**Goals:**
- run-backlog 与 conductor 同预算、同拒绝语义
- 对齐闸从「数字」升到「数字+接线」
- `tide budget status` 首次反映全量真实并发
- 测试可注入宽松预算，既有套件零新红

**Non-Goals:**
- 不改 conductor 代码
- 不改 session_budget schema
- 不做跨机预算（预算按 fleets.db 本地；多机各自记账，汇总另议）
- 不做预算 UI（读数走既有 `tide budget status`）

## Decisions

### D1 admit 挂在 dispatchTask 调用前，close 挂 settle/收尾

**选择**：run-backlog 的每任务派发点（现调 `dispatchTask` 处）前 admit；任务终态（done/blocked/failed/cancelled）后 close；进程退出兜底关闭本轮全部。

**理由**：admit 的语义就是「这对 (sessionId, taskId) 开始占用」；close 在终态确保不泄漏。兜底关闭防崩溃残留。

**备选**：admit 放任务创建时——被否（创建 ≠ 开始执行，可能长期排队）。

### D2 拒绝留 offered，不转态

**选择**：admit 拒绝时该 task 保持 offered，记录 refusal，报告行给出原因；不重试不丢弃。

**理由**：与 conductor 的 refuse 一致（conductor 拒绝时任务留队列等下轮）；offered 是「已挂账等执行」的正确态。

**备选**：拒绝转 blocked——被否（budget 拒绝不是质量失败，会污染失败率）。

### D3 对齐闸加接线断言，不重写闸

**选择**：在现有 verifier 里加一段——读 `tide-run-backlog.mjs` 源码，断言含 `admitSession` 调用与 `closeSession`；缺则非零退出并指名。

**理由**：最小改动；与「判据域比名声窄」的教训正面呼应。

### D4 limits 与 ledger 依赖注入

**选择**：run-backlog 的 admit/close 调用走既有 ledger 单例，但 limits 与「是否启用 admit」由参数/环境控制（测试注入宽松值或 bypass）。

**理由**：测试/CI 环境不能被现实预算随机拒绝；但生产默认必须开。

## Risks / Trade-offs

| 风险 | 缓解 |
|------|------|
| 既有并行测试因预算拒绝造红 | D4 注入宽松 limits；测试里显式 bypass 开关 |
| 崩溃残留未 close | 进程退出兜底关闭本轮全部 sessionId |
| 与 conductor 同时跑时双重计数 | 同一张表同一谓词，天然聚合；测试断言两路径并发后 live 准确 |
| 对齐闸误伤（合法重命名） | 断言按标识符名 + 调用形态，不按行号 |

## Migration Plan

1. run-backlog admit/close 接线 + 注入 + 拒绝留队。
2. 单测（拒绝路径、宽松预算下既有行为不变）。
3. 对齐闸加语义断言 + 负例（删接线即红）。
4. `tide budget status` 实测对齐（真派发一次，live +1；收尾 -1）。
5. 归档；主 specs 增 `tide-budget-parity`。

## Open Questions

- cancel 路径关 budget 行的对接节奏（tide-task-cancel 落地批次）——spec 已写协作要求，实施时按 task 勾选。
