# facet-core 故事证据：10 条 ready 故事 · 24 条场景判据

## Why

facet-core 是业务层核心域（11 条故事全挂 change，10 条 ready），但 0 条 verified：
没有任何可执行的场景判据锚。按 `story-evidence-binding` 契约补齐 producer 端。

## What Changes

1. `product-blueprints/facet-core.yaml`：10 条 ready 故事 links.changes 挂本 change（双侧登记）；版本 29→30。
2. `scripts/test-facet-core-stories.mjs`：24 条场景判据，全部为真实锚（grep 零命中、文件存在、校验器退出码、实现符号在场）。诚实口径：缺的能力（如 audit-ledger 插件）报红而不是编绿。
3. `openspec/changes/facet-core-story-evidence/acceptance.yaml`：dotted 场景声明 24 条。

## 已知红锚（探针如实报）

- `us-plugin-add-only-diff.ac-pad-1/2`：audit-ledger 插件包不在仓内——该能力未交付。

## Impact

- 判据入口：`node scripts/check-story-acceptance-decl.mjs facet-core-story-evidence` → 24 scenarios valid
- 全量实跑：24/24 pass（2026-12-17 00:5x 实测）
