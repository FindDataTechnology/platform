# Tasks — fix-context-overflow-error-kind

> **2026-11-20 治理复核：剩最后一项，阻塞类型 = 等样本。** 要等出现带上下文的裸传输错误样本才能定性
> 该项未完成不是因为被遗忘，是因为它**必须**在真实环境/真人参与下完成。本 change 保留在途。

## 1. 分类

- [x] 1.1 分类表新增 `context_budget` 正则（含中英文两种写法）
- [x] 1.2 该档排在 `timeout` 之前，使早停的溢出形态归此档
- [x] 1.3 `budget_exhausted` 仍归 `budget`（新增档不得吞掉它）

## 2. 规格

- [x] 2.1 `context_budget` 定义放宽为「声明上限或运行时窗口任一装不下」
- [x] 2.2 补两条 scenario（窗口装不下 / 早停按成因分档）

## 3. 验证

- [x] 3.1 分类表十例逐条对照（含 503、budget_exhausted、Unknown agent preset、runtime busy）
- [x] 3.2 `scripts/test-fleet-turn-events.mjs` 15/15
- [x] 3.3 反向验证：去掉新档 → pass 14 / fail 1；还原 → 15/15
- [x] 3.4 上产后复核：`errorKind=other` 的失败行应从 14 条降到约 3 条（Unknown agent preset / Connection error. 各一条、其余待查）

## 4. 未做

- [ ] 4.1 `Connection error.` 这种无上下文的裸传输错误仍归 `other`——它可能来自模型通道也可能来自工具通道，判死一侧会误导分诊，等出现带上下文的样本再定
  - **2026-11-17 复查：样本仍未出现，本项继续等。** 全 18 份 cell 库扫 `error` 含
    `Connection error` 的失败行：**61 条**（10-27 14:56Z → 11-16 06:23Z），`error_kind` 全是 `other`；
    其中只有 16 条带 `detail`，而**带 `lastTool` 的 0 条**——也就是「有工具调用在飞时断的」这个唯一能
    区分「工具通道 vs 模型通道」的字段，一次都没落过。⇒ 无可判据，**不勾**。
  - 下次触发条件：出现任一条 `Connection error` 且 `detail.lastTool` 非空（或 detail 里有
    `toolName`/`pendingTool`）的行；届时可按「有 pending 工具 ⇒ 工具通道，无 ⇒ 模型通道」定归并。

## 归档豁免

归档豁免：2026-11-21 任务正文已注明不做/延后，见该条说明
