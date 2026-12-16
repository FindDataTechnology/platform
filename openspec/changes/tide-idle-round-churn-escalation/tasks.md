# tide-idle-round-churn-escalation — Tasks

## 1. 实现

- [ ] 1.1 idle-churn 检测 + 本轮跳过 + 事件。
  > 判据：注测三次 20s 间隔同卡 card 事件 → 触发 idle_round_churn 并跳过；40s 间隔不触发（负例）。

- [ ] 1.2 事件并入换人阶梯读面。
  > 判据：含 idle 事件的卡在 base=claude 时 ladderExhausted=true（注测）；base=doubao 时 escalation 指向 claude。

## 2. 验收

- [ ] 2.1 review + strict validate。
