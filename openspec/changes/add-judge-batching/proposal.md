---
story: none
story_exempt_reason: "纯工具/测试基建：tide 判官阶段合批——调度机制面，产品故事由 tide 蓝图另行承接"
---
# Proposal: add-judge-batching

## Why（数据）

- **判官卡积压严重**：2026-12-13 实测 `~/.facet/tide.db` 显示 judge 阶段（review 53 + verify 24 = 77 张）远超 implement 阶段（54 张），判官成为吞吐瓶颈。
- **Memo B1 已定修法**：`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md` §B1 规定：① `tasks.yaml` 支持 `review_verify: combined` → 一张 judge 卡，prompt 先按 reviewer 面写判词再按 verifier 面跑 gate，两个产物都落；② docs-only change（白名单 ⊆ `openspec/**/*.md` + `product-blueprints/*.yaml`）自动 combined。
- **docs-only 占比可观**：开放 tasks.yaml 中 10 个同时含 review+verify 的 plan，3 个为 docs-only（add-domain-blueprints-lex, add-ops-blueprint, platform-single-node-unpin）；36 个含 implement 行的 plan 中 7 个为 docs-only。自动合批可直接消除这部分判官卡。

## What Changes

1. **Plan 级字段 `review_verify: combined`**：在 `tasks.yaml` 顶层允许该值，`validateTaskPlan` 仅接受 `combined`，其它值直接报错。
2. **合批卡生成**：`planCardSpecs` 对 combined plan 仅产出一张 `bl-<change>--review-verify`（kind=review, role=tide-reviewer），其 prompt = reviewer 面（写 wave_reviews 行）+ verifier 面（跑 `node scripts/tide-regate.mjs <taskId> --role verifier` 落 task.gate byRole=verifier）。
3. **Docs-only 自动合批**：当每张 implement 卡的 `files` ⊆ `openspec/**/*.md|*.yaml` ∪ `product-blueprints/*.yaml` 时，视为 combined，dispatch 报告必须显式记录 `docs-only auto-combined`，严禁静默。
4. **mergeGateFor verify 证据扩展**：现有 fallback（`server/tide-task-plan.js:729-752`）仅扫 implement 行的 `verifierGateEvidenceOf`（byRole=verifier ∧ 四检 pass ∨ env_gated_pending）。拓宽为：优先接受 combined 判官卡的 verifier-grade task.gate，回退保留 implement 卡路径。单纯 review 行（verdict pass 但无 verifier-grade task.gate）仍视为 verify 缺失——作为负向对照。

## Impact

- 判官卡数量预估下降 30–40%（docs-only 自动合批 + 显式 combined 采纳）。
- 同一 worker 同时产出 review 判词与 gate 证据，独立性减半 —— 通过“双产物必须齐全”且“非 docs-only 默认不合批”缓解。
- 现有 plan 零侵入：字段可选，legacy 路径完全保留。

## 判据

1. `node --test server/tide-task-plan.combined.test.js` 通过（combined 卡生成、prompt 含双面、wave_reviews+task.gate 均落）。
2. `notes/review.md` 含「判据」字样（reviewer 面判词落盘证据）。
3. `npx openspec validate add-judge-batching --strict` 绿。
