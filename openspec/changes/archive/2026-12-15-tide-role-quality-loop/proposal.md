---
stories: [us-tide-roles-measure-themselves]
---

## Stories

- us-tide-roles-measure-themselves

# Proposal: tide-role-quality-loop

## Why（用户 goal：让岗位胜任自己的岗位）

实测（近 24h 台账）：implementer 回合 84 次其中 incomplete 30（~36%），
reviewer 68 次 incomplete 4（~6%），verifier 54 次 incomplete ~3——岗位质量差距
明确存在，但**没有任何机制在读这个差距**。persona 迭代靠人肉观察（今晚我手动
发现的判据六条教训），而数据其实一直在台账里。

## What Changes

1. lib/role-quality.mjs 纯函数：按 role 聚合 {回合数, ok 率, incomplete 率, 超时/
   空转率, 首轮通过率}（数据来自 task.claimed 的 role + task.settled 的 reason +
   task.convergence 的 reason）；样本 <N 标注 insufficient。
2. drive 巡检轮消费：读数跌破阈值（配置于 harness.json 或常量）产具名告警行；
   不自动改 persona。
3. `tide role-quality` 子命令输出 JSON/表。

## 判据

见蓝图 A1/A2。
