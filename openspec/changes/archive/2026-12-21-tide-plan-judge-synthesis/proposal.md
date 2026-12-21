---
story: none
story_exempt_reason: "纯工具/测试基建：计划规范化机制，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-plan-judge-synthesis

## Why（2026-12-14 03:40 实测，四个 change 同因卡死）

**所有 merge 卡被判死的原因是同一个**：16 个在途 change 的 tasks.yaml 缺 review 或
verify 段（普查见下），而 admit 把「缺判官证据」当阻塞：merge 卡的 acceptance 项
`admit`（kind=command-succeeds）恒 fail，pedigree 里 4 个 merge 卡的最近判词逐字相同：

```
bl-add-wave-close-liveness--merge        acceptance fail: [{id:admit,evidence:command-succeeds}]
bl-tide-blueprint-change-impact--merge   同上
bl-platform-single-node-unpin--merge     同上
bl-tide-blueprint-sweep--merge           同上
```

普查：16/38 在途 change 缺 review=0 或 verify=0（add-wave-close-liveness、ledger-repo-repoint、
tide-blueprint-change-impact、tide-budget-aware-ordering、tide-bundle-coherence-gate 等），
每个都有若干活卡，所以这不是个案而是常态：**旧计划的写法（只声明实施卡）会让整条链死在 merge 门前**。

既有缺口旁证：`docsOnlyPlanOf` 只对纯文档计划自动合成 combined 判官卡
（add-judge-batching），**有代码实施卡的旧计划没有等价合成**；admit 的
`:review`/`:verify` 检查（verify ← task.gate byRole=verifier）又没有「无判官行 = 无需判官」的读法。

## What Changes

1. **判官阶段合成推广**：`combinedPlanInfoOf` 的自动合并从「docs-only」扩到「一切
   声明了 implement 但缺 review/verify 的计划」——合成一张 `review-verify` 卡
   （kind: review，role: tide-reviewer，workflow 内含 tide-regate --role verifier，
   与现有 combined 卡同一模板）。实施卡 kind=implement 保留不变。
2. **`needs` 自动重挂**：合成卡 needs = 该计划所有 implement 卡的 id 并集。
3. **admit 读法对齐**：计划（含合成后）只有一处判官行时，`:review`/`:verify` 缺行
   即「等这张卡」而不是「计划缺失」；缺行且无合成（纯手写、review_verify 未声明、
   无 implement）才沿用现状提示补卡。
4. **不静默**：合成发生处打印一行（change、合成卡 id、来源理由），tests 断言
   docs-only 与 mixed 两条路径。

## 判据

- 正例：只有 implement 卡的计划 build 后含一张 review-verify（needs=实施卡并集），
  admit 不再报「计划缺 verify 段」而是「等合成卡」。
- 负例 1：显式声明 review/verify 的计划不受影响（不重复合成）。
- 负例 2：`review_verify: combined` 显式路径保持原行为。
- 负例 3：零 implement 且零判官的计划仍报缺卡（不凭空造判官）。
- 存量：16 个在途 change 不动文件，重跑一轮 build 后 merge 卡不再因 admit fail 死循环。
