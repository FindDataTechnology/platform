> **2026-11-20 裁决：放弃。** 理由：需等带上下文的裸传输错误样本，本轮裁决不动。
> 归档目的仅为清出在途清单，内容原样保留于 `changes/archive/`；若将来重启，从归档目录取回即可。

## Why

`errorKind` 的有限枚举里已有 `context_budget`，但它只覆盖「用量超出**声明**上限」这一种
形态。运行时因为**窗口装不下**而拒收（`pi-ai detected context overflow`、
provider 的 `context_length_exceeded`）落到了 `other`——分诊读成「未知」。

2026-11-11 上产后实测：50 条失败里 14 条 `other`，其中 **11 条**是 context overflow。

归错档的代价不是标签难看，是**指令错误**：若归 `model_upstream`，分诊会去换模型，
而换模型对着同一堵墙照样撞；正确的动作是「这一轮少干点 / 提示词小一点」。

## What Changes

- 分类表新增 `context_budget` 档的正则：`context overflow` / `context_length_exceeded` /
  `maximum context` / 中文「上下文溢出｜装不下」「窗口塞满｜打满」。
- 该档**排在 `timeout` 之前**：早停因「溢出」触发时（`turn stopped early — context overflow
  (163631/128000)`）归 `context_budget`，与它自己的 `detail.kind = context_overflow` 对齐；
  早停因「压缩风暴」触发时（`context pressure`）仍归 `timeout`，与 `detail.kind =
  turn_budget_exceeded` 对齐。
- 规格里 `context_budget` 的定义由「超出声明上限」放宽为「上下文装不下（声明上限**或**运行时窗口）」。

## Capabilities

### Modified Capabilities

- `agent-fleet-core`：`context_budget` 这一档的判定口径（声明上限或运行时窗口任一装不下）。

## Impact

- 代码：`server/fleet-events.js`（一张有序正则表加一行）、`scripts/test-fleet-turn-events.mjs`（断言）。
- 数据：无迁移；只影响新写入行的 `error_kind`，存量不改写。
- 回滚：`git revert <commit>`；无库操作。

## 决定记录（硬约束③）

两个候选档都有道理，选 `context_budget` 而非 `model_upstream`：

- `model_upstream` 会把分诊指向「换模型」，而溢出对任何模型都成立（同一提示词换模型还是超）；
- `context_budget` 已存在的语义就是「上下文装不下」，只是原先只认声明上限。放宽定义比新增一档更省，
  且两档的处置动作一致（少装一点），不引入第三种指令。

已否决：新增独立档 `context_overflow`（枚举扩散，且与 `context_budget` 处置相同）。
