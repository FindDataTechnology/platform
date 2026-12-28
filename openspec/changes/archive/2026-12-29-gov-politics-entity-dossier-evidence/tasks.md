# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/entity-dossier.js` 与 `lib/entity-dossier.test.mjs`：实体档案/谱系契约形状读取器（身份、出处、出入边逐条 ref、条数核对、判断信封 fail-closed、可检验推翻条件、行动建议守卫）与 10 条单测
- [x] 1.2 新增合成契约样例 `test/fixtures/gov/zhengxin-entity-dossier.json`（显式 `_fixture.not_a_receipt=true`，非 virtual/zhengxin 实时回执）与 `scripts/test-gov-politics-stories.mjs` 的 `us-gov-entity-dossier.acc-gov-9` / `acc-gov-10` 场景判据
- [x] 1.3 以最新 main 的 `product-blueprints/gov-politics.yaml`（version 7，已含 `us-gov-dossier-timeline` 证据载体）为底，为 `us-gov-entity-dossier` 登记 `links.changes: [gov-politics-entity-dossier-evidence]` 与指针注释（不改 version/history 以避免与并行包冲突；不改故事正文、acceptance 文本与 draft 状态）
- [x] 1.4 新增 `acceptance.yaml` 与 `specs/gov-politics-entity-dossier-evidence/spec.md`，以真实可跑命令声明覆盖 `acc-gov-9` / `acc-gov-10`，并锁住「合成样例不构成实时回执、故事保持 draft」的证据边界

## 2. 验证

- [x] 2.1 复跑 `node --test lib/entity-dossier.test.mjs`（10/10 pass）与 `node --test lib/entity-dossier-timeline.test.mjs`（回归）
- [x] 2.2 复跑 `node scripts/test-gov-politics-stories.mjs --story us-gov-entity-dossier --scenario acc-gov-9` 与 `--scenario acc-gov-10`，两条均 `pass`；并用变异样例证明判据会红（fail-closed）
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs gov-politics-entity-dossier-evidence`、`node scripts/check-product-blueprint.mjs --strict product-blueprints/gov-politics.yaml`、`openspec validate gov-politics-entity-dossier-evidence --strict` 与 `node scripts/openspec-ensure-purpose.mjs --root . --change gov-politics-entity-dossier-evidence`

## Workflow follow-up

- 归档时合并 `specs/gov-politics-entity-dossier-evidence/spec.md` 到 `openspec/specs/gov-politics-entity-dossier-evidence/spec.md`，并确认 Goal Loop 扫描不再以 `no-carrier` 报 `us-gov-entity-dossier` 故事缺口。
- 后续拿到 `virtual/zhengxin` `entity_dossier` 带日期的真实调用回执后，再评估是否把 `us-gov-entity-dossier` 升为 `verified`；当前不手改。