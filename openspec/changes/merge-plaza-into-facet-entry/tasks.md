# Tasks

## 1. 先修根路径（控制台恢复是第一优先级）

- [x] 1.1 `seedFrontHall` 的资产清单去掉 `index.html`，并在铺设前**主动删除** `SITE_ROOT/index.html` 的残留；验证：起一份带旧 `index.html` 的站点根，跑铺装后该文件不存在，且 `GET /` 落到 WEB_DIST 的 index.html。
- [x] 1.2 复核 `facet/index.js` 的静态挂载顺序，写一条注释说明「`SITE_ROOT` 不得含 `index.html`」的理由；验证：本地起 facet，`GET /` 返回的是 SPA 的 `<title>谦面 Facet`，不是广场页。
- [x] 1.3 新增网关级测试：八个 hash 视图的文档地址都返回 SPA 外壳；验证：`for h in "" "#/packs" "#/mcp" "#/docs" "#/mine" "#/curate" "#/studio" "#/fleets"; do curl "/$h"; done` 全部是同一份 index.html。

## 2. 素材画廊（React 重写）

- [ ] 2.1 新建 `MaterialGallery.tsx`：读 `generated/catalog.json` 快照 + `/api/marketplace/marketplace.json` 实时，物种标签/类别筛/搜索/徽标齐全；验证：与现有静态页逐项对照功能清单，无遗漏。
- [ ] 2.2 降级语义三条各一条测试：(a) live 成功 → 显示实时；(b) live 不可达 → 显示快照 + as-of 日期；(c) 快照有效时永不渲染空列表；验证：用离线夹具 + 一个指向不可达端口的 live URL，三条各自断言。
- [ ] 2.3 物种预选：`?species=skill|mcp` 决定初始标签；验证：访问 `/?species=skill` 画廊开在技能页签。

## 3. 入口页拼装

- [ ] 3.1 拆出 IntroView 的两个叙事段为独立 section 组件（团队模板 / 创作路径），IntroView 改为复用它们且行为不变；验证：`#/` 现有 16 键文案与渲染结果不变（对比改前快照）。
- [ ] 3.2 新建 `EntryView.tsx`，按 素材有什么 → 素材目录（画廊）→ 怎么供给 → 团队模板 → 创作路径 → 给谁用 排序，顶部保留主导航；验证：六段齐全、顺序正确，`#/` 指向它。
- [ ] 3.3 八视图导航在入口页与各视图内一致可见（按身份权限裁剪）；验证：匿名只看到公开入口，创作者看到创作台，管理员看到运营板。

## 4. i18n 迁移与五语 parity

- [ ] 4.1 广场 locales（约 120 键）迁入 `web/src/locales/*` 的 `entryPlaza.*` 与 `entryGallery.*`；验证：`node scripts/check-locales.js` 五语 key-set parity 绿。
- [ ] 4.2 入口页与画廊运行时不再 `fetch("locales/*.json")`；验证：`grep -rn "locales/" facet/web/src` 里没有指向 `site-plaza` 的运行时读取。
- [ ] 4.3 五语逐条补译（en 为源），无回退到他人的语言；验证：随机抽查 5 个键在 5 语下均非空且非同一串。

## 5. 不变量回归（一条都不能少）

- [ ] 5.1 四个机器面路径、`/generated/materials/*` 全部仍 200 且内容与改前一致；验证：改前后各取一次 sha256 对照。
- [ ] 5.2 `agent.`/`skills.`/`mcp.` 三个兼容门行为不变；验证：四域 × 三态矩阵与 C2 归档时的记录逐条一致。
- [ ] 5.3 导出链零改动：`plaza-export.mjs` 与「staging → 原子换目录」逻辑未被触碰；验证：`git diff` 里这两个文件无改动。

## 6. 出片与真机验收

- [ ] 6.1 出片（`fd-build-channel` 判路）→ preflight：`GET /` 是 SPA、八视图可达、画廊三条降级语义在镜像内成立；验证：preflight pod 输出逐条贴出。
- [ ] 6.2 滚 tag → 公网验：`facet./` 的 title 是谦面、`#/mine` 与 `#/curate` 可达、机器面 200；验证：curl 逐条 + 浏览器实开一次。

## Workflow follow-up

- 归档前 `openspec validate` + `openspec sync`（两份 delta 合入主 spec）。
- 本次不动边缘（Caddy）——三个兼容门的配置与本次无关。
