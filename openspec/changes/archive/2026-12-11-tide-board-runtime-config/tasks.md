# Tasks

- [x] 1.1 选定 A 方案：运行时 `TIDE_BOARD_URL` → `/api/config.tideBoardUrl`
  - 验证（2026-12-11）：`server/routes/misc.js` 的 /api/config 输出 `tideBoardUrl`（env 未设时 null）；`web/src/lib/app-config-store.ts` 的 AppConfig 含该字段并在 emit 时解析（b83e60f22 补漏）。
- [x] 1.2 TideBoardPage 读运行时配置
  - 验证：`TideBoardPage.tsx` 的 `boardUrlOf(config)` 读 useAppConfig；空值显示「未配置」（之前 VITE_ 构建期注入在生产从未生效，看板永远「未连接」）。
- [x] 1.3 CORS：看板跨源 fetch `/api/tide/tasks` 正常
  - 验证：facet 读面 `corsRead(res)` ACAO:*（134e7d80d）；本地实例实测 `OVERVIEW 200` + 跨源读 tasks 200。
