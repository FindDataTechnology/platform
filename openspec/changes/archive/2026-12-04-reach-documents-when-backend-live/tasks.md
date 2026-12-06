# Tasks

## 1. 门控真源：后端能力优先

- [x] 1.1 在 `web/src/App.tsx` 把 `/knowledge` 的门控从 `knowledgeDeclared` 扩为 `knowledgeDeclared || documentsEnabled`（`documentsEnabled` 取自 `/api/config`）。仅在两者皆 false 时重定向 `/chat`。单一判据落在 `packages/core/src/lib/surfaces.ts::packSurfaceAccess`，`/documents` 重定向同用。
- [x] 1.2 确认 `documentsEnabled` 已是 `/api/config` 的稳定字段（`server/layout.js` 已透出），不需要新端点。真机（登录态）`GET /api/config` → `documentsEnabled:true`。

## 2. 导航入口

- [x] 2.1 `web/src/components/Sidebar.tsx`：`documentsEnabled` 为真且 `resolvedLayout.declared`/`nav` 不含 knowledge 时，补一个内建「知识库」导航项（复用 `NAV_GLYPH_IDS.knowledge`、`nav.knowledge` i18n）。已装 knowledge 包（declared 已含）时不重复渲染；部署显式隐藏的 declared slug 仍尊重 nav（回退只在无声明时生效）。
- [x] 2.2 选 (b) 后端在线回退路线（proposal 倾向），不走「默认装 packs/knowledge」：不引入「必须装包才能用已在线能力」的隐式依赖。故本项无需默认安装集改动。
- [x] 2.3 memory 同病灶：`/memory` 也是 pack-declared 且 `declared` 空 → 路由重定向、导航无入口；其后端在线（`/api/memory/entries`、`/api/memory/promotions` 均 200）。同修法覆盖：`/api/config` 新增 `memoryEnabled`（`cellMemoryConfig(process.env)`），路由/导航按 `memoryDeclared || memoryEnabled` 门控，回退注入「记忆」入口。后端未配置时 `memoryEnabled:false` → 诚实隐藏。

## 3. 降级诚实

- [x] 3.1 `documentsEnabled:false` 时 `/knowledge` 仍重定向、无导航项——`packSurfaceAccess(false,false) = {route:false, navEntry:false}`，单测负例自证。memory 同理（`memoryEnabled:false` 且无声明）。

## 4. 验收

- [x] 4.1 真机 ego（aloadtree，2026-12-04）：`/knowledge` 渲染资料库页，14 份 ready 文档与 `/api/knowledge/pages` 的 **258** 页 wiki 均在线（`/api/knowledge/search` 200），`/documents` → `/knowledge`。**前提修正**：登录态 `GET /api/config` 确实 `declared:[]`、nav 无 knowledge——根因成立；但生产 web 镜像早于 gitee/main 的门控（匿名声明的 `resolvedLayout` 亦为 null），故今天 `/knowledge` 不重定向，可复现缺陷是**左侧导航无入口**（12 项）。路由叠加 `documentsEnabled`/`memoryEnabled` 覆盖新 server（ship `resolvedLayout` 且 `declared` 为空）的场景；导航入口生效需下一版镜像（未在本 change 内出片）。
- [x] 4.2 memory 覆盖：真机 `/memory` → `/chat`（未达）；后端 entries/promotions 200 在线 → 已按 2.3 同一修法实现，并新增 `memoryEnabled` 能力位。
- [x] 4.3 负例：`packSurfaceAccess` 四组合单测覆盖 `backendLive:false && !declared ⇒ route/navEntry 均 false`。
- [x] 4.4 回归：declared 含 knowledge/memory 时 `navEntry:false`（不重复入口）；真机 `/documents` 仍重定向到 `/knowledge`；部署显式隐藏场景由「nav 为权威、只在无声明时补」保证。
- [x] 4.5 单测：`scripts/test-pack-surfaces.mjs`「pack-declared surface reachability」四组合 + 负例；红绿已验（移除导出 → TypeError 红，恢复 → 18/18 绿）。

## 验证备注

- 红绿原始输出：移除 `packSurfaceAccess` 导出后 `✖ ... TypeError: knowledgeSurfaceAccess/packSurfaceAccess is not a function`（fail 1）；恢复后 `pass 18 / fail 0`。`scripts/test-app-config-refresh.mjs` 5/5 绿。
- 真机：`/api/knowledge/pages` 200 且 258 页；`/api/knowledge/search?q=test` 200；`/api/memory/entries` 200、`/api/memory/promotions` 200。
- `node scripts/check-locales.js`：5 locale OK（`nav.knowledge`/`nav.memory` 已有）。
- 未本地 typecheck/build：worktree 无 `node_modules`，且 8GB 机禁全量 build；交 GitHub CI。
