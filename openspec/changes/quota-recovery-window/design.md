# design — quota-recovery-window

## 判定边界

| 输入 | failureRetryAt | 重排 |
| --- | --- | --- |
| 额度提示 + 可解析恢复时刻 | 恢复时刻 ISO | 一次性卡 → `quota_rearm`（≤2 次）；循环卡 → `max(due, retryAt)`，reason `quota_backoff` |
| 额度提示 + 读不出时刻 | null | 原样（一次性 `one_shot` / 循环 `recurring_failed`） |
| 非额度失败 | 恒为 null | 原样 |

## 为什么阈值是 7 天

赠送额度是按 7 天窗口发的（提示里 `window_limit_type=7d`）。超出 7 天的"恢复时刻"大概率
是把不带年份的月日读成了错年份，宁可当读不出，也不要给运营一个假的等待时间。

## 为什么重排有上限（2 次）

额度恢复后还可能再次打满。无上限重排会让一张卡永远在台账里"活着"，掩盖"这台机器/这个
账号根本用不了"的事实。两次足够覆盖"这轮冷却 + 下一轮"，再不行就该人来换账号或换机器。

## 观测面

- 卡记录：`failureClass`、`failureRetryAt`、`quotaRearms`、`nextAt`
- settlement 事件 reason：`quota_rearm` / `quota_backoff` / `one_shot` / `recurring_failed`

`work show` 直接回卡记录，字段自动可见，无需改 CLI。
