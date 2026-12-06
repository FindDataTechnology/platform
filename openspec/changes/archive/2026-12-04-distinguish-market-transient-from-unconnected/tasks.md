# Tasks

## 1. 配置状态三元化

- [x] 1.1 `AppConfig` 新增 `configLoaded: boolean`（默认 false）；`loadAppConfig` 成功 emit 时置 true，超时/异常保持原值（初值 false）。
- [x] 1.2 失败分支不再把 `packMarketplace:false` 当结论：默认值仍是 false，但消费面据 `configLoaded` 区分「没读到」与「读到 false」。

## 2. 市场面未知态

- [x] 2.1 `AgentMarketPage`：`!configLoaded` → 渲染「正在读取市场配置…」+ 重试按钮（`data-testid="agent-market-config-retry"`）；`unavailableTitle/Body` 只在 `configLoaded && packMarketplace===false` 出现；市场面板只在 `configLoaded && packMarketplace` 出现。
- [x] 2.2 重试按钮调 `loadAppConfig(0)`（无超时）后刷新 store。

## 3. 失败后自愈重取

- [x] 3.1 store 层：`loadAppConfig` 失败时按 2s/4s/8s 最多 3 次退避重取（仅浏览器；node 测试/SSR 不挂 timer），成功即 emit 并重置计数。
- [x] 3.2 取消「消费面各自重试」方案，重取集中在 store，消费面只读状态。

## 4. 文案

- [x] 4.1 新增 `market.config.loadingTitle/loadingBody/retry` 全 5 语种；`unavailableTitle/Body` 保留给确认未接市场。
- [x] 4.2 面向用户文案不含 `socket hang up`/`502`/`fetch` 等实现细节。

## 5. 验收

- [x] 5.1 `scripts/test-app-config-transient.mjs`：失败读 → `configLoaded=false`（不落「未接市场」）；成功读 → `configLoaded=true` + 真实值；`loadAppConfig(0)` 不带 AbortSignal。4 用例全绿；既有 `scripts/test-app-config-refresh.mjs` 5 用例不回归（9/9 pass）。
- [ ] 5.2 真机 ego（after）：待镜像上线。
- [ ] 5.3 负例（真实 `packMarketplace:false`）待镜像上线后构造验证。

### 红绿证据（2026-12-04，worktree 自 gitee/main 7811e357e）
- 红：`web/src/lib/app-config-store.ts` 回退至 858e55b30^（f7c19f9a3）→ `node --test scripts/test-app-config-transient.mjs` = 4 fail / 0 pass（`configLoaded` 不存在，undefined）。
- 绿：恢复 gitee/main 7811e357e → 4 pass / 0 fail；`test-app-config-refresh.mjs` 5 pass / 0 fail。
- 实现 sha：858e55b30（a8f474ecd 同内容），基线 gitee/main 7811e357e。

### before 证据（真机）
- `/api/config` 返回 `packMarketplace:true`，且响应体无 `configLoaded` 字段。
- `performance` 记录 `/api/config`：`{d:1508, s:0}`（触发 1500ms 超时的 abort）随后 `{d:229, s:200}`。
