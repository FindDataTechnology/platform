# Design：第二个领域样板

## 证据形态

回放导出 `{ run_id, engine, tick_rate, ticks: [{ t, hash }] }`。哈希覆盖「参与规则判定的状态」，由用户在自己引擎里算；本产品只消费结果，不自建引擎（INV-8 / 不自建物理引擎同一原则）。

## 判定语义（与判定核一致的内联版）

| 输入 | 结果 | 理由 |
|---|---|---|
| 逐 tick 哈希一致且 tick 数相同 | pass | identical |
| 存在首个不同哈希的 tick | fail | diverged at tick N（之后不再统计） |
| tick 数不同 | fail | tick_count_mismatch |
| 缺文件 / 缺哈希 / tick 序号不连续 | undetermined | missing_evidence / evidence_incomplete |

## 为什么首个分歧后停止

分歧之后两边状态已不在同一世界，继续比较得到的「后续也有多少不同」是伪精度。只报首个分歧下标，把注意力收到根因。

## 兼容与迁移

样板目录整体可拷走，`check.mjs` 不 import 内核；升级到内核接入（v2）时只替换 check.mjs 的判定入口，证据格式不变。
