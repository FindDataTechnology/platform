---
stories:
  - us-ym-admin-surface
  - us-ym-agent-private
  - us-ym-cross-session
  - us-ym-handoff
  - us-ym-handoff-closure
  - us-ym-links-network
  - us-ym-pack-shared
  - us-ym-recall-quality
  - us-ym-temp-share
  - us-ym-temporal-truth
---

# Proposal: yongyi-memory-story-evidence-batch1

## Stories

- us-ym-admin-surface
- us-ym-agent-private
- us-ym-cross-session
- us-ym-handoff
- us-ym-handoff-closure
- us-ym-links-network
- us-ym-pack-shared
- us-ym-recall-quality
- us-ym-temp-share
- us-ym-temporal-truth


## Why

蓝图 `yongyi-memory` 有 10 条已挂 change 的故事场景没有证据（第四发现轴 evidenceGaps，2026-12-18）——上一批证据 change 只声明了一部分就归档，剩下的场景永远停在 covered=false。本批接 20 个场景：

- `us-ym-cross-session`：A1, A2
- `us-ym-handoff`：A1, A2
- `us-ym-agent-private`：A1, A2
- `us-ym-pack-shared`：A1, A2
- `us-ym-temp-share`：A1, A2
- `us-ym-admin-surface`：A1, A2
- `us-ym-temporal-truth`：A1, A2
- `us-ym-links-network`：A1, A2
- `us-ym-recall-quality`：A1, A2
- `us-ym-handoff-closure`：A1, A2

## What Changes

1. `scripts/test-yongyi-memory-stories.mjs`：20 条场景判据（TODO 桩先红，逐条换成真实锚）。
2. `openspec/changes/yongyi-memory-story-evidence-batch1/acceptance.yaml`：20 条 dotted 声明。
3. 蓝图 `yongyi-memory` 的故事双侧登记（links.changes 挂本 change）。

## 判据

- `node scripts/check-story-acceptance-decl.mjs yongyi-memory-story-evidence-batch1` 通过（故事/场景存在且双侧登记）；
- 下一轮 `tide-blueprint board` 中该产品 evidenceGaps 读数下降。
