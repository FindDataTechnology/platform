# tasks — quota-recovery-window

- [x] `parseQuotaResetAt`：绝对时间 + 月日时钟，窗口内才认
- [x] 结算写 `failureRetryAt`（仅 `quota_exhausted`）
- [x] 一次性卡按恢复时刻重排（`quota_rearm`，≤2 次）
- [x] 循环卡下一次不早于恢复时刻（`quota_backoff`）
- [x] 验收脚本 `acceptance/quota-recovery-window.mjs`：4 场景（用真实账本文本驱动）
- [x] 构建 `@finddatatechnology/facet` dist 并铺到 xinru3，用真卡再验一次
  - 实际铺了三台（win-admin / win-xinru2-acp / win-xinru3，facet.js `173A3D5D46AE`）；
    真卡证据落在 win-admin（`win-admin-quota-rearm-1`：pending + failureRetryAt=2027-01-04T20:53Z + quotaRearms=1），
    xinru3 账号有额度，真卡走通 ACP（`win-xinru3-quota-rearm-2` committed）。
    详见 `docs/verification/quota-recovery-window.md`。
