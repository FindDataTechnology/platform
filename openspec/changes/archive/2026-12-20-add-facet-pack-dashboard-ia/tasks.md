# 任务：add-facet-pack-dashboard-ia

> 机器判据在 `tasks.yaml`；本文件是人读投影。勾选不是交付判据，gate 才是。
> 依据：`product-blueprints/tide-dashboard.yaml:118`（`us-local-pack-dashboards`，ac-lpd-1..4）+ 远端 main 断链核验（见 proposal 的 Why）。

## 1. 实施

- [ ] 1.1 宿主读面：`facet/mypacks-routes.js` 的 `GET /api/mypacks` 只读投影 —— 与 cell 同形（`{ok,sources,sampledAt,packs:[{packId,name,version,manifest,…}]}`），四态分开：有行 / 零行（空态）/ `store_not_ready` / `installed_packs_unreadable`；`resolveUser` 为空 401；非 GET 不接管（留给既有 501 stub）。`facet/index.js` 在 501 stub **之前**挂 `app.get`；`Dockerfile` 的 facet COPY 行加新模块。
  - 验证：`node --test facet/mypacks-routes.test.mjs`（6 条：有行/空态/未就绪/不可读/写 501/托管 401）；`node scripts/check-facet-image-modules.mjs`
- [ ] 1.2 前端 IA：`facet/web/src/my-packs-model.ts` 纯投影（`packsViewOf(hash)` → `market|mine`；`rowsOf(payload)` 只在 `manifest.dashboard` 存在时给 `openHref`；空/错分流）+ `facet/web/src/MyPacksPanel.tsx` 面板；`App.tsx` 接 `#/packs?view=mine` 与账号控件入口；`DashboardSection.tsx` / `MineView.tsx` 加互链与标题边界。
  - 验证：`node --test test/facet-pack-dashboard-ia.test.mjs`（声明才可开、无死按钮、未知 view 回落、空/错分流）
- [ ] 1.3 五语文案：`web/src/locales/{en,zh-CN,es,fr,ja}/common.json` 增 `facetShell.entries.mypacks`、`facetShell.account.mypacks`、`facetMine.mypacks.*`，并把 `facetMine.dashboards.title/hint` 改成「我的图表（壹座）」口径；`scripts/test-facet-shell-labels.mjs` 的 `ZH_ACCOUNT`/`ZH_ENTRIES` 决定集同步。
  - 验证：`node scripts/check-locales.js`；`node --test scripts/test-facet-shell-labels.mjs`
- [ ] 1.4 真服务 e2e：`e2e/facet-shell-server.mjs` 在临时 `DB_PATH`/`PLATFORM_DATA_DIR` 下种一条带 dashboard 的 `installed_packs` 与一条不带的；新增 `e2e/facet-pack-dashboard-ia.spec.js`：行出现、打开看板 200+CSP `sandbox allow-scripts`、未声明无入口、未装不出现。
  - 验证：`npx playwright test e2e/facet-pack-dashboard-ia.spec.js --project=fast`

## 2. 审核

- [ ] 2.1 审核岗按 spec delta 逐条对拍实现与证据，结论落 `notes/review.md`（`verdict: pass` 或 block + 理由）。
  - 验证：`openspec/changes/add-facet-pack-dashboard-ia/notes/review.md` 含「判据」

## 3. 验证

- [ ] 3.1 复跑 strict 与两条单测，证据落 verifier 记录。
  - 验证：`npx openspec validate add-facet-pack-dashboard-ia --strict`；`node --test facet/mypacks-routes.test.mjs test/facet-pack-dashboard-ia.test.mjs`

## Workflow follow-up

- 归档需 `openspec validate --strict` 通过并备份正式规格目录。
- 本 change 不实施安装写面：`/api/mypacks` 的写方法保持 501，安装仍归壹座。
