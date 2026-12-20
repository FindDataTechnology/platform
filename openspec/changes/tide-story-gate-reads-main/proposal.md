---
stories: [us-tide-story-gate-reads-main]
---

## Stories

- us-tide-story-gate-reads-main

# Proposal: tide-story-gate-reads-main — 故事豁免派发闸以主仓 proposal 为准，过期 worktree 不再让已修好的 change 循环被拒

## Why（2026-12-19 11:37–11:45 巡检 #5 实测）

- 12 个 slot worker 里有 8 个反复领到同一批 change：`logto-to-cheap-migration`、
  `add-judge-batching`、`platform-data-migration-cheap5`、`add-tide-norm-injection`、
  `add-tide-memory-domains`、`blueprint-authoring-skills`、`platform-single-node-unpin`、
  `tide-offer-claim-window` —— 每次 `tide-run-backlog: <id>: 拒绝派发 [story_exemption_invalid]`
  19–57s 快速退出 → 冷却 10min → 再领再拒，循环不止（证据：`/tmp/pull-slots.log` 末尾
  `[slot slot-4] 领到 pool|logto-to-cheap-migration` → `拒绝派发 [story_exemption_invalid] — …
  收到：「基础设施迁移：IdP 从超载单机搬入廉价舰队…」` → `跑完 49s — 回来领下一条`）。
- 这些 change 的 `proposal.md` 在**主仓 main 已经修好**：提交 `6f0e7256f fix(story-gate): 32 个
  存量的 story_exempt_reason 补合法前缀——解除派发阻塞` 把它们都补上了「纯工具/测试基建：」前缀
  （如 main 上 logto 第 3 行 = `纯工具/测试基建：基础设施迁移：IdP…`）。
- 但派发链读的是**过期 worktree 的旧副本**：`tide-slot-worker` 用 `--repo <worktree>` 调
  `tide-run-backlog.mjs`（worktree 落后 main 63–581 提交，drive 日志 8 条 `NOT fast-forwarded
  (behind …)`：add-tide-memory-domains 569、add-judge-batching 435、logto-to-cheap-migration 299、
  add-collector-repo-gates 581、add-facet-pack 221、portable-onboarding-closeout 201、
  fix-proposer-blueprint-path-resolution 63、fix-ci-ci-20261218 3）；`storyGateRefusalsOf` 的候选
  顺序是 `[repoRoot(worktree), fallbackRoot(主仓)]`，先命中的 worktree 旧文本直接 `break`，
  于是旧文本「基础设施迁移：…」被拿去判 `isLegalStoryExemptReason` → 拒 → exit 2。
- 两层后果：① main 上的修复永远到不了 stale worktree，这 8 个 change 派发永久循环；
  ② 槽位空转吃预算（12 槽里 8 个在转圈，每 change 10 分钟一轮，`perHourRemaining 378/400`）。
- 已查：无现存 change 覆盖此缺陷（`tide-story-exemption-gate` 已归档，其 1.2 实现的就是当前
  先读 worktree 的顺序）；`rescue-wave-revert` 仅有 audit.md 无 proposal，且与本题无关。

## What Changes

1. **故事豁免派发闸以主仓 proposal 为准**：`tide-run-backlog.mjs` 的 `storyGateRefusalsOf`
   判定豁免合法性时，候选顺序改为「主仓（canonical：执行脚本所在仓库根，即现有 `fallbackRoot`
   参数）优先；主仓无该 change 的 proposal.md 时才退回 `repoRoot`（worktree）副本」。
   主仓存在时必须只用主仓文本（worktree 的旧副本不得覆盖，也不得用来「洗白」）。
2. **回归测试**：新增 `scripts/test-story-gate-stale-worktree.mjs`，夹具覆盖三条场景
   （stale worktree + 主仓合法 → 放行；主仓非法 + worktree 合法 → 仍拒；主仓无此 change →
   退回 worktree 副本判定）。用临时目录搭夹具，不写真实台账、不读真实仓库文件。

## 判据（能红能绿）

- 夹具 A：主仓 `openspec/changes/x/proposal.md` 的 `story_exempt_reason` 以「纯工具/测试基建：」
  开头，worktree 副本同路径为旧文本「基础设施迁移：…」→ `storyGateRefusalsOf({repoRoot: wt,
  fallbackRoot: main})` 返回 `[]`（放行）。
- 夹具 B：主仓非法（无合法前缀），worktree 副本合法 → 仍拒 `story_exemption_invalid`。
- 夹具 C：主仓无 `x` 目录，worktree 副本合法 → 放行；非法 → 拒。
- 突变自证：把候选顺序改回 `[repoRoot, fallbackRoot]` → 夹具 A 变红。

## Out of scope

- 不刷新/不重置任何 worktree（stale worktree 的刷新与「NOT fast-forwarded」是另一件事）；
- 不改 `tide-story-exemption-gate` 已定的三类合法前缀枚举与 `TIDE_STORY_GATE=0` 回滚开关；
- 不改 pool / 熔断策略（拒绝后的冷却仍归现有 slot 冷却逻辑）。