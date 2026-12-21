# meta-paradigm — 元范式承诺（meta Spec，active）

capability: `spec:meta-paradigm` ｜ 版本：v0（2026-12-21）｜ 机检：`lintChain`（`lib/commitment-chain.js`）

1. **生成与验证解耦**：猜想生成（LLM / Agent，可换）与判定内核（确定性、可复现、可机检）分离；模型自评、LLM-as-judge 打分 MUST NOT 作为唯一判定点。
2. **一等公民优先**：新系统的设计顺序 MUST 是 一等公民 → 系统目标 → 领域语言 → 长期维护策略；流程、岗位、Harness 都是这套模型上的执行层。
3. **五段链闭合**：被接受的变更，其承诺 MUST 沿 Spec → Change → VerifyCondition → Evidence → Decision 闭合；关系断言 A1–A12 由 `lib/commitment-chain.js` 机检，链文档为 `tide-commitment/v0`。
4. **缺链不放行，先影子后硬闸**：声明了链的 change 缺环 / 违规 MUST NOT 准入；硬闸 opt-in（未声明的存量 change 判据不变，A12 legacy-missing 不补造）。
5. **反例回流**：每次迭代 MUST 把真实摩擦（反例）写回规范，形成「猜想 → 规范约束 → 可验证判定 → 反例 → 迭代规范」循环；元层记录与 meta spec 同步更新。