# Tasks — fix-retry-zero-output

## 1. 判据

- [x] 1.1 `producedNothing(result)`：文本去空白为空 + 无工具结果 + 无输出 token；`null` 返回 false（不知道≠零产出）
- [x] 1.2 `shouldRetryZeroOutput`：`ok===false` + 未中断 + `model_upstream` + 链上有未试跳 + 零产出
- [x] 1.3 该门不看耗时；快速门路径未改写

## 2. 接缝

- [x] 2.1 `cron-runner` 把两道门合成 `retryWhy`（`fast_upstream` / `zero_output`），共用一次重试体
- [x] 2.2 `detail.retryReason` 落库；`degradedTo` 语义不变
- [x] 2.3 回滚闸 `FLEET_RETRY_ZERO_OUTPUT=0` 在接缝读取

## 3. 验证

- [x] 3.1 契约测试：`producedNothing` 三判据与 `null`；`shouldRetryZeroOutput` 正例 + 四个负例 → 13/13
- [x] 3.2 接缝测试：把快速窗口压到 1ms 并让上游失败真实耗时 25ms（越过窗口），断言 `retryReason==="zero_output"`
- [x] 3.3 接缝测试：`FLEET_RETRY_ZERO_OUTPUT=0` 时不重试、只跑一次
- [x] 3.4 **反向验证**：去掉接缝的 `zero_output` 分支 → 正例必红（pass 15/fail 1）；还原后 16/16
- [x] 3.5 相邻套件：`test-fleet-turn-budget` 9/9、`test-fleet-context-pressure` 22/22
- [x] 3.6 夹具自查：第一版接缝测试用 `FAST_MS=1` 但 elapsed≈0，快速门仍先命中 → 假红；改为真实 25ms 延时

## 4. 未做

- [ ] 4.1 上产后观测：零产出重试的实际命中率与挽回率（`detail.retryReason` 计数），用来判断这次重试是否划算
