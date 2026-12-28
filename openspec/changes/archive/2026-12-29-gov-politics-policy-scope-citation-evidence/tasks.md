# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/policy-scope-citation.js` 与 `lib/policy-scope-citation.test.mjs`：政策文件作用面契约形状读取器（条/款/段锚点、原文引用、解读、出处 ref、冲突组并排保留、判断信封 fail-closed、可检验推翻条件、行动建议守卫、无原文缺口不编造）与 12 条单测
- [x] 1.2 新增合成契约样例 `test/fixtures/gov/zhengxin-policy-scope.json`（显式 `_fixture.not_a_receipt=true`，非 virtual/zhengxin 实时回执）与 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-policy-scope-citation.acc-gov-scope-1` / `acc-gov-scope-2` 场景判据
- [x] 1.3 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 7）为底，为 `us-gov-policy-scope-citation` 登记 `links.changes: [gov-politics-policy-scope-citation-evidence]` 与指针注释，version 7→8 并追加 history v8（不改故事正文、acceptance 文本与 draft 状态）
- [x] 1.4 新增 `acceptance.yaml` 与 `specs/gov-politics-policy-scope-citation-evidence/spec.md`，以真实可跑命令声明覆盖 `acc-gov-scope-1` / `acc-gov-scope-2`，并锁住「合成样例不构成实时回执、故事保持 draft」的证据边界

## 2. 验证

- [x] 2.1 复跑 `node --test lib/policy-scope-citation.test.mjs`（12/12 pass）
- [x] 2.2 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-policy-scope-citation --scenario acc-gov-scope-1` 与 `--scenario acc-gov-scope-2`，两条均 `pass`；并用变异样例证明判据会红（fail-closed）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs gov-politics-policy-scope-citation-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml`、`openspec validate gov-politics-policy-scope-citation-evidence --strict` 与 `node scripts/openspec-ensure-purpose.mjs --root . --change gov-politics-policy-scope-citation-evidence`

## Workflow follow-up

- 归档时合并 `specs/gov-politics-policy-scope-citation-evidence/spec.md` 到 `openspec/specs/gov-politics-policy-scope-citation-evidence/spec.md`，并确认 Goal Loop 扫描不再以 `no-carrier` 报 `us-gov-policy-scope-citation` 故事缺口。
- 后续拿到 `virtual/zhengxin` 政策文件作用面带日期的真实调用回执后，再评估是否把 `us-gov-policy-scope-citation` 升为 `verified`；当前不手改。