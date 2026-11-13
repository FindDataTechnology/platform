## 1. 策略（纯函数，先测后改）

- [x] 1.1 `softStopEnabled()`（`FLEET_BUDGET_SOFT_STOP=0` 关闭）、`resolveSoftStopRatio(raw)`（[0.5,0.95]，非法回 0.8）、`resolveSoftStopMs(budgetMs, ratio)`（返回软停点毫秒或 null）——验证：单测边界表（0 / 0.1 / 0.5 / 0.8 / 0.95 / 1 / NaN / 非法字符串）
- [x] 1.2 先写红用例：`collectTurn` 以 200ms 预算 + 比率 0.5 跑一轮，断言**在 100ms 量级**就 settle 成 earlyStop 且 detail 含 `budgetSoftStop`——在未改动的实现上必须失败（旧实现会跑到 200ms 的硬超时，且 detail 无该标记）并记录失败输出

## 2. 软停接入 collectTurn

- [x] 2.1 预算软停定时器（仅 `earlyStop === true` 时挂），到点：原生取消（沿用 `cancelSession` 注入，worker 池走自己那条）+ `timeoutError` + `err.message = "turn stopped early — budget soft stop (Ns of Ns)"` + `earlyStop = true` + detail 补 `budgetSoftStop` / `elapsedMs` / `steps` / `budgetMs` / `softStopAtMs`——验证：1.2 的用例转绿
- [x] 2.2 settle 时清理软停定时器（不泄漏 handle）——验证：用例结束后进程正常退出、无 pending timer 警告

## 3. 收尾判据扩展

> 接线时发现并修掉一处会让本特性「存在但什么都不做」的缝：`attributeFailureAndSalvage` 会用
> `contextPressureDetail` 重算 detail，而它对软停（无压缩、无溢出）返回 null —— 标记被丢、
> 收尾车道也不会被问。现改为「回合自己已经归因的就保留」（`carried`），并有专门用例钉住，
> 撤掉该分支实测变红。

- [x] 3.1 `shouldSalvageReport` 接受 `budgetSoftStop === true` 分支，仍要求 `reported !== true` / 非中断 / 舰队——验证：判据表补正反例（软停+未报=补；软停+已报=不补；软停+中断=不补；非舰队=不补）
- [x] 3.2 端到端缝级：软停 → 收尾把报数补回来，`detail.wrapUp.ok === true`——验证：`test-fleet-budget-soft-stop.mjs` 的 e2e 用例

## 4. 回归与上线

- [x] 4.1 `test-fleet-context-pressure.mjs`、`test-fleet-turn-attribution.mjs`、`test-worker-pool.mjs`、`test-fleet-runs.mjs`、`test-empty-turn-billing.mjs` 全绿
- [x] 4.2 出片并上线：快照 `db79088`（源 paas `658a31438`，含 `b304491` 那棵树的全部内容），ccr/hkccr 同 digest `sha256:7f88c50`；四处引用同片（四个清单，闸门 exit 0）；pod 内 `budgetSoftStop`=4、软停纯函数=3、`let settled = false`=1，且上一轮的 effort 修复仍在位（`effort-gate`=2、`lib/retry-policy.js` 在）、`node dsh-profile.js` exit 0、外网 `/api/config` 与 `/` 均 200
- [ ] 4.3 上线后 24h 观察：`member_turn_events.detail` 里 `budgetSoftStop` 计数、软停轮 `wrapUp.ok` 比例、以及纯 `turn timed out` 是否下降
