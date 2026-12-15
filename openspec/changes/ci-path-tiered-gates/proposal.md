stories: [us-tide-ci-verdict-per-delivery]
---

# Proposal: ci-path-tiered-gates — 纯数据面改动不再跑全量 CI

> 用户 2026-12-16：「这是单独的项目吧，为什么会卡 cli，是 paas 相关吗？按理说只涉及
> 这两个项目 ci 会很快啊」——目录注册 3 个 JSON 的改动等 1672 个测试文件 × 8 分片
> × ~30 分钟，是架构缺陷不是流程必要。

## Why（实测 2026-12-16）

1. **改动面 vs CI 面严重不匹配**：`market-catalog.json` + 两个 pack manifest（3 个
   纯数据文件，57 行）触发了 `paas` 全量 CI：1672 个测试文件 / 8 个 unit 分片 /
   4 个 e2e 分片 / gates 复合 job，全程 ~30 分钟。`on.push.branches: [main]` 无
   path 过滤。
2. **永忆/知库本体有独立仓与 CI**（`fd-memory` 1.5K workflow、`fd-knowledge` 501B
   workflow），**零改动**——今晚所有「goal 卡等 CI」实质等的是 paas 侧接线文件的
   全量回归。
3. **今晚 CI 红全部与本改动无关**：apt mirror flake、EADDRINUSE、Database
   unavailable、biome（他会话交付面）——全量 CI 的脆弱面在每个小改动上都要付一次。
4. **语义上这违反 story `us-tide-ci-verdict-per-delivery`**：「CI 判据按交付面
   分级——无关模块的红不挡本卡」——page 级已有分级（reader 的 check-run 判域），
   **push 级没有**：任何改动都铸全量门槛套。

## What Changes

1. **`lib/ci-path-tier.js`（纯函数）**：`tierOf(changedFiles)` →
   `{tier: "data"|"docs"|"code", suites: [...]}`。
   - `data`：全部命中 `*.json`/`*.yaml` 且在 `packs/`、`market-catalog.json`、
     `openspec/` 目录（schema/契约面）→ `suites: ["gates","pack-contracts"]`
   - `docs`：全部 `*.md` → `suites: ["lint"]`
   - `code`：其余 → `suites: ["all"]`（现状不变）
   - 混合面按最重者（任一 code → all）——**fail-closed，不缩面**
2. **`scripts/ci-tiered-plan.mjs`**：读 `git diff --name-only BASE HEAD`，输出
   `{tier, run_unit, run_e2e, run_gates}` JSON；CI workflow 用它决定各 job 的
   `if:`。数据面档：unit 只跑 `pack-contracts` 子集（pack manifest schema 校验 +
   market-catalog 契约测试），e2e 全 skip，gates 照跑（lint/typecheck 便宜）。
3. **负例优先**：`tierOf` 遇到**任何无法分类的路径**（新目录、根级二进制）→ code
   全量。**白名单式收窄，不是黑名单**；档位只认这三个目录，别处一律 code。
4. **不做**：不改 unit-shard 的分片逻辑（档位在 job 级 skip，分片内部不动）；
   不引入新 CI 服务；不给 quick-tier 卡的流程面做减法（那是
   `us-tide-process-weight-tiers` 的故事，独立 change）。

## 判据（每条带负例）

1. 纯函数：`tierOf(["market-catalog.json","packs/memory/manifest.json"])` → data；
   `tierOf(["server/tide-gate.js"])` → code；`tierOf(["a.md"])` → docs；
   `tierOf(["packs/x.json","web/src/App.tsx"])` → code（混合按最重）。
   负例：`tierOf(["unknown/new-dir/x.json"])` → code（目录不在白名单内不缩面）。
2. 真实 diff：对今晚的 6e0d8b4e3（3 个 JSON）跑 `ci-tiered-plan.mjs` → data +
   run_unit 只含 pack-contracts；对 30852fe86（web/App.tsx）→ code + 全量。
3. CI 行为：一个 data 档 push 的 run，unit 分片 job 全部 skipped（非失败）、
   gates 与 pack-contracts 绿；负例：code 档 push 的 run 与现状逐 job 等价。
4. e2e skip 有据：data 档的 e2e job `if: false` 在 run 摘要里可见（不静默）。
