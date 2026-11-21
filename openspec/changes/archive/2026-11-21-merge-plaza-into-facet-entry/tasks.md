# Tasks

## 1. 先修根路径（控制台恢复是第一优先级）

- [x] 1.1 `seedFrontHall` 的资产清单去掉 `index.html`，并在铺设前**主动删除** `SITE_ROOT/index.html` 的残留；验证：起一份带旧 `index.html` 的站点根，跑铺装后该文件不存在，且 `GET /` 落到 WEB_DIST 的 index.html。
- [x] 1.2 复核 `facet/index.js` 的静态挂载顺序，写一条注释说明「`SITE_ROOT` 不得含 `index.html`」的理由；验证：本地起 facet，`GET /` 返回的是 SPA 的 `<title>谦面 Facet`，不是广场页。
- [x] 1.3 新增网关级测试：八个 hash 视图的文档地址都返回 SPA 外壳；验证：`for h in "" "#/packs" "#/mcp" "#/docs" "#/mine" "#/curate" "#/studio" "#/fleets"; do curl "/$h"; done` 全部是同一份 index.html。

## 2. 素材画廊（React 重写）

- [x] 2.1 新建 `MaterialGallery.tsx`：读 `generated/catalog.json` 快照 + `/api/marketplace/marketplace.json` 实时，物种标签/类别筛/搜索/徽标齐全；验证：与现有静态页逐项对照功能清单，无遗漏。
- [x] 2.2 降级语义三条各一条测试：(a) live 成功 → 显示实时；(b) live 不可达 → 显示快照 + as-of 日期；(c) 快照有效时永不渲染空列表；验证：用离线夹具 + 一个指向不可达端口的 live URL，三条各自断言。
- [x] 2.3 物种预选：`?species=skill|mcp` 决定初始标签；验证：访问 `/?species=skill` 画廊开在技能页签。

## 3. 入口页拼装

- [x] 3.1 拆出 IntroView 的两个叙事段为独立 section 组件（团队模板 / 创作路径），IntroView 改为复用它们且行为不变；验证：`#/` 现有 16 键文案与渲染结果不变（对比改前快照）。
- [x] 3.2 新建 `EntryView.tsx`，按 素材有什么 → 素材目录（画廊）→ 怎么供给 → 团队模板 → 创作路径 → 给谁用 排序，顶部保留主导航；验证：六段齐全、顺序正确，`#/` 指向它。
- [x] 3.3 八视图导航在入口页与各视图内一致可见（按身份权限裁剪）；验证：匿名只看到公开入口，创作者看到创作台，管理员看到运营板。

## 4. i18n 迁移与五语 parity

- [x] 4.1 广场 locales（约 120 键）迁入 `web/src/locales/*` 的 `entryPlaza.*` 与 `entryGallery.*`；验证：`node scripts/check-locales.js` 五语 key-set parity 绿。
- [x] 4.2 入口页与画廊运行时不再 `fetch("locales/*.json")`；验证：`grep -rn "locales/" facet/web/src` 里没有指向 `site-plaza` 的运行时读取。
- [x] 4.3 五语逐条补译（en 为源），无回退到他人的语言；验证：随机抽查 5 个键在 5 语下均非空且非同一串。

## 5. 不变量回归（一条都不能少）

- [x] 5.1 真机验收（2026-11-21，镜像 sha-8792c60；**浏览器实开未做，见 6.2**）：`/llms.txt` `/llms-full.txt` `/catalog.json` `/robots.txt` `/generated/materials/mcp-edu-catalog.md` 全部 **200**。`GET /` 的 title 已是「谦面 Facet — 智能体市场」——**控制台/运营板/创作台恢复可达**（这是本变更的第一目标）。
- [x] 5.2 三个兼容门与 C2 归档记录逐条一致：`agent.` 301 → `facet./`；`skills.` 301 → `facet./?species=skill`；`mcp.` 302 → `facet./?species=mcp`。
- [x] 5.3 导出链零改动：`plaza-export.mjs` 与「staging → 原子换目录」逻辑未被触碰；验证：`git diff` 里这两个文件无改动。

## 6. 出片与真机验收

- [x] 6.1 出片 + preflight（镜像 sha-8792c60）。preflight 五项全过：seedFrontHall 不铺 index.html 且清残留、产物含 `entry-materials`/`entry-mechanism`/`entry-audience`/`material-gallery`/`intro-team-templates`、五语 `entryPlaza`/`entryGallery` 在产物里、构建时效正常。
      **一处踩坑并纠正**：第一次 preflight 用符号名（`EntryView`）验产物，报 MISSING——那是压缩改名造成的**假阴性**（记忆里那条「验产物不能用符号名」我又踩了一次）。改用 `data-testid` 字符串字面量后全绿。
- [x] 6.2 滚 tag 完成并公网实测：`facet./` 的 title 是「谦面 Facet — 智能体市场」；五个机器面路径全 200；三个兼容门行为与 C2 一致。
- [x] 6.3 **真浏览器验收（ego，2026-11-21）**——这一条抓到了 curl 与全部测试都抓不到的东西：
      · 入口页 12 个章节按序渲染（素材有什么 → 素材目录 → 怎么供给 → 产品介绍 → 团队 → 创作 → 给谁用）；
      · 画廊 **787 张卡片**、状态「已实时刷新（市场在线）」、四个页签正确；
      · 交互正常：全部 787 → 技能页签 **108**（正是技能总数）→ 搜索「合同」**13**；
      · **发现缺陷**：`intro-team-templates` / `intro-creation-path` / `intro-creation-gate` / `intro-cta-studio` 各渲染**两次**——`ProductIntroSection` 内部已含这两段，`EntryView` 又单独调了一遍。已修（入口页只排序、不复制内容），本地复验四项各为 1。
      · 匿名访问 `#/studio` `#/fleets` `#/mine` `#/curate` 回落入口页，是 `App.tsx` 的既有身份门（spec 要求 denied view 渲染入口页而非空壳），非缺陷。
      · **修复后二次验收（镜像 sha-547f4eb，2026-11-21）**：四项重复全部变 1；12 章节按序；画廊 822 卡片实时刷新、技能页签 108；`#/packs`/`#/mcp`/`#/docs` 三个公开视图标题正确；`/llms.txt` `/catalog.json` `/robots.txt` 全 200。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`（两份 delta 合入主 spec）。
- 本次不动边缘（Caddy）——三个兼容门的配置与本次无关。
