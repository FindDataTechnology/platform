---
stories: [us-tide-aging-no-starvation, us-tide-supersede-retires-ghosts, us-tide-judge-file-reachable, us-tide-worktree-per-change, us-tide-reader-judges-what-matters, us-tide-fleet-observable, us-tide-browser-evidence-local-and-cloud, us-tide-half-landed-recoverable, us-tide-dispatch-opens-wave, us-tide-wave-close-recoverable, us-tide-card-lifecycle-intervention, us-tide-dispatch-log-truthful, us-tide-blueprint-drives-itself, us-tide-evidence-per-change]
---

## Stories

- us-tide-aging-no-starvation
- us-tide-supersede-retires-ghosts
- us-tide-judge-file-reachable
- us-tide-worktree-per-change
- us-tide-reader-judges-what-matters
- us-tide-fleet-observable
- us-tide-browser-evidence-local-and-cloud
- us-tide-half-landed-recoverable
- us-tide-dispatch-opens-wave
- us-tide-wave-close-recoverable
- us-tide-card-lifecycle-intervention
- us-tide-dispatch-log-truthful
- us-tide-blueprint-drives-itself
- us-tide-evidence-per-change

# Proposal: tide-blueprint-evidence

## Why（用户 2026-12-14 定调「实现 tide 的蓝图」）

tide 蓝图的 18 条故事当前 0 条 verified——11 条 ready 的没有承载 change 的
acceptance 声明（`openspec/changes/<id>/acceptance.yaml`），所以聚合器
（lib/story-verdict.js）永远看不到场景证据。12-14 通夜恰好落了一批带回归测试
的机制修复，它们正是这 7 条新故事的判据对象：把「已写好的判据」与「已存在的
测试」用 acceptance.yaml 接线，真判官岗跑一遍即可结转 verified——蓝图从死资产
变成台账事实。

## What Changes

1. 新增本 change 的 `acceptance.yaml`：把 14 条故事（本轮全部新故事 + 已实现待声明的旧故事）
   的场景绑到 12-14 已绿的回归测试与可机检命令上——v1 曾写「浏览器证据/舰队可读两条不在本
   change 声明」，后续扩声明时改了 acceptance.yaml 却没回改本节，导致 proposal 与声明自相
   矛盾（review MUST-1 判红成立，2026-12-14）。现状以 `acceptance.yaml` 的 19 条场景为准。
2. 浏览器证据（fleet-observable / browser-evidence-local-and-cloud）的判据用仓内 board 与
   evidence-route 测试（facet/tide-human-board.test.mjs、facet/evidence-route.test.mjs、
   facet/evidence-chain-e2e.test.mjs）机检——不需要 live steel，本 change 内声明。
3. 验证岗在本 change 上跑一轮 `--role verifier`，gate acceptance 产出
   `<storyId>.<scenarioId>` 证据条目，聚合器据此把故事结转。

## Out of scope

- 不改聚合器/声明器的契约（三者已在位，缺的只是声明数据）。
- 不给旧故事补声明——它们各自有承载 change（见 `tide blueprint` 读数的
  changes(…) 列），等各自收编。
