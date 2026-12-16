# impl round 4 — BLOCKED（0-diff，交付已在基线，无白名单内缺口）

日期：2026-12-15　基线：a0ed751785fbc8faf012f5f96d1c99e82802b81a　分支：drive/timeout-burn-detection

## 本轮实测证据（非复述）

1. 白名单三文件对基线 `git diff a0ed75178 --stat` = 空（0 diff，工作树干净）。
2. 验收判据 `node --test server/tide-dispatch.burn.test.js` → **9/9 pass**（1430ms）。
3. 车道闸 `node --test scripts/test-unit-shard-coverage.mjs` → 0 fail；`server/` 在 `scripts/unit-shard.mjs:72` UNIT_DIRS，`*.test.js` 谓词命中。
4. 逐条读码确认交付在基线：
   - 烧判分类器 `classifyTurnDeadline`：`server/tide-dispatch.js:212-226`
   - TURN_TIMEOUT 拒绝路由进同一分类器：`server/tide-dispatch.js:597-603`
   - maxRounds 有界续跑 + rounds 证据（progress:{changedFiles,commits}）：`server/tide-dispatch.js:560-659`
   - `task.turn_continued` 事件（含 files 清单）：`server/tide-dispatch.js:664`
   - resume 门控（2.1 面）：`scripts/tide-run-backlog.mjs:3047`

## 为什么不改文件

调度闸硬指标「至少改一个白名单文件」只能靠伪造 diff 满足。前两轮已证：突变测试各恰红（变异即红 = 测试钉住实现）、验收两条 Scenario 全绿。无缺陷可修时造 diff = 违反 tide-repo-discipline「判据说不清就是还没判据」与 constraint-reflex①（举不出一个会红的真实样本就不动）。

## 解除条件（任一）

1. 调度岗按先例（tide-timeout-burn-detection r5–r6、regate 1.1 r4、task-pool 1.1 六轮等 0-diff 重派先例）接受 0-diff 轮，本轮 9/9 + 车道闸输出即证据；
2. 给出白名单内具体缺陷（文件+行号+预期行为），按缺陷修出真 diff；
3. 判据本身变更（tasks.yaml 验收 command 改指新面）。

## 未查

CI run 状态（分支不在 main，结构性 no-run，与本卡 1.1 验收无涉）。
