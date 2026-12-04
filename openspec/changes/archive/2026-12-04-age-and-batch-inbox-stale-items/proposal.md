# Proposal

## Why

待办（owner inbox）的「等你」积压腐烂：陈旧的、**根本无法处理**的条目永久占据队列，把真实待办淹没，且没有任何 TTL 或批量清理手段。

真机取证（2026-12-04，ego-browser，aloadtree 身份，`/api/inbox` 全车道）：

- 30 条 `waiting` 中 **19 条 >7 天**，中位 **25 天**，最老 **33 天**（多为 `skill-candidate`）。
- `skill-candidate` 车道 **17 条，全部 `evaluation.status = "unevaluated"`**，且**无 `expiresAt`/TTL 字段**。
- 唯一可用的推进动作是「重跑评测」，但真机上评测经常无法进行：卡片显示 `未评测（不视为通过） · scenario prompt is required (the evidence scene the candidate claims to help)`——候选缺证据场景，评测永远跑不起来。其余动作只有「驳回」（逐条）。
- 无批量清理：owner 只能一条条驳回 17+ 条无法评测的候选。

后果：owner 每次打开待办看到「等你 N 件」，其中大多数是陈旧且无法推进的——「待办」不再是「需要我现在处理的事」，而是垃圾堆。这直接侵蚀 owner 对「等你」这个数字/面的信任（与 [[fix-inbox-count-and-time-consistency]] 同域：那个修的是「数不等于」，这个修的是「数里全是旧的」）。

## What Changes

1. **陈旧分级**：waiting 车道按 `submittedAt` 龄分「新 / 陈旧（>N 天，建议 N=7）/ 长期（>30）」；inbox 头与分面显示「等你 X 件（含陈旧 Y）」。
2. **批量清理**：对同一车道/同一龄段的陈旧条目提供「批量驳回」「标记忽略/归档」，一次处理多条（复用各车道既有 reject 端点，`allSettled` 逐条回执，见既有 `runBatch`）。
3. **不可评测的诚实**：`skill-candidate` 评测缺 `scenario prompt`/evidence 时，卡片明示「该候选不可评测（缺证据场景），建议驳回或补充证据」，不把它永久挂在「等你」里等待一个跑不起来的评测；可加 TTL 自动归档（如 30 天未处理转 archived 并可查）。
4. **优先排序**：分面内把可推进的新条目排在陈旧条目之前（陈旧收进折叠/次级）。

## Impact

- 能力：`owner-inbox`、`skill-evolution`（候选生命周期）、`inbox` UI。
- 文件：`server/owner-inbox.js`（龄分级 / 可选 TTL 派生）、`server/skill-evolution.js`（不可评测标记 / TTL）、`web/src/pages/InboxPage.tsx`（龄分组 + 批量归档 + 不可评测文案）、locale。
- 真源：不引入第二套状态机；批量驳回走每车道既有 reject；TTL 归档要有审计可回查（不得静默删除用户可见历史）。
- 风险：中——涉及批量动作与自动归档。要回归：批量只作用于选中/同组陈旧条目；归档可回查；新条目不被误归档；不可评测候选项文案不再误导「重跑评测能解决」。
- 负例自证：构造「5 条 40 天前不可评测 skill-candidate + 2 条今天的新 decision」→ 陈旧 5 条可分面批量归档、新 2 条进位到顶且不被批量波及；归档后再读能查到那些条目（非静默删除）。
