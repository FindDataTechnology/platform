---
stories:
  - us-agent-activity-timeline
  - us-board-is-usable
  - us-board-per-personal-ledger
  - us-board-reads-are-honest
  - us-human-attention-queue
  - us-human-intervention
  - us-local-pack-dashboards
  - us-many-pack-dashboards
---

# Proposal: tide-dashboard-story-evidence-batch1

## Stories

- us-agent-activity-timeline
- us-board-is-usable
- us-board-per-personal-ledger
- us-board-reads-are-honest
- us-human-attention-queue
- us-human-intervention
- us-local-pack-dashboards
- us-many-pack-dashboards


## Why

蓝图 `tide-dashboard` 有 12 条已挂 change 的故事场景没有证据（第四发现轴 evidenceGaps，2026-12-18）——上一批证据 change 只声明了一部分就归档，剩下的场景永远停在 covered=false。本批接 24 个场景：

- `us-local-pack-dashboards`：ac-lpd-1, ac-lpd-2, ac-lpd-3, ac-lpd-4
- `us-agent-activity-timeline`：ac-aat-1, ac-aat-2, ac-aat-3
- `us-human-intervention`：ac-hi-1, ac-hi-2, ac-hi-3
- `us-board-reads-are-honest`：ac-hbr-1, ac-hbr-2, ac-hbr-3
- `us-board-per-personal-ledger`：ac-bpp-1, ac-bpp-2, ac-bpp-3
- `us-many-pack-dashboards`：ac-mpd-1, ac-mpd-2, ac-mpd-3
- `us-board-is-usable`：ac-biu-1, ac-biu-2, ac-biu-3
- `us-human-attention-queue`：ac-haq-2, ac-haq-3

## What Changes

1. `scripts/test-tide-dashboard-stories.mjs`：24 条场景判据（TODO 桩先红，逐条换成真实锚）。
2. `openspec/changes/tide-dashboard-story-evidence-batch1/acceptance.yaml`：24 条 dotted 声明。
3. 蓝图 `tide-dashboard` 的故事双侧登记（links.changes 挂本 change）。

## 判据

- `node scripts/check-story-acceptance-decl.mjs tide-dashboard-story-evidence-batch1` 通过（故事/场景存在且双侧登记）；
- 下一轮 `tide-blueprint board` 中该产品 evidenceGaps 读数下降。
