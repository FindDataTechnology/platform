# Tasks

## 1. 导出产物：`counts.json` 增加 `preview` 段

- [x] 1.1 `scripts/plaza-export.mjs` 在写 `counts.json` 处（约 1007 行）追加 `preview`：从内存中的 `catalog.materials` 按 `category` 分组，每组按 D3 排序（featured/official 优先，其余 name 升序）取前 3，输出 `{name, blurb, badge}`。blurb 按 D2 的物种表取，回落链两级（`annotation.summary` → `description`/`summary`），都没有则整条不入 preview。验证：`node scripts/plaza-export.mjs` 后 `counts.json` 含 `preview` 五键、每键 ≤3 条、无空 blurb 条目；`python3 -c "import json;d=json.load(open('<out>/counts.json'));print({k:len(v) for k,v in d['preview'].items()})"` 输出各键条数。

- [x] 1.2 补 `scripts/test-material-previews.mjs`：① 每个 preview 条目的 `name` 非空、`blurb` 非空；② 每物种条数 ≤3；③ 构造一个「某物种无任何 material」的夹具，断言该物种在 `preview` 里是空数组而不是缺键或 fabricated 条目；④ 构造一个「material 无 summary 无 description」的夹具，断言它不进 preview。验证：`node --test scripts/test-material-previews.mjs` 绿；把排序改成随机后测试仍绿但把「blurb 非空」断言去掉必须红。

## 2. 目录「全部」页签：物种卡内嵌预览

- [x] 2.1 `facet/web/src/CatalogView.tsx`：`counts` 状态扩展为同时持有 `preview`；`AllSpecies` 在物种描述下方渲染该物种 ≤3 条预览（每条：名 + blurb，单行 clamp）。无 preview 或空数组时整块不渲染，卡片与今天逐像素一致。验证：`e2e/facet-shell.spec.js` 新增——打开 `#/catalog`，`catalog-all-pack` 卡内出现至少 1 条预览且含该包名；构造无 preview 的响应时该块 `toHaveCount(0)`。

- [x] 2.2 预览不触发物种端点请求：断言打开「全部」页签后 `page.on('request')` 里没有 `/api/skills-catalog`、`/api/mcp-catalog`、`/api/facades-catalog`、`/api/data-anchors-catalog`。验证：同一条 e2e 内收集请求列表断言。

## 3. 落地页入口段：真实缩略卡

- [x] 3.1 `facet/web/src/EntryView.tsx` 的 `entry-catalog-entry` 段：拉 `counts.json` 的 `preview`，跨物种混编取 3 条渲染缩略卡（物种标签 + 名 + blurb）；点击进 `#/catalog?species=<该物种>`。验证：`e2e/facet-shell.spec.js` 新增——入口页该段出现 3 张卡，每张带物种标签，点击后 URL 含 `species=`。

- [x] 3.2 降级：`fetch` 失败或 `preview` 全空时渲染现有的灰底物种 chip + 「Open the catalog」按钮（即今天的形态），不出现错误文案、不出现空白容器。验证：e2e 用 `page.route` 让 `counts.json` 返回 500，断言灰底 chip 仍在、无 `entry-catalog-error` 之类元素。

- [x] 3.3 高度不变性：142 条库存与只有 3 条库存的两种夹具下，入口页该段高度相同（D6）。验证：e2e 断言该段 `boundingBox().height` 在两次路由桩下相等（容差 ±2px）。

## 4. 市场卡片：outcomes 一行

- [x] 4.1 `web/src/components/packs/PackCard.tsx`：承诺位之下渲染 `display.outcomes` 前 2 条的 `title`，`·` 分隔，`line-clamp-1`。未声明或空数组时**不渲染元素**（不是渲染空 `<p>`）。验证：`e2e/packs.spec.js` 新增——声明了 outcomes 的夹具卡出现该行且文本含第一个 outcome 的 title；未声明的夹具卡该行 `toHaveCount(0)`。

- [x] 4.2 高度一致：声明与未声明 outcomes 的两个同形夹具，卡片高度差 ≤2px（D7 的 clamp 论证）。验证：同一条 e2e 内比较 `boundingBox().height`。

## 5. 文案与既有闸

- [x] 5.1 **（实施中判定不需要）** 预览的物种标签复用既有 `entryPlaza.materials.species.*.title`（五语已齐：Pack / 功能集 / MCP server / AI Twin / 数据锚），未新增文案键。验证：`node scripts/check-locales.js` 五语全绿（已跑）。

- [x] 5.2 既有闸不回归：`node scripts/design-lint.mjs`（新增预览行不得引入任意字号）、`node scripts/check-locales.js`、`node --test scripts/test-pack-detail-naming.mjs`（物种名一概念一词）。验证：三条全绿。

## 6. 端到端验收

- [x] 6.1 真实数据验收：线上重新导出后打开 `#/catalog` 与 `#/`，截图确认——目录五张物种卡各有预览条目、入口段三张缩略卡带物种标签、市场卡片出现「你会得到什么」行。

  验证（2026-11-24，线上 `facet.finddatatech.cloud`）：
  - `curl /generated/counts.json` → `preview` 键存在，五个物种各 3 条，问题条目 0；
  - `#/catalog` 截图：Packs / Skills / MCP services / Facades / Official data 五张卡各三段「名称 + 一句话」；
  - `#/` 截图：Material catalog 段三张缩略卡带物种标签（Pack / Ecosystem Skill / MCP Server）；
  - `#/packs` 截图：市场卡片在描述下出现两段式产出行（如「Blueprint drafts · Sections and roster」）。
  - 注意：这次验收先暴露了一个**数据面**问题而非渲染问题——11-24 凌晨的显示字段回填写进了
    cheap-5 的 hostPath，04:2xZ cheap-5 失联后 Deployment 切回 cheap-3（11-18 的旧库），
    线上 `display` 全空。两库已合并（cheap-5 为底 + cheap-3 失联期间写入的注册/账单/审计/蓝图行）
    并铺回 cheap-3，重启后 `/api/packs` 恢复五项显示字段。

- [x] 6.2 跑完整闸：`npm run web:build:e2e`、`node --test scripts/test-material-previews.mjs`、`npx playwright test e2e/facet-shell.spec.js e2e/packs.spec.js --project=fast --workers=1`、`node scripts/check-locales.js`、`node scripts/design-lint.mjs`。验证：全部退出码 0。
