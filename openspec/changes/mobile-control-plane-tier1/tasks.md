# tasks — mobile-control-plane-tier1

- [ ] 1. 小程序新增 `miniapp/src/pages/tide/index.tsx` 与 `miniapp/src/pages/abilities-board/index.tsx`，在 `miniapp/src/app.config.ts` 注册；复用 `packages/core/src/tide-board.ts` 与 `packages/core/src/mobile-control-plane.ts`，卡片列表 + 状态筛选 + 按页取数，不直接上屏 `row.updatedAt/status/gateVerdict`
- [ ] 2. 原生新增 `app/src/app/tide.tsx` 与 `app/src/app/abilities-board.tsx`；复用 `useThemedStyles(makeStyles)` 与 `appSafeBack`，三态契约与深色跟系统走
- [ ] 3. `scripts/mobile-parity-classification.json` 把 `/tide` 与 `/abilities/board` 的 miniapp/app 改「已有」并填真实 `ref`，保证 `node scripts/mobile-parity-gate.mjs` PASS 且未分类 0
- [ ] 4. 单测/负例：验证 503 ⇒ 读不到、缺 stats ⇒ 轮次未知、错误态先于 loading、页面未接内核归一化即判红；跑 `node --test test/mobile-*.test.mjs`
- [ ] 5. 原文跑一遍 acceptance 命令，把结果记到 `openspec/changes/mobile-control-plane-tier1/notes/`
