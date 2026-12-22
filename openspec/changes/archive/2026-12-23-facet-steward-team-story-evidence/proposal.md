---
stories:
  - us-steward-official-starter
  - us-steward-team-discovery
  - us-steward-team-info
  - us-steward-work-plan
  - us-steward-advice-system-tasks
  - us-steward-three-layer-interface
  - us-steward-digital-twin-brain
  - us-steward-cross-machine-dispatch
---

# Proposal: facet-steward-team-story-evidence

## Stories

- us-steward-official-starter
- us-steward-team-discovery
- us-steward-team-info
- us-steward-work-plan
- us-steward-advice-system-tasks
- us-steward-three-layer-interface
- us-steward-digital-twin-brain
- us-steward-cross-machine-dispatch

## Why

蓝图 `facet-steward-team` 的 8 条故事（官方 starter / 团队发现 / 团队信息 / 工作计划 / 建议与系统任务 / 三层接口 / 数字分身大脑 / 跨机派发）此前 0 声明 0 探针，`tide-blueprint board` 的 evidenceGaps 把它们永远算作未覆盖。故事的能力其实已在 `lib/steward-team-contract.js`、`lib/steward-team-discovery.js`、`lib/steward-work-plan.js`、`lib/steward-advice.js`、`lib/steward-twin.js`、`server/team-dispatch.js`、`facet/cli/facet.js` 与官方种子里落地，缺的只是可判的探针与声明。

## What Changes

1. `scripts/test-facet-steward-team-stories.mjs`：25 条场景判据，逐条对真实实现求值（真模块调用 / 真种子实化 / 真 CLI a2a 回调），能红能绿。
2. `openspec/changes/facet-steward-team-story-evidence/acceptance.yaml`：25 条 dotted 声明（`command-succeeds`）。

## 不在本 change

- 不改蓝图、不改产品代码、不改其它 change。
- 故事双侧登记（`product-blueprints/facet-steward-team.yaml` 各故事 `links.changes` 挂本 change）留给主线：声明校验器要求该关系，本批边界不允许改蓝图。

## 判据

- 25 条探针逐一 `pass <story>.<scenario>: …`；
- `openspec validate facet-steward-team-story-evidence --strict` 通过。
