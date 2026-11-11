# Tasks — fix-context-overflow-error-kind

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
