# tide-bundle-cli-pg-worker Specification

## Purpose
巡检 #29 里 bl-tide-admit-write-dedup-pg--1.1 被 gate 判 block：bundle_coherence=fail:dual_end_diverges （facet tide blueprint list --json 的 bundle 端 vs 源码端对不上：bundle verified 8 / blocked 9 / ready 22，source 6 / 25 / 8）。

## Requirements

### Requirement: 构建 bundle 时必须落盘 pg-sync worker

`scripts/build-facet-cli.mjs` 在构建出 `facet/cli/dist/facet.js` 与 `facet/cli/dist/board/index.js` 之后，
MUST 把 `lib/pg-sync-worker.js` 拷到 `facet/cli/dist/pg-sync-worker.js` 与
`facet/cli/dist/board/pg-sync-worker.js`（bundle 内 `lib/pg-sync.js` 用
`new Worker(path.join(HERE, "pg-sync-worker.js"))`，`HERE` 在 bundle 里等于 dist 目录）。

#### Scenario: 构建后两处 worker 均存在

- **WHEN** 在仓根执行 `node scripts/build-facet-cli.mjs` 且 rc=0
- **THEN** `facet/cli/dist/pg-sync-worker.js` 与 `facet/cli/dist/board/pg-sync-worker.js` 均存在且非空
- **AND** 在带 `TIDE_PG_*` 的环境里 `facet tide budget status` 在 5 秒内返回真实台账数据（不是 120s 超时后的空结果）

#### Scenario: 缺 worker 时构建失败而不是静默发版

- **WHEN** `lib/pg-sync-worker.js` 存在但构建产物 dist 内没有它
- **THEN** `build-facet-cli` 以非 0 退出并把缺失路径打到 stderr（不依赖只跑 SQLite 的 `facet tide status` 冒烟）

### Requirement: 回归测试守住建包拷贝

`scripts/test-build-facet-cli-worker.mjs` MUST 断言 `scripts/build-facet-cli.mjs` 的 worker 拷贝覆盖
`distDir` 与 `path.dirname(boardOut)` 两个目标，且当前 `facet/cli/dist/pg-sync-worker.js` 存在（改前红、改后绿）。

#### Scenario: 改前必红

- **WHEN** 用未修的 `build-facet-cli.mjs` 跑 `node --test scripts/test-build-facet-cli-worker.mjs`
- **THEN** 测试失败（脚本无 worker 拷贝且 dist 无 worker）
