# Tasks

## 1. 下沉 wave 投影

- [x] 1.1 在 `server/workbench/index.js` 抽出 `buildWaveView({ fleetId, now })`：按 fleet 取 open 波次，投影簇 / 升级 / reviews / posts / completed / metrics / stale；无 fleet 时退回全局 open。
- [x] 1.2 `buildWorkbenchView` 改为内部调 `buildWaveView`（全局模式）的薄别名，保持返回形状，旧测试不变。
- [x] 1.3 给 `buildWaveView` 增加 `stale` 字段：`lastActivityMs`（最新回合活动，无则 wave.started_at）与 `isStale = now-ms > STALE_MS`（默认 2h，env 可覆盖）。
- [x] 1.4 单测：`server/workbench/index.test.mjs` 覆盖 stale 判定（超阈标真、阈内标假）、打回分布和为 change 总数。

## 2. console wave 块复用完整投影

- [x] 2.1 `server/console-blocks/index.js::buildWave` 改为调 `buildWaveView({ fleetId: fleet.id, now })`，映射成 console block 的 `ready/absent`（保留 `declaration_unreadable` vs `not_declared` 区分）。
- [x] 2.2 `web/src/components/console/console-types.ts` 扩展 `ConsoleWaveData`：增加 `posts`、`completed`、`metrics`、`stale`。
- [x] 2.3 `web/src/components/console/ConsoleBody.tsx::WaveBlock` 补渲染：打回轮次+理由、岗位实时态、完成列表、打回分布、陈旧标记。
- [x] 2.4 locale：`console.wave.*` 补 `posts`/`completed`/`stale`/`reviewRound`/`reviewDistribution` 等键（5 语言），占位符齐全。
- [x] 2.5 单测：`test/facet-console-wave-block.test.mjs` 断言 wave 块带 reviews/posts/completed/metrics，声明含 wave 才出现。

## 3. 修跨宿主 lookup

- [x] 3.1 谦面 `facet/fleets-routes.js` 补 `GET /api/fleets/console-handle?packId=`，镜像壹座语义（resolveUser + listFleetsBySourcePack 取最新，返回 `{fleetId,state,consoleSlug}|null`）。
- [x] 3.2 `web/src/lib/fleet-owner-api.ts::fetchConsoleHandle` 改调 `/api/fleets/console-handle`（去掉 `by-source`）。
- [ ] 3.3 两端实测：壹座与谦面对同一 pack 各建舰队后，`PackDashboard` 两端都命中渲染，不再一端「读不到」。 **ENV-GATED**（两端产品面实测，属部署后浏览器验证）
  - **BLOCKED**（解除条件：需两端各自的登录态 + 某 pack 在两端都有已部署舰队）。已做的契约级证据：两端都注册了该 lookup —— 壹座 `server/routes/fleets.js:2889`、谦面 `facet/fleets-routes.js:712`；实测 `curl -s -w '[%{http_code}]' 'http://localhost:3000/api/fleets/console-handle?packId=replay'` → `null [200]`，`http://127.0.0.1:8080/...` → `[401]`（路由在、被鉴权拦，非 404）。`web/src/lib/fleet-owner-api.ts:200` 只用这一个端点。真正「两端各建舰队看 PackDashboard」需登录后人工过。

## 4. 删除硬编码特例

- [x] 4.1 删 `facet/web/src/WorkbenchSection.tsx` 与其在 `facet/web/src/App.tsx` 的挂载。
- [x] 4.2 删 `facet/workbench-routes.js` 与 `facet/index.js::registerWorkbenchRoute`。
- [x] 4.3 删 `workbench.*` locale 块（5 语言）与 `server/workbench/index.js::buildWorkbenchView` 的公开 `/api/workbench` 面。
- [x] 4.4 grep 确认无残留引用（`WorkbenchSection`、`/api/workbench`、`buildWorkbenchView` 外部调用）。

## 5. 验收

- [x] 5.1 用 12-06 真跑波次（wave-2026-12-06-01：2 簇 / 2 轮打回 / 1 升级）回放：wave 块四栏 + 打回轮次理由 + 完成 + 分布齐全。（注：live 库里 wave-2026-12-06-01 行仍在但簇/reviews 已清空，故用真实 `lib/wave-ledger` 重建同形波次，经 `buildWaveView` + `buildConsoleViewModel` 真实代码路径回放：2 簇 / r1,r2 打回理由 / 1 升级 / 1 完成 / 分布 0:1·1:0·2+:1 total=2 全对。）
- [x] 5.2 陈旧演练：造一个超过阈值的波次，验证波次卡与持有者都带陈旧标记；活跃波次不误标。（+3h→isStale true，+1min→false；`ConsoleBody.tsx:320` 持有者 running 态在 stale 时改标陈旧。）
- [x] 5.3 `openspec validate proposer-dashboard-display-optimization --strict` 通过。
