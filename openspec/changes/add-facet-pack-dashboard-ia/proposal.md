---
story: none
story_exempt_reason: "纯工具/测试基建：谦面壳的 pack 看板 IA（宿主读面 / 入口 / 显示规则）——机制面；产品故事由 product-blueprints/tide-dashboard.yaml 的 us-local-pack-dashboards 承接"
---
# Proposal: add-facet-pack-dashboard-ia

## Why

（数据，对远端 main 核验）

- 远端 main=`b3e407ded8d382088517dd1fe34dff2acf22d7b7`。pack 自带看板的**托管面已经存在**（`facet/pack-dashboard-routes.js`，挂载于 `facet/index.js:350`）；**壹座侧的入口也已经存在**（`web/src/components/packs/MyPacksView.tsx:239/271`：声明了 dashboard 的 pack 显示徽标与「打开看板」→ `/api/pack-dashboard/<packId>/`）。
- **谦面壳这一端是空的**：`git grep -n "pack-dashboard" origin/main -- facet/web/src` 零命中；`facet/index.js:236-237` 用 `app.all("/api/mypacks")` + `app.all("/api/mypacks/*")` 把读面也一起 501 了（`INSTALL_IS_A_BASE_SURFACE`）。
- 断链在真数据上会触发：pack 原生 dashboard（`openspec/changes/archive/2026-12-11-pack-native-dashboards/fixtures/tide-dashboard-pack`，即 `openspec/specs/tide-dashboard-app/spec.md` 的首个实例）在 `web/app.js::loadPacks()` 里请求 `GET /api/mypacks` 渲染「Pack 发现与管理」表；在谦面它永远拿到 501 → 该区显示「读面不可达」。同一时刻壳层唯一叫「看板」的入口 `#/mine` 列的是**壹座 chart 资源**（`facet/web/src/DashboardSection.tsx:3-8`），不是 pack 自带看板——两种「看板」在谦面壳里没有边界。
- 目标早已写成产品故事：`product-blueprints/tide-dashboard.yaml:118` `us-local-pack-dashboards`（ac-lpd-1..4：本机已装 pack 出现在「我的功能集」、点开看板 200+CSP sandbox、未装不出现、未声明无死按钮、安装/卸载写操作仍 501），status=ready；但 `tide-portable-onboarding` 收口时 3.4（`/api/mypacks`）与 3.5（实例 pack dashboard 真装）仍是真未做（`openspec/changes/tide-portable-onboarding-closeout/proposal.md:12`）。

## What Changes

1. **只读读面**：谦面宿主新增 `GET /api/mypacks`，以与 cell（壹座）同形的 `{packs:[...]}` 载荷投影 `db.listInstalledPacks()`（`db.js:4687`），并附 `sources` 与 `sampledAt`；`installed_packs` 不可读时 `ok:false + error.reason`（不伪装空台账）；台账未就绪时 `ok:true, packs:[], store.reason="store_not_ready"`。非 GET 方法（POST/PUT/PATCH/DELETE）**保持** 501 `INSTALL_IS_A_BASE_SURFACE`。
2. **「我的功能集」入口**：`#/packs?view=mine` 子视图（沿用 `#/fleets?view=stories|activity` 的「深度视图留在既有 hash 内」纪律，不新增顶层路由）；账号控件给已登录访客（local 的 `owner@local` 也算）一个「我的功能集」入口，深链可刷新、可直达。
3. **看板打开规则**：每行已装 pack 显示名称/版本/来源；仅当 `manifest.dashboard` 存在时显示 dashboard 徽标与「打开看板」，新标签页打开本宿主 `/api/pack-dashboard/<packId>/`（`rel="noreferrer"`）；未声明的 pack 不出现该动作（无死按钮，也不做禁用占位）。
4. **两种看板不再同名混淆**：新面标题「我的功能集」、区内称「Pack 自带看板」；既有 `#/mine` 的图表区标题点明「壹座图表」并与新面互有链接；五语同步。
5. **诚实性**：面板展示 `sources` 与 `sampledAt`；空态（零条）与错误态（`ok:false`）在视觉与文案上可区分，不显示假 0。

## Capabilities

### New Capabilities

- `facet-pack-dashboard-ia`: 谦面宿主对 pack 自带看板的发现 IA——已装 pack 只读读面、我的功能集入口与 hash 深链、看板打开的显示规则、空态/错误态诚实性、两种「看板」的命名边界。

### Modified Capabilities

（无。`facet-platform` 的 hash 路由要求保持不变：本 change 只在 `#/packs` 内加 `?view=mine` 子视图，不新增顶层路由；`pack-native-dashboard` 的托管 / 沙箱 / 三通道要求不变；`facet-local-board` 的 CLI 看板入口不变。）

## Impact

- 代码：新增 `facet/mypacks-routes.js`、`facet/web/src/my-packs-model.ts`、`facet/web/src/MyPacksPanel.tsx`；改 `facet/index.js`（GET 挂在 501 stub 之前）、`facet/web/src/App.tsx`、`facet/web/src/DashboardSection.tsx`、`facet/web/src/MineView.tsx`、`web/src/locales/{en,zh-CN,es,fr,ja}/common.json`、`scripts/test-facet-shell-labels.mjs`、`Dockerfile`（facet COPY 行）、`e2e/facet-shell-server.mjs`；新增 `e2e/facet-pack-dashboard-ia.spec.js`。
- 数据：只读 `installed_packs`（平台 DB，`db.js`）；不新增表、不写台账事件；`/api/pack-dashboard/*` 行为不变（仍是 sandbox CSP、零凭据）。
- 兼容：`/api/mypacks` 的 501 只对写方法保留；`#/packs` 无 `view` 参数时行为不变；`#/mine` 的图表读面逻辑不变（只改标题/说明文案）。
- 风险：① 读面把整个 manifest 透出（与 cell 的 `/api/mypacks` 同形、会话内可见；托管面匿名 401）；② facet CLI 的 `~/.facet/installed.json` 与本部署的 `installed_packs` 是两套台账，本 change 只读后者，文案必须说清「我的功能集 = 本部署已安装的 pack」。

## 判据

1. `node scripts/check-optimization-skeletons.mjs add-facet-pack-dashboard-ia` 绿（四件套 + `openspec validate --strict`）。
2. `node --test facet/mypacks-routes.test.mjs` 绿（已装逐条 / 空态 / 不可读 / 写 501 / 托管 401）。
3. `node --test test/facet-pack-dashboard-ia.test.mjs` 绿（投影纯函数：声明才有入口、无死按钮、来源与采样）。
4. `npx playwright test e2e/facet-pack-dashboard-ia.spec.js --project=fast` 绿（真服务 + 真 DB 种子：行出现、打开 200+CSP sandbox、未声明无入口）。
