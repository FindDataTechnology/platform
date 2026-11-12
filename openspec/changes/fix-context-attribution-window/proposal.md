## Why

2026-11-11 的只读观测（`scripts/observe-personal-agent-gates.cjs`，24h 窗口）读出一个自相矛盾的数字：

```
REALFAIL  真失败 172，真失败率 36%
ERR_REAL  turn stopped early — context pressure (77) | 503 (42) | 502 (12)
```

头号失败类别是上下文压力，但**同一窗口内 `cause` 的条数是 0**（106 行失败，带 `cause` 的 0 行）。也就是说：系统如实记下了「它撞墙了」，但一次都没说出「撞的是哪种墙」。

归因链三处断点，各自独立成立：

1. **worker 车道的拒绝结算把 `e.detail` 整个丢了。** 早停与超时都经 `reject` 返回，错误对象上明明挂着 `contextPressure` / `compactions`（`timeoutError` 建的），但 worker 的 catch 只回传 `error`/`interrupted`。实测 105 行失败里 **77 行的 `detail` 是 NULL**，而 worker 池是承载流量最多的车道。
2. **`timeoutError` 从不带 `contextWindow`。** 归因消费端（`fleets-db.js` 的 `fillContextCause`）要求 `detail.contextWindow` 才敢算「上一轮占了多少窗口」，所以即使 detail 存在（12 行属此形态）也算不出原因。
3. **`fillContextCause` 取「最近一行」当上一轮。** 失败风暴里最近一行往往同样没有用量（实测抽样行 `usage_input`/`usage_cached_input`/`usage_output` 三列全 NULL），于是每次新失败都读到另一行匿名记录，永远算不出 `cause`。无用量的行不是「空回合」的证据。

三处一起修之前，`detail.cause` 在生产里**结构上不可能出现**——不是观察窗口不够长。

## What Changes

- **`timeoutError`** 接受并携带运行时报的窗口：`Number.isFinite(contextWindow) && contextWindow > 0` 时写进 `err.detail.contextWindow`；不报就不写（不默认、不推断）。三个调用点（超时定时器 / 早停 / 抢占溢出）都传入闭包里已有的 `contextWindow`。
- **worker 车道的拒绝结算**保留 `e.detail`，与串行链同形；缺什么就不带什么，不补造。
- **`fillContextCause`** 改为取「该岗位最近一行**有用量**的记录」，使失败风暴中的新失败仍能读到上一轮真实占用。
- 补两条回归测试：`timeoutError` 带窗口/不带窗口/非正数窗口；风暴中两次匿名失败之后仍取到有用量的上一轮（反向验证：SQL 换回旧版该条必红）。

## Capabilities

### New Capabilities

（无）

### Modified Capabilities

- `agent-fleet-core`：补一条 requirement——上下文压力失败必须自证原因（窗口 + 压缩数），不得匿名落库；两条执行车道同形；无用量的行不得被当作空回合的证据。

## Impact

- 代码：`server/cron-runner.js`（`timeoutError` + 三个调用点）、`server/worker-slots.js`（拒绝结算）、`server/routes/fleets-db.js`（`fillContextCause` 查询）、`scripts/test-context-overflow-attribution.mjs`（+2 用例）。
- 数据：无迁移。只影响**新写入**的失败行；存量 106 行不回填——它们的窗口从未被记录，回填等于编造。
- 计费：不触碰任何计费/授权列；`detail` 是诊断字段，`usage_*` 与 `pricing` 完全不动。

## 回滚点（硬约束②）

回滚命令：`git revert b4c5cc2c8`。

回滚后行为：`detail.cause` 重新恒为缺失（与修复前逐字节一致）；`detail.contextWindow` 不再写入；worker 车道的失败 detail 重新为 NULL。

- 无数据迁移，回滚不需要任何库操作。
- 唯一的不可逆项是**已写入的**新行会多带 `contextWindow` / `cause` 键——只增不改的台账性质使这些行保持可读，历史不需要清理。
- 若只想关掉某一片：`fillContextCause` 的早退条件在 `fleets-db.js`，三处改动彼此独立，任一可单独回滚。
