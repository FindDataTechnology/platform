# tasks — mobile-control-plane-tier2

- [x] 1. 小程序新增 `pages/legal/terms/index.tsx` 与 `pages/legal/privacy/index.tsx`，
      在 `miniapp/src/app.config.ts` 与 `scripts/verify-miniapp-zhiyu-pages.mjs` 的 PAGES 注册；
      只读取条款正文，端点不可用显示诚实错误态，不空白；`data-page-state` 三态；44px 触控命中区
      验证：三页与 `legal-doc` 纯模型落盘；`node --test test/mobile-control-plane-tier2.test.mjs` 9/9（三态/不可用负例/与桌面占位同源）。
- [x] 2. 小程序 `pages/ability-detail/index.tsx` 与原生 `app/src/app/ability-detail.tsx`，
      走 `@platform/core` 的 `fetchAbilities` / `groupAbilitiesByDomain` / `isControlPlaneUnavailable` /
      `isControlPlaneAbsent`；按 abilityId 找条目，未知 id 显示「未找到该能力」不造假；
      复用 `useThemedStyles(makeStyles)` 与 `appSafeBack`，深色跟系统走
      验证：`app/src/lib/ability-detail-model.ts` 纯模型 + 两页；`node --test test/mobile-control-plane-tier2.test.mjs` 9/9（503≠404、未知 id 负例判红）。
- [x] 3. 两端真实入站导航：小程序控制面加协议与能力详情入口；原生资源页/能力组合页加下钻；
      `packages/core/src/lib/mobile-back.ts` 两端都登记栈空返回父级；
      跑 `node scripts/verify-miniapp-zhiyu-pages.mjs` 确认 65 页全可达
      验证：源码层路由图（脚本导出的 `scanSource`/`buildRouteGraph`/`unreachableFrom`）`totalRoutes=66(18+48) dead=[]`（基线 63+3；task 文字 65 与真实清单不符，见 notes）；产物闸 `verify-miniapp-zhiyu-pages.mjs` 需 `build:weapp`，按任务规则「Do NOT build」留 CI 构建后跑；`scripts/test-miniapp-gates.mjs` 11/11。
- [x] 4. `scripts/mobile-parity-classification.json` 把 `/legal/terms`、`/legal/privacy`、
      `/abilities/:abilityId` 的 miniapp/app 改「已有」并填真实 ref，
      跑 `node scripts/mobile-parity-gate.mjs` 判 pass 未分类 0；
      新增 `test/mobile-control-plane-tier2.test.mjs` 含三类负例（503≠404、未知 id、注册≠可达）
      验证：`mobile-parity-gate` → `miniapp pages=66 app routes=19 classified=48 unclassified=0 verdict=pass`；新测试 9/9（三类负例全判红自证）；`node --test test/mobile-*.test.mjs` 224/224。
- [x] 5. 原文跑 acceptance 与 `node --test test/mobile-*.test.mjs`，把输出记到
      `openspec/changes/mobile-control-plane-tier2/notes/`，勾选全部 `- [x]`
      验证：acceptance 退出码 0（`mobile-control-plane-tier2: ALL PASS`），输出原文见 `notes/acceptance-output.txt`、`notes/mobile-tests-output.txt`、`notes/parity-gate-output.txt`、`notes/implementation-notes.md`。
