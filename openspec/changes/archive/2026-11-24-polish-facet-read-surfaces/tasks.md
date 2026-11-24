# Tasks

## 1. 目录 pack 物种改读市场投影

- [x] 1.1 `facet/web/src/catalog-model.ts`：`SPECIES_SPECS` 的 pack 端点改为 `/api/packs`、`listKey: "packs"`；`SpeciesSpec` 增加 `paged: boolean`（pack 为 true，其余 false）。验证：`node --test scripts/test-catalog-model.mjs` 里「every species in the enumeration has a spec」仍绿，且新增断言读 `specFor("pack").endpoint === "/api/packs"`。

- [x] 1.2 `toCatalogItem("pack", raw, locale)` 读 `/api/packs` 的行形状：`id` → `item.id`，`name` → `title`，`display.promise`（缺则 `description` 首句）→ `summary`，`lineLabel` → badges 首项，`display.outcomes[0].title` → badges 次项。验证：单测喂一条**线上真实行**（从 `curl /api/packs?limit=1` 抄的 JSON 字面量），断言 `title` 不是 22 位 id、`summary` 等于该行的 `display.promise`。

- [x] 1.3 `CatalogView.tsx` 按 `total`/`pageSize` 循环取满（不写死两页）：pack 物种先取第 1 页，若 `total > packs.length` 继续取后续页，合并后再 `mapResponse`。验证：单测用一个两页、共 142 条的假 `fetchImpl`，断言发出的请求数是 `ceil(total/pageSize)` 且合并后 142 条。

- [x] 1.4 目录 pack 卡与市场卡同源同文：新增单测——把同一条 `/api/packs` 行分别喂给 `toCatalogItem("pack", row, "en")` 与市场侧的 `summary` 字段，断言 `title === row.name`、`summary === row.display.promise`。验证：该断言在旧实现下必红（旧实现 title 是 id）。

## 2. 目录文案按 locale 取

- [x] 2.1 `toCatalogItem` 增加 `locale` 参数并归一化（`zh*` → `zh`，`en-US` → `en`），缺省 `"zh-CN"` 时输出与今天逐字节一致。验证：单测传不传 locale 的两次输出 deepEqual（兼容不变量），并断言 `zh-CN` 与 `zh` 归一后同结果。

- [x] 2.2 facade / data-anchor 分支改读 `annotation.human[locale]` → `annotation.human.zh` → 顶层 `name`/`description`。验证：单测用一条 `annotation.human` 含 en 的真行，断言 `toCatalogItem(..., "en").title` 是英文、`(..., "zh").title` 是中文；再断言 `annotation` 缺失时退回顶层字段（现状行为不变）。

- [x] 2.3 `CatalogView.tsx` 传 `i18n.language` 给取数层（locale 是取数参数：pack 的服务端投影按它解析，其余物种由客户端映射按它取槽），语言切换时重算。验证：e2e 切成 en 后目录 facade 页签首卡标题含拉丁字母。

## 3. 基础布局：窄视口零横向滚动

- [x] 3.1 所有列表网格补 `grid-cols-1` 与子项 `min-w-0`：`facet/web/src/CatalogView.tsx`（`catalog-grid` 与 `AllSpecies` 的网格）、`web/src/components/packs/PackMarketView.tsx`（`listGrid` 与 skeleton 网格）、`facet/web/src/EntryView.tsx`（三处 `sm:grid-cols-*`）。验证：`e2e/facet-shell.spec.js` 新增用例在 390 下对 `#/`、`#/packs`、`#/catalog` 断言 `documentElement.scrollWidth === clientWidth`；该用例在改动前必红（实测 600 / 529 / 1196）。

- [x] 3.2 目录「全部」页的预览 `<ul>` 移出 `<button>`：卡片改成 `div` + 内部一个铺满的按钮（或 `<a>`），预览列表与按钮为兄弟节点。验证：e2e 断言 `document.querySelectorAll('ul[data-testid^="catalog-all-preview-"]').filter(u => u.closest('button')).length === 0`；改动前实测为 5。

## 4. 市场完整性：总数、继续加载、未归类

- [x] 4.1 `gateway/packs.js` 列表路由接受 `unlined=1`：where 追加 `(p.category IS NULL OR p.category = '' OR p.category NOT IN (<所有线 slug>))`；`slugsForLine` 已能给出线 slug 全集，复用同一来源。验证：`curl '/api/packs?unlined=1&locale=en'` 的 `total` 等于 22（今天的实测值），且等于 `total - Σ(lines[].count)`。

