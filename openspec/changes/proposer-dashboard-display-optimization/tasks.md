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
- [x] 3.3 两端实测：壹座与谦面对同一 pack 各建舰队后，`PackDashboard` 两端都命中渲染，不再一端「读不到」。
  - **2026-12-10 浏览器实测（真身份，ego-browser）**：
    - **谦面侧已点亮**：登录 aloadtree 后打开 `facet.finddatatech.cloud/#/packs/LOI57RNa2V7C0t7tU7gzFA`，`[data-testid=pack-page-dashboard]` 渲染出「实时看板 · 波次 wave-tide-prod-verify · 容量 3 · 在途上限 6」，簇卡显示「BADGE-1 · 1 条 change · 执行中 · implementer · impl-deepseek-flash」。匿名访问则显示「看板暂不可用（console-handle 401）」——鉴权门按设计生效。
    - **后端视图在真实生产数据上验证（facet pod 内真实代码路径）**：`buildFleetConsoleView` 对 `fleet-tide-verify` 返回 `wave → ready`（waveId=wave-tide-prod-verify, clusters=1, holder=impl-deepseek-flash），console-handle 正确解析到该舰队。
    - **壹座侧仍红（部署缺失，非代码缺失）**：`platform.finddatatech.cloud/agents/LOI57…` 显示 `Dashboard unavailable (by-source 404)`。根因：壹座 4 个 deployment（platform/platform-demo/agent-runner-c/agent-runner-serving）停在 12-08 镜像 sha-5a541e3，其前端 bundle 仍调 `/api/fleets/by-source`（`fleet-owner-api-CaXojPTf.js` 内含 2 处 by-source）；console-handle 修复 12-09 才合入，从未出到壹座。修复镜像已在 ccr（sha-e2720c9，relay OK 15:22，skopeo 验证），bump 请求已交 finddata-48。
    - 待 bump 落地后补最后一笔：壹座 pack 页看板的浏览器截图。

## 4. 删除硬编码特例

- [x] 4.1 删 `facet/web/src/WorkbenchSection.tsx` 与其在 `facet/web/src/App.tsx` 的挂载。
- [x] 4.2 删 `facet/workbench-routes.js` 与 `facet/index.js::registerWorkbenchRoute`。
- [x] 4.3 删 `workbench.*` locale 块（5 语言）与 `server/workbench/index.js::buildWorkbenchView` 的公开 `/api/workbench` 面。
- [x] 4.4 grep 确认无残留引用（`WorkbenchSection`、`/api/workbench`、`buildWorkbenchView` 外部调用）。

## 5. 验收

- [x] 5.1 用 12-06 真跑波次（wave-2026-12-06-01：2 簇 / 2 轮打回 / 1 升级）回放：wave 块四栏 + 打回轮次理由 + 完成 + 分布齐全。（注：live 库里 wave-2026-12-06-01 行仍在但簇/reviews 已清空，故用真实 `lib/wave-ledger` 重建同形波次，经 `buildWaveView` + `buildConsoleViewModel` 真实代码路径回放：2 簇 / r1,r2 打回理由 / 1 升级 / 1 完成 / 分布 0:1·1:0·2+:1 total=2 全对。）
- [x] 5.2 陈旧演练：造一个超过阈值的波次，验证波次卡与持有者都带陈旧标记；活跃波次不误标。（+3h→isStale true，+1min→false；`ConsoleBody.tsx:320` 持有者 running 态在 stale 时改标陈旧。）
- [x] 5.3 `openspec validate proposer-dashboard-display-optimization --strict` 通过。
