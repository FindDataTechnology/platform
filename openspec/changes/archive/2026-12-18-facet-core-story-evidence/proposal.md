stories:
  - us-local-zero-dependency
  - us-one-core-two-hosts
  - us-plugin-add-only-diff
  - us-proposer-writes-conforming-blueprint
  - us-stories-climb-to-verified
  - us-facet-acp-conversation
  - us-facet-multi-agent-experience
  - us-facet-task-dashboard
  - us-facet-paas-line-boundary
  - us-slot-policy-shared-plane
  - us-facet-team-knowledge-surface

# facet-core 故事证据：10 条 ready 故事 · 24 条场景判据

## Why

facet-core 是业务层核心域（11 条故事全挂 change，10 条 ready），但 0 条 verified：
没有任何可执行的场景判据锚。按 `story-evidence-binding` 契约补齐 producer 端。

## What Changes

1. `product-blueprints/facet-core.yaml`：10 条 ready 故事 links.changes 挂本 change（双侧登记）；版本 29→30。
2. `scripts/test-facet-core-stories.mjs`：24 条场景判据，全部为真实锚（grep 零命中、文件存在、校验器退出码、实现符号在场）。诚实口径：缺的能力（如 audit-ledger 插件）报红而不是编绿。
3. `openspec/changes/facet-core-story-evidence/acceptance.yaml`：dotted 场景声明 22 条。
4. `docs/facet-host-branch-whitelist.md`：宿主分支 10 处逐行分类（①功能分支 0）。

## 已知缺口（不纳入本 change）

- `us-plugin-add-only-diff`：audit-ledger 插件包未交付（探针如实红）；待能力落地后另起 change 补证据。

## Impact

- 判据入口：`node scripts/check-story-acceptance-decl.mjs facet-core-story-evidence` → 24 scenarios valid
- 全量实跑：22/22 pass（2026-12-17 01:1x 实测）
