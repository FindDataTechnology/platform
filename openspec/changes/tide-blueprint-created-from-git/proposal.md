---
stories: [us-tide-blueprint-drives-itself, us-stories-climb-to-verified]
---

## Stories

- us-tide-blueprint-drives-itself
- us-stories-climb-to-verified

# Proposal: tide-blueprint-created-from-git

## Why（finddata-39 19:55 实测，2026-12-14 复核确认）

「新 change 必须声明故事」这条闸**从 12-12 落地起就没真正响过**：
`validateChangeStoryDeclaration` 从 `.openspec.yaml` 的 `created:` 行读创建日期，
缺失即按 legacy 降级为 WARN。但 openspec CLI 生成的 `.openspec.yaml` 只有
`schema: spec-driven`——实测 **33/85 个 active change 没有 created**，全部被读成
legacy，`changes --strict` 恒绿（1149 warning / 0 error）。这与「闸取样面窄化→
假绿」是同一族缺陷：闸在，判不出。

修复要一次做两件，缺一不可：
1. **created 回退到 git 首个 add-commit 日期**（批量一次
   `git log --diff-filter=A --name-only --format=…`，85 次逐目录调用会慢到不可用）；
2. **回填 active change 的 created**（同一批 git 日期写进 `.openspec.yaml`），
   让机制与数据一致。

## 预期后果（登记在案，不是误伤）

回填后约 15 个 12-12 后建的 change 转红（gate-snapshot-pin-discipline /
fix-ci-ci-2026* / tide-card-flow-pipeline / add-findings-capture-loop /
edge-caddy-boot-order / tide-blueprint-sweep 等，部分已有 stories 的部分缺双侧
登记）。**这正是闸该说的话**：实施岗回填时顺手补声明（stories: 或
`story: none` + story_exempt_reason）。fix-ci-* 自动立案的 change 属于第 5 条
合法豁免（reader 机械生成），回填脚本给它们统一写 `story: none` +
`story_exempt_reason: "tide-ci-reader 自动立案的 CI 修复"`。

## What Changes

- `loadChanges`（scripts/check-product-blueprint.mjs:145）的 created 解析增加
  git 回退：`.openspec.yaml` 无 created → 批量 git 索引查找该目录首个
  `--diff-filter=A` 提交日期；仍无（未提交的新目录）→ 保留 null（legacy）。
- 新增回填脚本 `scripts/backfill-change-created.mjs`：给 created 缺失的 active
  change 写入 git 首个 add-commit 日期；fix-ci-* 同时补 `story: none` 豁免声明。
- 测试：created 由 git 回退时可判、缺声明在 12-12 后创建的 change 上产生 ERROR
  （负例：12-12 前仍 WARN）；回填脚本幂等（跑两次结果一致）。

## 不做

- 不动 cutoff 日期（2026-12-12 是契约生效日，移动它等于重写历史）。
- 不给 archived change 回填（归档目录名自带日期，已有回退路径）。