- [x] 4.2 `facet/web/src/catalog-model.ts` 的 facets 读取里带出 `unlinedCount = total - Σ(lines.count)`（或在 `PackMarketView` 用已取到的 `total` 与 facets 算），`PackMarketView` 渲染未归类 chip（计数 0 时不渲染），点击后以 `unlined=1` 刷新。验证：组件级断言+线上 `curl` 对照；e2e 断言该 chip 存在且计数与 API 一致。

- [x] 4.3 `PackMarketView.tsx` 保留 `total`，渲染「已显示 N / 共 M」并加「继续加载」按钮（`page` 递增，保留 search/category/domain）。验证：e2e 在 mock 两页数据下点击继续加载，断言卡片数从 50 变 100 且首批仍在。

- [x] 4.4 线级 chip 的计数可被列满：选一条线后继续加载到 `total`。验证：e2e 选 Base 线（52）后连点继续加载直到无按钮，断言卡片数 = 52。

## 5. 卡片身份行与印章

- [x] 5.1 `web/src/components/packs/PackCard.tsx`：身份行只留名称 + 版本；徽章/安装态/更新态落到紧随其后的一行（`flex flex-wrap`）。验证：e2e 在 1440 下断言首屏每张卡的名称 `scrollWidth <= clientWidth + 1`（改动前实测 49/50 被截）。

- [x] 5.2 印章优先 `display.identity.mark`：`sealChar` 推导前先看 `pack.display?.identity?.mark`（`kind === "glyph"` 取 `value`）。验证：单测喂一条带 `identity.mark` 的 pack，断言渲出的字块等于声明值；不带时等于今天的推导值。

## 6. 详情页排印

- [x] 6.1 `web/src/components/packs/PackDetailPage.tsx`（及 `AgentSpecSheet`/`ContractSections`）：正文容器限宽（≈68ch），代码块保持 `overflow-x-auto`。验证：playwright 在 1440 下断言正文 `<p>` 的 `clientWidth / fontSize` 换算的字符数 ≤ 80（改动前实测 ≈110）。

- [x] 6.2 段落标题层级连续：`What you get`/`Agents`/`Skills`/`MCP Servers`/`Memory`/… 由 `h4` 改 `h2`（页面标题为 `h1`）。验证：playwright 断言详情页 `h3` 计数为 0 且每个 section 标题是 `h2`；改动前 `h4` 有 9 个。

- [x] 6.3 锚点栏 sticky：桌面视口下滚过第一屏后锚点栏仍可见。验证：playwright 滚到 2000px 后断言锚点栏 `getBoundingClientRect().top` 在视口内。

## 7. 预览文案按 locale

- [x] 7.1 `scripts/plaza-export.mjs` 的 `buildPreview` 产出五语槽：`{ name: {zh-CN,en,es,fr,ja}, blurb: {...}, badge? }`，句子取该 locale 的 human 槽，缺则退回 zh。验证：`node --test scripts/test-material-previews.mjs` 扩一条断言 `typeof row.name === "object"` 且五个键齐全、非 zh 槽与 zh 槽不全等。

- [x] 7.2 `facet/web/src/CatalogView.tsx` 与 `EntryView.tsx` 兼容读：字符串按原样（旧形状），对象按当前 locale 取、缺则 zh。验证：单测/组件断言两种形状都渲染出字符串；线上旧 counts.json 不致白屏。

## 8. 闸与验收

- [x] 8.1 全量闸。验证（本机 2026-11-24）：
  - `node --test scripts/test-catalog-model.mjs scripts/test-material-previews.mjs scripts/test-market-unlined.mjs` → 50/50 pass，0 fail；
  - `npx tsc --noEmit -p facet/web/tsconfig.json` → No errors；
  - `node scripts/check-locales.js` → 五语 OK（4243 keys）；
  - `node scripts/design-lint.mjs` → no new violations；
  - 邻近回归：test-catalog-species-honesty 3/3、test-market-annotations 9/9、test-plaza-export 22/22、test-packs-route-surface 4/4、test-facet-marketplace-json 6/6。
  - **未在本机跑**：`npm run web:build:e2e` 与 playwright —— 本机 8GB，vite build 会把 swap 顶满（用户明确禁止本地构建）。这条由 CI 与 8.3 的线上验收覆盖。

