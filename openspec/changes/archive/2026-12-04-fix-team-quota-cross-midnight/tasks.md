# Tasks

> 前提已在 2026-12-04 取证（对 gitee/main）。修在 `paas/server/team-serving*.js`。

## 0. 取证

- [x] 0.1 `team-serving-quota.js:138,150p` ⇒ dayKey(now)。
- [x] 0.2 `team-serving.js:200,229p` ⇒ 丢弃 slot.day。
- [x] 0.3 复现：跨日 charge 命中不存在的行 ⇒ changes=0。

## 1. 实现

- [x] 1.1 `chargeUsage` 接收 `day`（slot.day）。
- [x] 1.2 全程同一 day（流式/非流式/后台三处均传 `day`）。
- [x] 1.3 同日行为不变（未传 day 时回退 dayKey(now)）。

## 2. 负例（旧实现必红）

- [x] 2.1 23:59 起、00:01 扣费 ⇒ 落旧日且成功；旧实现 aborted ⇒ 红。
- [x] 2.2 同日不变。
- [x] 2.3 超限拒绝（tokens/usd 条件更新不变）。
- [x] 2.4 `team_calls.day` 与扣费日一致。
- [x] 2.5 旧实现跑 2.1 确认红（`✖ a call that starts before UTC midnight …`），再实现转绿。

## 3. 回归与交付

- [x] 3.1 serving 测试全绿（`test-team-serving-quota` 10/10、`-a2a` 17/17）。
- [~] 3.2 走 paas 发布通道；上产后跨日复验（脱敏）——发布线单独执行，本 change 只到代码+测试。
- [x] 3.3 勾选与证据写回，交接 finddata-4a。

## 证据

- 绿：`node --test scripts/test-team-serving-quota.mjs`（10 pass）。
- 红：临时还原 `team-serving-quota.js`/`team-serving.js` 后同一测试 `✖ a call that starts before UTC midnight …`（fail 1）。
