# Tasks

## 1. 服务端错误码可区分

- [x] 1.1 `server/routes/memory.js`：确认「未配置」（`cellMemoryConfig` 为空）与「读失败/令牌不可用/超时」返回可区分 `code`（前者语义=不可恢复的未接，后者=`memory_read_failed`/`memory_unavailable` 可恢复）。若已区分则复用；未区分则给「未配置」一个独立 code（如 `memory_not_configured`）。

## 2. 前端接 UnavailableState + 可恢复

- [x] 2.1 `MemoryPage.tsx`：`degraded` 拆成 `degradedKind: "not-configured" | "unavailable" | null`（按 code 分派）。
  - `not-configured` → 保留「未接入」指引（`memory.degraded.unavailable` 文案可保留，但仅此情形）。
  - `unavailable` → 渲染 `StatesKit.UnavailableState`（title/hint + `onRetry={() => void load()}`），文案改「记忆暂时读不到，可能稍后恢复」。
- [x] 2.2 自动重试：`unavailable` 后 3–5s 重试一次（一次即可，避免打满），成功即清降级。
- [x] 2.3 locale：新增 `memory.degraded.retryUnavailable` 等键（五语）；`check-locales` 绿。

## 3. 保持不画零

- [x] 3.1 降级时漏斗/计数/条目仍不渲染 0 或空列表（沿用现有 `!degraded` 门控），仅降级呈现切换为可恢复态。

## 4. 验收

- [x] 4.1 集成负例：`CELL_MEMORY_URL` 不可达 → `/api/memory/entries` 503 `memory_unavailable` → `degradedKindForCode` 判 `unavailable`（渲染 UnavailableState + 重试）；重试调 `load()`，成功即清降级。真机 ego 待部署后补。
- [x] 4.2 负例：未配置 → 503 `memory_not_configured` → `degradedKindForCode` 判 `not-configured`（保留「未接入」指引），与可恢复态可区分。
- [x] 4.3 回归：正常态渲染不变；降级时不画 0；五语键齐。