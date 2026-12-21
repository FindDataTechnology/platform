# 任务：tide-convergence-corrective

- [x] 1.1 convergence 续轮带 corrective addendum（opening_only verdict 驱动） — **verify**: 单测 + fixture 真跑

## 交付物

- `specs/tide-convergence-corrective/spec.md` — ADDED Requirements: corrective addendum 三 Scenario
- `test-corrective-addendum.mjs` — 4 条单测（2 pass / 2 fail 红绿对照：当前实现缺 corrective addendum，测试红；实现后应全绿）
- `.openspec.yaml` — 移除 `skip_specs: true`，让 spec delta 进入正式规格

## 实现面（需 tide 合并后落 `server/tide-task-card.js`）

`buildTideContinuePrompt` 在 `verdict.reason === "opening_only_no_deliverable"` 时，于 `buildTidePrompt(card)` 前插入 corrective 段：

```
⚠ 上一轮只输出了开场白，没有文件交付（白名单命中 0 个文件，0 个新提交）。
本轮要求：至少修改一个白名单文件（列出文件名），或给出完成结论。
```

非 `opening_only_no_deliverable` 的 `not_converged` 原因不注入此段。
