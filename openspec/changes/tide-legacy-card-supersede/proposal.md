---
stories: [us-tide-supersede-retires-ghosts, us-tide-ledger-answers-anytime]
---

## Stories

- us-tide-supersede-retires-ghosts — 被分卡取代的旧形态卡自动退役，且不得误伤活卡
- us-tide-ledger-answers-anytime — 任何时刻能从台账答出谁在跑什么、卡在哪。

# Proposal: tide-legacy-card-supersede

## Why（2026-12-14 05:40 实测）

tasks.yaml 分卡机制之前注册的「整 change 单卡」（task_id == `bl-<changeId>`，无 `--N`）
在 change 后续获得 tasks.yaml 分卡后**永不退役**。实测 15 张此类卡卡在
ready/queued（edge-entry-multi-live、career-wave1-compat-entry、
flotilla-multi-device-session-layer、fix-ci-ci-20261213…）。

后果链：
1. 这些卡对每轮 pool 都是「有活干」——change 永远不会显示为 idle；
2. guard 1.2 的「非 merge 活卡全部 needs 挂在 blocked 前置」过滤对它们永不触发
   （legacy 卡 needs=[]，不挂在任何 blocked 上）——finddata-39 05:25 观察到
   edge-entry/wave-close 每拍仍被拉起、lane 秒退，根因即此；
3. legacy 卡的 acceptance 是旧形状（tasks.md 勾选面），harness tiering 判不到，
   常被 doubao 20min 死线杀。

## What Changes

1. **tide inspect --apply 增一条 heal**：legacy 单卡（task_id==`bl-<change>`）
   且其 change 的 tasks.yaml 已声明分卡（台账存在 `bl-<change>--*` 行）→
   卡转 `cancelled`，写 `task.legacy_card_superseded` 事件（含被分卡替代的证据：
   兄弟卡 id 列表）。
2. **drive 的 inventory 在同一判据下跳过 legacy 卡**（heal 未跑到时也不再把它们
   当活卡拉起）。
3. **不误伤**：tasks.yaml 不存在 / 尚无分卡行的 change 的 legacy 卡不动
   （那是真正的整 change 卡形态）。

## 判据

- 正例：edge-entry-multi-live 的 legacy 卡 → cancelled + 事件，drive 不再拉起。
- 负例：无 tasks.yaml 的 change 的 legacy 卡不动。
- 负例：分卡行全 done 后 legacy 卡同样 supersede（它追的是旧交付形态，不是新事实）。
