# bl-tide-timeout-burn-detection--1.1 · 第 3 轮重派（基线 a0ed75178）· BLOCKED

## 事实

- 交付面已在基线：`git diff a0ed75178 -- server/tide-dispatch.js scripts/tide-run-backlog.mjs server/tide-dispatch.burn.test.js` = **0 diff**，工作树三个白名单文件均干净。
- 判据真跑：`node --test server/tide-dispatch.burn.test.js` → **9/9 pass**（duration 3312ms）。
  - `timeout-with-progress-continues`：tests 2/5/7/8 覆盖（有进度续跑、TURN_TIMEOUT 拒绝同分类器、prompt 不带陈旧末尾文本、真 git 观测命中）。
  - `continue-is-bounded`：test 4 覆盖（每轮有进度→maxRounds 耗尽结算 incomplete，rounds 证据含 progress）。
- 逐条对拍 acceptance note 与代码（本轮新增核查）：
  - `classifyTurnDeadline`（server/tide-dispatch.js:219-227）：NaN 安全，files>0||commits>0 → continue。
  - runner 侧 `TURN_TIMEOUT` 拒绝走同一分类器（server/tide-dispatch.js:602-605）。
  - `task.turn_continued` 事件带 files 清单（server/tide-dispatch.js:664-670，r5 补的）。
  - rounds 证据含 `progress: {changedFiles, commits}`（server/tide-dispatch.js:641-654）。
  - 超时轮 `priorText = null`（server/tide-dispatch.js:674），prompt 不谎报「上一轮末尾输出」。

## 判定

无白名单内真实缺陷可修。前 6 轮（含 r5 补 files 清单、r6 变异各恰红）已把可修面收干；
本轮硬性要求「至少改一个白名单文件」，但为此造 diff = 伪造交付，违反 tide-repo-discipline
（判据说不清就是还没判据）与既往记忆「勿造 diff」。

## 解除条件

任一即解：
1. 调度岗确认 0-diff 重派轮可作为 pass 证据（同 `tide-regate-block-transition 1.1 r4`、
   `tide-batch-dispatch 1.2` 等先例）；本轮 9/9 输出即证据。
2. 调度岗/审核岗指出白名单内具体缺陷（文件+行号+预期行为），按缺陷修，diff 自然真实。
