---
story: none
story_exempt_reason: "纯工具/测试基建：facet CLI bundle 构建漏拷 pg-sync worker（PG 后端下 bundle 每次查询 120s 超时回空）——机制面，产品故事由 tide 蓝图另行承接"
---

# Proposal: tide-bundle-cli-pg-worker — 构建 bundle 时把 pg-sync-worker.js 落到 dist/ 与 dist/board/

## Why（2026-12-20 10:44–10:56 巡检 #29 实测）

巡检 #29 里 `bl-tide-admit-write-dedup-pg--1.1` 被 gate 判 block：`bundle_coherence=fail:dual_end_diverges`
（`facet tide blueprint list --json` 的 bundle 端 vs 源码端对不上：bundle verified 8 / blocked 9 / ready 22，source 6 / 25 / 8）。

- 根因一（bundle 陈旧）：`/opt/homebrew/bin/facet` → `~/finddata/paas-tide/facet/cli`（npm link），dist 构建于
  12-19 07:09，早于 12-19 21:39 合入的「直连 SQLite 读写面改为 PG 优先」（7549e69dc）。旧 bundle 读的是 SQLite 镜像，
  源码走 PG → 双端对拍必炸。被该闸判 block 的卡：12-18 起 8 张（acp-turn-watchdog 1.1/1.3、proposer-scenario-evidence-axis 1.1、
  harness-launch-spec-declarative 1.2、add-multi-host-fleet 1.1、multi-harness-ladder 3.2、tide-lane-seed-change-dir 1.1、
  tide-admit-write-dedup-pg 1.1）。
- 巡检 #29 在**主树**重跑 `node scripts/build-facet-cli.mjs`（10.3s，rc=0，构建冒烟全过）后，双端反而变成
  「bundle 所有板 verified 0 / blocked 0」且每条命令耗时 ~2 分钟（user CPU 0.7s，全是等待）。
- 根因二（本次新发现，真正的坑）：`lib/pg-sync.js` 用 `new Worker(path.join(HERE, "pg-sync-worker.js"))`
  按 `import.meta.url` 同目录起线程；打进 bundle 后 `HERE` = `facet/cli/dist`，而 `scripts/build-facet-cli.mjs`
  只拷了 3 个 JSON（harness-catalog / runtime-profiles / builtin-capabilities）到 dist 与 dist/board，
  **没有拷 `lib/pg-sync-worker.js`** → worker 起不来 → 每次同步查询 `Atomics.wait` 等满 120s 上限 → 回空。
  构建冒烟跑的是 SQLite（`TIDE_DB=…build-smoke-tide.db`），永远抓不到这条 PG 路径。
- 手工把 `lib/pg-sync-worker.js` 拷进 `facet/cli/dist/` 后：`facet tide budget status` 0.49s 返回真实 PG 数据；
  `facet tide blueprint list --json` 17s 返回且与源码端逐字段相等（kpi diff 0、verdict diff 0）。
- 本轮已做 break-glass 热补（`scripts/build-facet-cli.mjs` 增 6 行拷贝循环，主树未提交；随后两次重建验证：
  `dist/pg-sync-worker.js` 与 `dist/board/pg-sync-worker.js` 均 4199B 落盘，`facet tide budget status` 正常）。
  另有副作用：第二次重建清空 dist 的 ~10s 窗口内 `bl-lex-private-distribution-full` 的 `facet chat` spawn ENOENT → 已 requeue。

## What Changes

1. `scripts/build-facet-cli.mjs`：构建后把 `lib/pg-sync-worker.js` 拷到 `distDir` 与 `dist/board/`（board bundle 的
   `index.js` 同样内联了 pg-sync.js，`grep -c pg-sync-worker dist/board/index.js` = 1）；
2. 构建期断言：若 `lib/pg-sync-worker.js` 存在，则 `dist/pg-sync-worker.js` 与 `dist/board/pg-sync-worker.js` 必须存在且非空，
   否则 `build-facet-cli` 退出码非 0（把「bundle 丢 worker」挡在发版前，不靠构建冒烟的 SQLite 路径）；
3. 新增回归测试 `scripts/test-build-facet-cli-worker.mjs`：读 `scripts/build-facet-cli.mjs` 断言拷贝循环覆盖
   `distDir` 与 `path.dirname(boardOut)` 两处；并在临时目录调用真实构建（或断言 dist 里 worker 已存在）验证可红可绿。

## Acceptance

- 改前必红：`node scripts/build-facet-cli.mjs` 后 `facet/cli/dist/pg-sync-worker.js` 不存在（或新测试红）。
- 改后：`node scripts/build-facet-cli.mjs` rc=0，`dist/pg-sync-worker.js` 与 `dist/board/pg-sync-worker.js` 存在；
  `TIDE_PG_*` env 下 `facet tide budget status` < 5s 返回非空（不再 120s 超时回空）；`node --test scripts/test-build-facet-cli-worker.mjs` 绿。
- `openspec validate tide-bundle-cli-pg-worker --strict` 通过。