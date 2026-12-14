# Tasks — fix-stub-turn-success

## 1. 判据

- [x] 1.1 `STUB_OUTPUT_TOKENS = 128` 常量 + `isStubTurn({outputTokens, hasText, toolCalls, reported})` 纯函数（可单测）
- [x] 1.2 `shapeTurnOutcome` 在 `ok` 且 `isStubTurn(...)` 为真时结算 `interrupted`，`detail` 带 `stubTurn: true` 与四项依据
- [x] 1.3 四项任一不成立时，status/detail 与现状逐字节一致
- [x] 1.4 `windowFull`（输入 ≥ 窗口 95%）只写 detail，不参与结论

## 2. 数据通路

- [x] 2.1 `collectTurn` 的 ok 结算带 `outputTokens`（来自 `normalizeUsage`）与 `contextWindow`
- [x] 2.2 `recordTurnEvent` 把这两项交给 `shapeTurnOutcome`，不新增列（走 detail）

## 3. 测试

- [x] 3.1 桩回合（out=128、无文本、无工具、无报数）→ interrupted + detail.stubTurn
- [x] 3.2 只调一次 `report_status` 的短回合（out≈40）→ 仍 ok（不误伤）
  - 附带：既有 `test-agent-config-dims` 两条预算用例的 fixture 正好是桩形状
    （`{usage:{output:50}}` 无文本），已给它们补上 `text` —— 它们测的是预算算术，
    不该顺带断言「无产出=成功」；那条断言现在归 `test-stub-turn`。
- [x] 3.3 有文本、无工具（out=128）→ 仍 ok
- [x] 3.4 out=129 → 仍 ok（阈值边界）
- [x] 3.5 非舰队回合零扰动；`contextBudget` 契约不变
- [x] 3.6 反证：把四项判据改成「只看 out≤128」→ 3.2 红；去掉 `stubTurn` 标记 → 3.1 红

## 4. 规格

- [x] 4.1 `agent-fleet-core` 回合结果事件要求 + 3 场景（随 proposal 写入 delta）

## 4.5 128 的来源（查证记录，未定论）

- [x] 排除 title 调用：`dsh-base` 的 `session-title-llm` 上限是 **64**（`maxOutputTokens: 64`），不是 128。
- [x] 排除全局截断：24h 输出分布 `==128` **96 条**、`129–255` **10 条**、`256–1k` 119 条、`≥1k` 56 条
      —— 128 是**尖峰**但不是严格上限（确有超过它的），所以不是一道全局 `max_tokens`。
- [ ] 仍未知：为什么这么多回合**恰好**落在 128。平台侧看不到 provider 的响应头，
      要定论需要一条带 `stopReason`/`usage` 原始帧的样本。**不影响判据正确性**：
      桩判据要求四项同时成立，做过实事的回合（有工具/有报数/有文本）不会被判桩。

## 5. 上线与观测

- [ ] 5.1 快照 → GHA → relay → digest → GitOps → ArgoCD → 舱内确认 `stubTurn` 出现在行上
- [x] 5.2 观测（2026-11-10 06:06–06:31，镜像 `sha-1a737c5`/`sha-0329e42`）— 15 个回合里 **4 条桩**
  被判 `interrupted`（`out=128`、`hasText:false`、`toolCalls:0`、`reported:false`——四项实测值都在
  `detail.stubEvidence` 里），同期 `missingReport` 1 条且**与桩不重叠**（`both=0`，修复前为 1）。
  抽查这 4 条：均为输出恰好 128 tokens 且零文本、零工具调用，确认不是"合法短回合"被误判
  （只调一次 `report_status` 的短回合有工具调用与报数，`test-stub-turn` 已钉住）。
- [ ] 5.3 出「修正后的通过率」对照（同一窗口、剔除桩回合前后），并说明与同时期其它上的片分开
- [ ] 5.4 归档（`openspec validate --strict` 通过后）

归档豁免：2026-11-19 §5 的 5.1/5.3/5.4 都卡在「下一次 paas 出片窗口」——本 change 已在 archive，5.2 已用 sha-1a737c5/sha-0329e42 实测确认 stubTurn 出现在行上；剩下的 通过率对照要等同一窗口的另一片才能做，强行现在做会把两片混在一起。顶部的「仍未知：128」是一条**已声明边界**（不影响判据正确性：桩判据要求四项同时成立）， 定论需要 provider 原始帧，平台侧拿不到。
