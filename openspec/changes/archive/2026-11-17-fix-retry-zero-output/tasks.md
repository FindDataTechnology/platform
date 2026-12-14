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

- [x] 4.1 上产后观测：零产出重试的实际命中率与挽回率（`detail.retryReason` 计数），用来判断这次重试是否划算
  - **实读（2026-11-17，只读扫 18 份 cell `fleets.db`）**：全库带 `retryReason` 的回合 **7 条**，全部 `failed`
    （`zero_output` 4 / `fast_upstream` 3），`degradedTo` 一律 `deepseek-v4.1-flash`，时间
    **11-15 18:27Z → 11-16 03:58Z**（约 9.5 小时）。⇒ **挽回率 0/7**。
  - **这个 0 不是定义出来的**：盖章点在 `server/cron-runner.js:1852`，重试执行完不论成败都写
    `result.detail = {...(result.detail ?? {}), ...stamp}`（注释原话「结局无论成败都留徽记」），
    所以「重试成功」也会带 `retryReason` 并落 `status=done`。实测带该键的行里 `done` 为 **0**。
  - **命中率**：同一窗口内 `error_kind=model_upstream` 的失败 **15 条**，其中带 `retryReason` 的 **6 条**
    （第 7 条落在窗口边缘外）⇒ 下界 **6/15 ≈ 40%**。分母里含 manual / delegation 这类本就不重试的轮次，
    故这是**下界**，不是「门的放行率」。
  - **读法**：这 7 条的原始错误是 `502/503 upstream` 风暴（1 条是软停早停），换到下一档模型仍在同一风暴里
    ⇒ 本窗口内这次重试**没有救回任何一轮**。7 条样本的 95% 区间宽（挽回率 0–35%），**不足以判「不划算」**，
    只足以判「同一上游风暴中换档不改变结局」这一形态。
  - **再读触发点**：累计 `retryReason` ≥ 30 条时按同一口径重数一次；届时若挽回率仍为 0，再讨论这条门是否要收窄
    （例如只在非 5xx 风暴时段放行）。
