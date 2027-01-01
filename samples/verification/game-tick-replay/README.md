# 游戏样板：逐 tick 回放一致性（L0）

这是第二个领域的样板，用来证明“同一套脚手架换领域不改结构”：只换指标契约与证据形态，判定语义不变。

## 它校验什么

两次回放必须逐 tick 状态哈希一致。这是“规则正确性”的最小可执行前提——回放都不一致时，任何“感觉更流畅”的结论都不成立。

## 文件

| 文件 | 用途 |
|---|---|
| `manifest.yaml` | 六槽声明：contract 指向 `first_divergence_tick` |
| `metrics.yaml` | 指标契约：metric / unit / tolerance / owner（owner 待人签） |
| `run-a.json` / `run-b.json` | 逐 tick 状态哈希样本（示意值，真实项目从引擎导出） |
| `check.mjs` | 自包含判定：pass / fail / undetermined |

## 跑

```bash
node check.mjs                      # 用自带样本
node check.mjs my-a.json my-b.json  # 用自己的回放
```

## 怎么接自己的引擎

1. 引擎以固定步长 tick 推进（不要用真实 delta 时间驱动模拟）。
2. 每 tick 结束后对“参与规则判定的状态”算一个哈希，写进 `{ ticks: [{ t, hash }] }`。
3. 同一初始状态 + 同一输入序列跑两次，导出两份，喂给 `check.mjs`。

## 边界（写清才不吹）

- 只判“回放是否一致”，不判“规则设计是否正确”；
- 首个分歧之后不继续统计——分歧之后的状态已经不在同一个世界里；
- 缺文件、缺哈希、tick 不连续一律 `undetermined`，不计为通过。
