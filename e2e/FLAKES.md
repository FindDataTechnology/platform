# Known-flaky e2e tests

Tests that fail intermittently and pass on retry — recorded so a red solo run is
not chased as a product bug. CI runs `retries: 2`, which masks these; this ledger
is where the flake is owned.

- 2026-12-07 fixed: `command-palette-objects.spec.js` (Ctrl-Enter case — visibility
  wait added after `fill`, so it no longer presses before the filtered item renders).
- 2026-12-12 known-flaky: `task-lifecycle.spec.js` — same commit, different outcomes =
  flake by definition. Evidence: snapshot 33 aggregator job 150398027101 artifact
  shows `status: flaky`, attempts `[timedOut×1, passed×1]` — first attempt hit the
  test's own 180s ceiling (it waits up to 120s for a real server to drive a cron job
  to `failed`), retry passed. Snapshot 30 showed the identical shape. The aggregator
  cannot see retries, so without this ledger every snapshot reds on it.
- 2026-12-12 known-flaky (unit shards): `scripts/test-agent-runner.mjs` 4.4
  capacity (snapshot f8cd6c0e2, unit shard 3/8) — same blob as the previous
  all-green snapshot 484c1848c (`c9e9cfa7ef`), failed at its own 15s ceiling on
  the CI runner while passing locally in 293ms (50× margin: runner-load timing,
  not logic). And `scripts/test-archive-rsa.mjs` (unit shard 8/8, same two
  snapshots, same blob `732005c49e`) — `unable to open database file` in the
  shard's sandbox tmp path, local 6/6 green; environment failure under shard
  concurrency. Both independently reproduced green locally 2026-12-12 15:41.- 2026-12-12 known-flaky (unit shard 4): `scripts/test-harness-adapter.mjs` 的
  `[acp] mapping: session/cancel converges the parked turn` — snapshot 893add895
  (unit shard 4/8) 撞用例自身 60s 上限；本地全文件 23/23 通过。与
  test-agent-runner 4.4 同族（starved runner 时序）。本地复现命令：
  `node --test scripts/test-harness-adapter.mjs`。
  **已根治（2026-12-13）**：park 从 120s 缩到 30s——120s 把「cancel 未投递」
  与正常 park 搅在同一尺度，病态时烧满 120s（shard 6 实测 120.08s）；30s 对
  正常 cancel round-trip（毫秒级）有 1000× 余量，且病态暴露代价降至 30s。
- 2026-12-12 known-flaky (unit shard 6): `scripts/test-mp-single-auth.mjs` —
  snapshot 12dab141f (unit shard 6/8) 报 `server.js never started listening`
  （15.1s 即失败，非满额等待）；本地同树同文件 20/20 通过。与既有一族一致：
  starved runner 上 server 起监听慢于用例预算。本地复现命令：
  `node --test scripts/test-mp-single-auth.mjs`。
- 2026-12-12 known-flaky (unit shard 6): `scripts/test-paper-trading-credentials.mjs`
  「401 …flips stale exactly once」(snapshot a11583c4d, unit shard 6/8) —
  case 166.3s 打满 165s poll 预算后 stale 未翻（165s poll 贴 170s 用例上限的
  既有 invariant 在 starved runner 上余量不足）；本地同文件 16/16 通过。
  升级路径：把 poll 重写为「按 wall-clock deadline 轮询」而非次数×间隔。
  本地复现：`node --test scripts/test-paper-trading-credentials.mjs`。
- 2026-12-13 known-flaky (e2e shard 3): `e2e/plugins-supply.spec.js` —
  「an unavailable roster says so without hiding the catalogue」(snapshot
  bbe844fc0, e2e shard 3/4) `plugin-catalog-unavailable` 5s 内未出现；
  **同一份代码**在前两刀（4b23e2973 / a11583c4d）shard 3 均为 success，
  33aafb736→main 的 web/packages/e2e diff 为空——按构造即 flake（CI 负载下
  的渲染时序），非回归。aggregator 判决「no flake history → regression」在
  记录本条后应转为 flake；再出现时按 standalone 3× 复核。
- 2026-12-14 known-flaky (e2e): `e2e/resources-page.spec.js` —
  「the tag gesture edits in place and saves the parsed set」
  (run 49179038793, snapshot ccad83bd5) `toBeVisible` 5s 超时，
  无 flake 史。初判「no flake history → regression」；standalone 3× 真跑
  全绿（34.4s/33.0s/34.9s，exit 0），spec 零 diff（ccad83bd5..HEAD 空）——
  按仓库既有纪律，3×绿→加台账带证据。CI 红归因 lane 负载 / 渲染时序，
  非产品回归。
- 2026-12-14 known-flaky (e2e): `e2e/chat-polish.spec.js` —
  「8.4 in-session title rename updates the sidebar row」(run 49221540133,
  snapshot 1b2dec4835) 无 flake 史触发 instant-fail；同轮 13 个在册条目里
  7 个也红（gate: "6 ran clean, 7 went red"）——共享 lane 整体饿死，
  8 reds 本就在预算 10 内。standalone 3× 真跑全绿
  （18.1s/12.5s/12.8s，exit 0），spec 零 diff。证据：
  `openspec/changes/fix-ci-ci-20261214/notes/chat-polish-standalone-3x.md`。
  归因 lane 负载，非产品回归；数轮干净后移出台账。完整 3× 记录另见
  `openspec/changes/fix-ci-ci-20261214/notes/chat-polish-standalone-3x.md`。
- 2026-12-15 known-flaky: `delegation.spec.js` 的 dead-LLM 用例（REST delegate →
  manual task row）— snapshot 1427ed82（job 152030150167）实证：`data-job-state`
  持续 243 次轮询停在 `queued`，120s 超时；同文件单独跑（历史 fad3cbd33 的修复后）
  与最近绿快照一致。形态与 task-lifecycle 同族：真服务 + dead-gateway 下 child
  消费时序在 CI 慢 runner 上超过断言窗口，retry 通过。聚合闸不能看 retry，台账
  在此记录归属。修法方向（不在今晚）：断言改为「先等 running 或终态，再等 failed」
  或把窗口对齐 child 消费预算。
