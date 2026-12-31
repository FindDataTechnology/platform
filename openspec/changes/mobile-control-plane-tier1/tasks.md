# tasks — mobile-control-plane-tier1

- [x] 1. 小程序新增 `miniapp/src/pages/tide/index.tsx` 与 `miniapp/src/pages/abilities-board/index.tsx`，在 `miniapp/src/app.config.ts` 注册；复用 `packages/core/src/tide-board.ts` 与 `packages/core/src/mobile-control-plane.ts`，卡片列表 + 状态筛选 + 按页取数，不直接上屏 `row.updatedAt/status/gateVerdict`
      — 小程序 pages/tide/index.tsx + pages/abilities-board/index.tsx，app.config.ts 注册，复用 tide-board / mobile-control-plane 内核；原始 updatedAt 不上屏（走 updatedLabel），状态/闸门词条经内核映射。验证：miniapp tsc 0 错；verify-miniapp-zhiyu-pages 真构建 63 页全可达。
- [x] 2. 原生新增 `app/src/app/tide.tsx` 与 `app/src/app/abilities-board.tsx`；复用 `useThemedStyles(makeStyles)` 与 `appSafeBack`，三态契约与深色跟系统走
      — 原生 app/src/app/tide.tsx + abilities-board.tsx，useThemedStyles(makeStyles) + appSafeBack，深色跟系统走（palette 双套），mobile-back 两端都登记落回控制面。验证：mobile-back 13/13；本机无 app/node_modules，原生类型检查交 CI。
- [x] 3. `scripts/mobile-parity-classification.json` 把 `/tide` 与 `/abilities/board` 的 miniapp/app 改「已有」并填真实 `ref`，保证 `node scripts/mobile-parity-gate.mjs` PASS 且未分类 0
      — /tide 与 /abilities/board 的 miniapp/app 均改「已有」并填真实 ref，对账门 verdict=pass、未分类 0（计划中从 miniapp 27/app 26 降到 25/25）。
- [x] 4. 单测/负例：验证 503 ⇒ 读不到、缺 stats ⇒ 轮次未知、错误态先于 loading、页面未接内核归一化即判红；跑 `node --test test/mobile-*.test.mjs`
      — test/mobile-control-plane-tier1.test.mjs 8 条（含 503≠404、原始时间戳不上屏、词条映射与回退、注册≠可达）；acceptance 内三条负例（换回 updatedAt / 绕开 tideBoardStatusKey / 去掉 isControlPlaneUnavailable）各判红。验证：node --test test/mobile-*.test.mjs 215 pass。
- [x] 5. 原文跑一遍 acceptance 命令，把结果记到 `openspec/changes/mobile-control-plane-tier1/notes/`
      — 见 notes/verification-2026-12-31.md（含 acceptance 原文输出、各闸门结果、真闸门抓到的两个问题与修法、未做事项）。
