# Tasks — fix-context-attribution-window

> 代码已落地并推送（release 线 `b4c5cc2c8`）。本 change 的增量是把口径写成规格条文 + 留回滚点。

## 1. 生产端补事实

- [x] 1.1 `timeoutError` 接受 `contextWindow`，`Number.isFinite && > 0` 时写入 `detail.contextWindow`
- [x] 1.2 三个调用点（超时定时器 / 早停 / 抢占溢出）传入闭包里的 `contextWindow`
- [x] 1.3 不报或非正数时不写该键（不默认、不推断）

## 2. 车道同形

- [x] 2.1 worker 的拒绝结算转发 `e.detail`（缺则不带），与串行链同形
- [x] 2.2 未在 worker 侧重建 detail——同一事实只有一份

## 3. 消费端找得到证人

- [x] 3.1 `fillContextCause` 改取「最近一行有可用用量的记录」（`usage_cached_input IS NOT NULL OR usage_input > 0`）
- [x] 3.2 `priorBasis` 继续区分 `cache` / `input`，读数可见用了哪个数
- [x] 3.3 没用量的行不再被当成 0 参与计算

## 4. 验证

- [x] 4.1 `node --check` 三文件通过
- [x] 4.2 `scripts/test-context-overflow-attribution.mjs` 15/15（新增 14、15 两条）
- [x] 4.3 `scripts/test-fleet-context-pressure.mjs` 21/21
- [x] 4.4 反向验证：SQL 换回旧版时第 15 条必红（pass 14 / fail 1），还原后 15/15
- [x] 4.5 rebase 到远端新 tip 后重跑 4.2 / 4.3，仍全绿

## 5. 未完成

- [x] 5.1 worker 车道**拒绝路径**的断言已补（`scripts/test-worker-pool.mjs`「worker 早停的拒绝结算带 detail」）：压力标记 / 压缩数 / 运行时窗口三项；反向验证把 catch 换回旧版时该条必红（pass 24 / fail 1）
- [ ] 5.2 上产后复核：`scripts/observe-personal-agent-gates.cjs` 应读出 `detail.cause` 非零；判据是**上产后新增**的压力失败行里 `cause` 非空，存量 106 行不回填也不计入

## 6. 量纲修正（上产后第二轮，2026-11-11）

- [x] 6.1 `member_turn_events` 增列 `usage_input_max INTEGER`（可空，增量迁移，`ALTER` 包 try/catch）
- [x] 6.2 结算层把每请求高水位带上事件：worker 车道的 `inputTokens` 与串行链的 `lastInputTokens` 归一到 `inputTokensMax`
- [x] 6.3 `fillContextCause` 优先用高水位，`priorBasis` 新增 `inputMax`；存量退回 `cache` / `input` 并标注
- [x] 6.4 测试 16（高水位优先，0.47 而非 1.56）与 17（无高水位时退回累加值）
- [x] 6.5 反向验证：去掉高水位分支 → 用例 16 必红（pass 16 / fail 1），还原后 17/17
- [x] 6.6 相邻套件回归：`test-fleet-context-pressure` 22/22、`test-fleet-turn-events` 15/15、`test-turn-metering` 7/7
