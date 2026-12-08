# Tasks

## 1. 真实入口渲染（drawer 门户）

- [ ] 1.1 `HistoryDrawer.tsx` 新增「业务台」组，遍历 `useVisiblePagesets()` 渲染每个被授权页集一个入口（`onClick → navigateTo("/" + ps.homePath)`），未授权不渲染。
- [ ] 1.2 授权 status 为 loading 时显示占位（不显空单），error 时如实标注；沿用 fail-closed。
- [ ] 1.3 确认六套页集（ue/se/sp/cp/ops/entry）都能从 drawer 点到首页（含 ops/entry）。

## 2. 测试钉住

- [ ] 2.1 新增测试：授权 → 入口渲染且导航到正确 homePath；未授权 → 无入口。
- [ ] 2.2 负例：把一个页集移出授权，入口消失。

## 3. 修 mounting 闸域收窄

- [ ] 3.1 `mounting.ts` 删 `DEFAULT_SURFACES` 硬编码，从 `pagesets.map(homePath→surface)` 推导，去重排序；输出「checked surfaces」。
- [ ] 3.2 `mounting.test.mjs` 断言求值域含 ops/entry，且「漏一个 surface 会红」。
- [ ] 3.3 负例：从推导集漏掉 ops，孤儿页检查应红（或断言域不含它）。

## 4. spec 对齐与顺序

- [ ] 4.1 本 change 的 `erp-pageset-hosting` delta：入口「真实入口可点达」「无门户=交付失败」两 scenario + 挂载闸域自证三 scenario。
- [ ] 4.2 在 `ship-miniprogram-inside-wechat-limit` 的 tasks 注明「先落本条，其可达闸依赖真实入口先存在」。

## 5. 验证链

- [ ] 5.1 `openspec validate wire-pageset-entries-and-mounting-gate --strict` 通过。
- [ ] 5.2 GitHub 公开仓：`miniapp-ci` 单测绿（含入口渲染 + mounting 域）；构建产物闸仍绿；真机（或后续 Maestro/体验版）能从 drawer 进入页集首页。
