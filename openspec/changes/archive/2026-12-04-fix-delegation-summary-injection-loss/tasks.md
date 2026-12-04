# Tasks

## 1. 标记时机

- [x] 1.1 删除 prompt 前的「整组 aggregated + saveTasks」。
- [x] 1.2 新增 `markAggregated(group)`，在 prompt 被接受后调用；live 与 collector 两条路径同改。
- [x] 1.3 collector 路径用 `delivered` 区分「prompt 已发出、回合随后失败」与「prompt 没发出」——只有后者才重试。

## 2. 未就绪不丢

- [x] 2.1 桥未就绪 → `retryLater(key, "runtime bridge not ready")`。
- [x] 2.2 等待 live 回合空闲超时 → `retryLater(key, "live turn stayed busy")`。
- [x] 2.3 prompt 抛错且未发出 → `retryLater(key, ...)`。
- [x] 2.4 `retryLater` 用 `setTimeout(..., RETRY_MS)` 重新 `maybeInject`；timer unref，不阻退出。

## 3. 验收

- [x] 3.1 `scripts/test-fanout-aggregation.mjs`：桥未就绪时组不被标、prompt 未发；桥恢复后自动送达一次。
- [x] 3.2 首次 prompt 抛错 → 组不被标；重试一次成功后才标（attempts=2）。
- [x] 3.3 既有分组/接缝用例全绿。
