# Tasks

## 1. 读面加上界

- [x] 1.1 `readFleetDecisions` 对 `context` 桶按每舰队封顶（`CONTEXT_PER_FLEET_LIMIT = 20`），`waiting`/`inflight` 不变
- [x] 1.2 lane 返回值携带 `omitted`（本次省略的历史条数），与既有 lane 同形扩展
- [x] 1.3 `expiryHours <= 0`（永不过期）时派生逻辑不变，上界照常生效

## 2. 测试

- [x] 2.1 单测：历史超限时 `context` 只返回 N 条，`omitted` 等于超出部分
- [x] 2.2 单测：`omitted` 为 0 时如实返回 0（不是缺席）
- [x] 2.3 单测：上界不影响 `waiting`/`inflight` 的条目与计数
- [x] 2.4 单测：多舰队时上界按舰队各自计算，不被总量共享

## 3. 真机验收

- [x] 3.1 生产实测：lane 522 → **256** 条，context 507 → 241，`omitted=266`（241+266=507，与实测一致）
- [x] 3.2 生产实测：「等你 14」「在途 1」**逐个不变**（工作项零损失）
- [x] 3.3 生产实测：响应体 649 KB → **340 KB**
