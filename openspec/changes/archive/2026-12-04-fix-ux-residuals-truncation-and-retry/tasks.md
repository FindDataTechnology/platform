# Tasks

## 1. 总览「异常 N」截断时带 partial

- [x] 1.1 `TeamsOverviewBoard`：`overviewTruncated` 时「异常」改用 `abnormalPartial`，并输出 `data-partial`。
- [x] 1.2 5 份 locale 增加 `agentTeams.overview.abnormalPartial`。
- [x] 1.3 断言并入 `test/fleets-overview-coverage.test.mjs`：截断分支用 partial 文案、有 data-partial、5 语言 key 齐。实现前红（无 key/无分支），实现后绿。

## 2. 收件箱角标车道取证

- [x] 2.1 取证：`INBOX_LANES` 9 车道与 `LANE_IDS` 一致；`notification` 未读为 waiting；`InboxPage` 同源读取。
- [x] 2.2 结论：保留全 9，不恢复 5 车道子集；依据写入 proposal「Inbox 角标取证」。无代码改动。
- [x] 2.3 既有 `test/inbox-lanes-single-source.test.mjs` 继续绿，防止两侧车道漂移。

## 3. 手动重试重置退避

- [x] 3.1 `loadAppConfig(timeoutMs, { resetBackoff })`：`resetBackoff` 时 `retryAttempt = 0`。
- [x] 3.2 Agents 市场页「重试」按钮传 `{ resetBackoff: true }`。
- [x] 3.3 `scripts/test-app-config-retry-rearm.mjs`（独立进程）：耗尽 2s/4s/8s 后普通读不再排程，手动重试重新排 2s。实现前红（末尾无 2000），实现后绿。

## 4. 验收

- [x] 4.1 `node --test test/fleets-overview-coverage.test.mjs` 绿。
- [x] 4.2 `node --test scripts/test-app-config-retry-rearm.mjs` 绿。
- [x] 4.3 `node --test scripts/test-app-config-transient.mjs test/inbox-lanes-single-source.test.mjs` 绿（回归）。
- [x] 4.4 `openspec validate fix-ux-residuals-truncation-and-retry --strict` 通过。