- [x] 8.2 每条新断言在旧代码上必红。验证（用 WIP 提交 + `git checkout HEAD~1 -- <7 个源文件>`，不用共享 stash）：
  - 切到旧源码后：`node --test` 三文件 → **18 tests / 12 pass / 6 fail**；`test-catalog-model.mjs` 整个文件因 `fetchSpecies` 未导出而红（新能力不存在），`test-market-unlined.mjs` 3/3 红（`unlined` 参数不存在），预览五语槽 2 条红。
  - 逐条探测旧实现的实际返回值：pack endpoint = `/api/marketplace/marketplace.json`（应 `/api/packs`）、pack summary = description 首句（应 promise）、badges = `[]`（应 line+outcome）、`mark = undefined`（应"蓝"）、facade 在 `en` 下仍返回中文名（应 `FindData Twin`）。
  - 恢复新源码后：50/50 pass，0 fail。

- [x] 8.3 线上验收（真实数据）。出片 `sha-6e4b22b`（ccr digest `sha256:9266acf2`）→ 5 清单 → gitee 镜像 → ArgoCD → pod `1/1 Running`。实测（2026-11-24 20:45 `facet.finddatatech.cloud`）：
  - **目录 pack 标题**：zh 60 张卡 / 0 张 id 标题，首条「餐饮连锁对账连接器包」；en 60 张 / 0 张，首条 `Restaurant chain reconciliation connector pack`（此前 142/142 是 id）。
  - **390 零横向滚动**：5 locale × 4 路由（`#/`、`#/packs`、`#/catalog`、`#/catalog?species=pack`）全部 `scrollWidth === clientWidth`（此前 600 / 529 / 1196）。
  - **市场完整性**：计数行「已显示 50 / 共 142 条」；连点继续加载后主列表 142 个唯一 id；未归类 chip「未归类22」，点开后正是 22 张。
  - **标题不截断**：1024 / 1280 / 1440 / 1920 各 50 张卡，0 张被截（此前 1024 与 1280 是 50/50，1440 是 49/50）。
  - **详情排印**：`h4` 计数 0（h1 → h2 连续）；正文 79ch（此前 ≈110）；锚点栏 `position: sticky`，滚 2500px 后 top=101 仍在视口内。
  - 截图：`#/catalog`（五物种卡各三条预览 + Facades 56）、`#/packs`（计数行 + 未归类 chip + 徽章独立行）、`#/`（三张缩略卡带物种标签）。
  - 已知且**不是**本 change 的缺陷：facade 与 data-anchor 的 `annotation.human.en` 内容与 zh 逐字相同（56/56 与 483/483），所以英文界面下这两物种仍显示中文。本 change 只保证「按 locale 取槽」，槽里没有英文是上游内容问题。

## Workflow follow-up

- 出片与滚版：走既有 image 链（GHA → hkccr → relay → ccr → 5 清单），完成后 `tools/mirror_to_gitee.sh` 让 ArgoCD 读到。
- 归档：`openspec archive polish-facet-read-surfaces`，提交归档产物并推 gitee main。

## 真机走查补记（ego-browser，2026-11-24 22:00–23:00）

出片后按要求用 ego-browser 在 `facet.finddatatech.cloud` 上真机走查，抓到**两处**
Playwright 断言没覆盖到的缺陷，均已修复并再出片（`sha-21edaed`）复验通过：

- [x] **筛选状态只活在组件 state** —— 线 / 领域 / 未归类 / 搜索词刷新一次就回到
  「全部 142 条」，从详情页返回也一样。而 `pack-marketplace` 的既有要求是
  「filter state survives the round trip」。我在 4.2 新加的 `unlined` 沿用了同一处
  缺口（读了 URL 却从不写入）。修法：统一 `writeFilters()` 写 `?line=` / `?domain=` /
  `?unlined=1` / `?q=`，初始 state 也从地址读。
- [x] **首屏取数忽略地址筛选** —— `?q=ERP` 时输入框回填了、列表却是全量 142。
  挂载 effect 写死 `refresh("")`。改成 `refresh(search, category, domain)` 并把依赖
  收成 mount-only（否则每次筛选会变成两次请求）。

两条都补了 e2e 断言（`a filter survives a reload and the detail round trip`）。
另外把 e2e 的 facets mock 从硬编码 `count: 0` 改成按 seed 数据真算 —— mock 撒谎时
「chip 计数 = 筛选结果」那条断言只会验到它自己的谎话。

**真机复验（`sha-21edaed`）**：搜索 `?q=ERP` 刷新后 20/20 且输入框保留；线 7/7；
未归类 22/22；领域 13/13；目录 pack 60 张卡 0 张 id 标题；市场 50→142 且按钮消失；
390 四路由零横向滚动。
