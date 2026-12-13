---
story: none
story_exempt_reason: "快照 CI flake 自动 rerun——CI 回路机制面，产品故事由 tide 蓝图另行承接"
---
# Proposal: add-ci-flake-rerun

## Why（数据）

快照 CI 的红一半是 flake（memo §B2：`openspec/changes/tide-runtime-optimization-set/notes/2026-12-12-b7-optimization-memo.md:30-34`：12-12 当天 6 刀快照里 4 刀有过红，至少 3 刀事后定性为 flake——task-lifecycle 无前提陈旧、paper-trading 饿死、archive-rsa tmp 路径；每刀红推迟 merge 潮 20min–6h）。实测 2026-12-13 `gh run list --repo FindDataTechnology/platform --limit 40 --json name,conclusion,createdAt,attempt`：最近 12 刀 `CI` run 里 9 刀 conclusion=failure（08:28:47Z…15:13:47Z，2026-12-12），且全部 run 的 max attempt=1——没有任何 rerun 发生，红一落就是终判。读面唯一缺一块：判红前没有「red 不一定等于真红」的再确认。

## What Changes

在既有读面（`scripts/tide-ci-reader.mjs`，launchd 每 ~20min，`:10-11`）的红路径（`:120-140`）前置一个 rerun 守卫：

- 新增纯决策函数 `decideRerun({ runs, seen })`（新文件 `scripts/lib/ci-rerun.mjs`，无副作用、可独立 import）：只对「首试失败且成功/cancelled/skipped/neutral 之外」的 run 标记一次 rerun，`seen` 集内 run id 绝不二次触发；
- `checkRunsOf` 增取 workflow run id（check-run `details_url` 里的 `/actions/runs/<id>`），rerun 才有具体目标；cancelled 继续排除在红判定之外；
- 守卫触发即执行 `gh run rerun <runId> --failed`、打标记、本轮 exit 0（快照在等 rerun，不判红）；下一轮仍红则按现状判真红；
- `--dry-run` 只走决策，不执行 rerun、不写状态。

## Impact

- 代码面：`scripts/tide-ci-reader.mjs`（读 + 接线）、`scripts/lib/ci-rerun.mjs`（新）、`scripts/test-tide-ci-rerun.mjs`（新）。
- 状态面：复用既有 `~/.facet/ci-reader-state.json`（`:32`）的 `processed` 集，新增 `rerun:<runId>` 标记，不引入新状态文件。
- 行为面：flake 类红不再产生「真红」判词；真红判定不变（attempt≥2 仍红才红）；无任何 CI workflow 文件改动。

## 判据

- `node --test scripts/test-tide-ci-rerun.mjs` rc=0（首试失败→rerun 一次、同 runId 二次→不再 rerun、cancelled/success/skipped 空集）。
- `npx openspec validate add-ci-flake-rerun --strict` rc=0。
- 快照真红路径行为不变：仍写 `task.ci_red` 且 exit 1（`scripts/tide-ci-reader.mjs:120-140`）。