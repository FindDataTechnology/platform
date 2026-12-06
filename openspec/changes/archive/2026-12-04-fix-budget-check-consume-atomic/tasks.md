# Tasks

> 前提已在 2026-12-04 取证（对 gitee/main）。修在 `paas/server/model-budget.js`。

## 0. 取证

- [x] 0.1 `sed -n '290,306p'` ⇒ 入口只读检查。
- [x] 0.2 `sed -n '308,316p'` ⇒ 无条件累加。
- [x] 0.3 复现：并发越过上限（`consumeBudget` 无条件 `used = used + ?`）。

## 1. 实现

- [x] 1.1 条件 UPDATE：`WHERE used + ? <= limit_tokens`。
- [x] 1.2 超限返回 `{ consumed:false, overTiers }`，结算缝可拒绝/降级。
- [x] 1.3 顺序行为不变（未越限的消费照常落账）。
- [x] 1.4 越限时把该窗 `used` **饱和到 `limit_tokens`**（gate 只认 `used>=limit`，冻结在 99.9% 会导致之后每回合放行且零记账）；真实量落 exhausted 审计。
- [x] 1.5 caller `cron-runner.js` 处理 `overTiers`（告警记录实际 tokens 与被饱和的窗），不再只读 `singleExceeded`。
- [x] 1.6 `chargeScope` 改单条 `INSERT ... ON CONFLICT` 条件累加（滚动分支不再 SELECT-then-write 覆盖并发用量）。

## 2. 负例（旧实现必红）

- [x] 2.1 99k + 两个 5k ⇒ daily 饱和到 100k（不越过上限、也不冻结在下限）；旧实现 109k ⇒ 红。
- [x] 2.2 正常消费。
- [x] 2.3 single 事件不变。
- [x] 2.4 顺序不变。
- [x] 2.5 旧实现跑 2.1 确认红（`✖ engine: consume is conditional`），再实现转绿。
- [x] 2.6 near-cap 连续两回合：第二回合越限 → 饱和 → 第三回合被 `checkBudget` 拦且用量不丢（exhausted 审计）。

## 3. 回归与交付

- [x] 3.1 budget 测试全绿（`test-model-budget-gate` 13/13；`-warn`/`-scope` 11/11）。
- [~] 3.2 走 paas 发布通道；上产后并发复验（脱敏）——发布线单独执行，本 change 只到代码+测试。
- [x] 3.3 勾选与证据写回，交接 finddata-4a。

## 证据

- 绿：`node --test scripts/test-model-budget-gate.mjs`（14 pass，含 near-cap 连续回合）。
- 红：临时还原 `server/model-budget.js` 后同一测试 `✖ engine: consume is conditional …`（fail 1）。
- 复核：`used` 饱和到 cap（不再冻结在 99.9%）；caller 记录 overTiers；`chargeScope` 单语句累加。
