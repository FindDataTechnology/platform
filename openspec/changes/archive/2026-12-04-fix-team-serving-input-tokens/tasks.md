# Tasks

> 前提已在 2026-12-04 取证（对 gitee/main）。修在 `paas/server/team-serving.js`。

## 0. 取证

- [x] 0.1 `sed -n '66,72p'` ⇒ 只估算输出且 CJK 4:1。
- [x] 0.2 `sed -n '220,230p;274,284p;304,314p'` ⇒ 只扣输出。
- [x] 0.3 复现：输入从不入账。

## 1. 实现

- [x] 1.1 dispatch 未暴露 provider usage，故按输入+输出保守估算。
- [x] 1.2 输入（prompt）在 dispatch 前扣费；输出照旧；CJK 按 1 字 1 token。
- [x] 1.3 `estimateTokens` 注释与账本口径对齐（不再自称仅护栏）。

## 2. 负例（旧实现必红）

- [x] 2.1 2000 CJK 输入 + "ok" 回复 ⇒ 记账 ≥2000；旧实现 ~1 ⇒ 红。
- [x] 2.2 CJK 不再 4:1 低估（基本区 + 扩展 A 3400-4DBF + 标点 3000-303F + 假名/谚文/全角均计 1）。
- [x] 2.3 输出增量仍精确记账（正例）。
- [x] 2.4 配额超限在真实用量下正确拒绝（mid-stream 用例）。
- [x] 2.5 旧实现跑 2.1 确认红（`✖ the prompt is billed as input …`），再实现转绿。

## 3. 回归与交付

- [x] 3.1 serving 测试全绿（`test-team-serving-a2a` 17/17）。
- [~] 3.2 走 paas 发布通道；上产后大输入复验（脱敏）——发布线单独执行，本 change 只到代码+测试。
- [x] 3.3 勾选与证据写回，交接 finddata-4a。

## 证据

- 绿：`node --test scripts/test-team-serving-a2a.mjs`（17 pass）。
- 红：临时还原 `team-serving.js` 后同一测试 `✖ the prompt is billed as input, not only the reply`（fail 1）。
