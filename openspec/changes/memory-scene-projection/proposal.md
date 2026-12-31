---
stories: [S-ms-scene-projection]
---

# memory-scene-projection — 场景卡按身份与授权范围投影（不猜身份、不越界）

## Stories

- `S-ms-scene-projection` — 在某个场景里被推送的那份材料，是这个身份该看到的那一份（`product-blueprints/memory-sharing.yaml` 的第六条故事）

## 为什么

「分享」的前五条故事（`memory-share-package`：包 / 回执 / 期限撤回 / 外发标记 / 单一审计）
已经把「给出去并知道是否收到」做成了可寻址的包与记录，但**「给谁看哪一份」**仍停在硬编码：

- 会场入场页 `live-stage/server/hall.mjs` 的 `/api/identity` 用写死的 `PLANS`
  按四个身份返回同一条模板卡片：没有来源、没有页 id、没有授权范围；
  且 `s.identity = b.identity || "other"` 会把**未选身份**的请求悄悄落成 `other`（猜身份）。
- 永忆（`harness_memory_entries`）与知库（`knowledge_pages`）里的结论，以及
  `share_page_marks.external_ok` 外发标记（`memory-share-package` 1.4 落盘），
  在「场景里推给这个身份看什么」这一步没有被消费。

这条故事把这一步补成**显式的投影**：输入一份场景卡清单（每个身份一张卡，
卡上条目只引用页 id + `visible_to` 授权范围），输出按身份与受众复核过的卡片，
收录项注明来源与生成时间；未选身份就拒绝并要求先选（或显式请求「通用」版本），
未知身份就拒绝并列出可选身份 —— 不猜、不回落、不返回越权页。

## 做什么

1. **场景卡清单**（`scene-card-manifest/1`）：`scene`、`identities`、`cards`（身份 → 卡片
   `label/title/pct/items`，条目 `page_id` + 可选 `bullet` / `visible_to`）、可选 `generic` 通用卡。
   `lib/scene-projection.js` 的 `validateSceneManifest` 逐项校验并点名问题位置；
   `loadSceneManifests(dir)` 从目录读取并校验清单文件（坏 JSON / 重名场景点名文件）。
2. **按身份投影**（`projectSceneCard`）：
   - 未给 `identity` 且未显式 `generic=true` → 抛 `SCENE_IDENTITY_REQUIRED`（400），
     消息明确「请先选择身份」并列出可选身份与标签；**不回落到任何默认身份**。
   - `identity` 不在清单 → 抛 `SCENE_IDENTITY_UNKNOWN`（400），列可选身份，**不猜相近身份**。
   - 显式 `generic=true`（HTTP `?generic=1`）且清单声明了 `generic` → 返回 `generic:true`、
     `label` 含「通用」的通用卡；通用卡里的 `visible_to` 条目仍然被排除（无身份不得看身份专属页）。
   - 逐条目复核：`visible_to` 不含该身份 → `identity_out_of_scope`；页不存在 → `page_not_found`；
     正文为空 → `page_empty`；`audience=external` 时未标 `external_ok` → `external_not_marked`，
     标记已撤 → `external_mark_revoked`（先判撤标）。`audience=internal` 不受外发标记限制。
   - 排除项只留 `{page_id, reason}`，**绝不带出标题/正文**；收录项带
     `title / bullet / excerpt / source / generated_at / updated_at`，并汇总 `sources`。
   - 页内容读永忆/知库既有表（`resolveSharePageFromDb`），外发标记读同一份 `share_page_marks`
     （`SharePackageStore.getPageMark`），不新造存储。
3. **真实 HTTP 面**：`server/share-routes.js` 新增
   `GET /api/share/scenes/:scene/card?identity=<身份>&audience=external|internal[&generic=1]`，
   清单来源 `ctx.sceneManifests` / `ctx.sceneCardsDir` / `SHARE_SCENE_CARDS_DIR` / 仓内 `scene-cards/`。
   并在 `server.js` 真正挂载 `createShareRoutes(app, { db: null })`（懒取 `dbModule.getDb()`）——
   同时把 `memory-share-package` 1.1–1.5 的 `/api/share/*` 从「只在测试里起」变成产品 HTTP 入口可达。

**不做**（明确出界）：不改 `live-stage/server/hall.mjs` 的入会页面（属于 live-stage 仓的界面
迭代，本 change 先提供它可消费的投影内核与 HTTP 面）；不做按身份的会话/在场身份体系
（沿用智语既有访客链接与身份选择）；不做公网社交分享。

## 验收怎么判

`openspec/changes/memory-scene-projection/acceptance.yaml` 把故事的两条场景绑定到真实链路测试
（真 express loopback HTTP + 真 SQLite 夹具表 + 真 `share_page_marks` 标记/撤标）：

- **A1**：`identity=founder&audience=external` 只收录被标记可外发且 `visible_to` 含 founder 的页并注明
  来源/生成时间；越界、未标外发、标记已撤、缺页逐项给出排除原因；响应全文不含被排除页标题/正文关键字；
  同页 `audience=internal` 收录（负例对照）；永忆 `harness_memory_entries` 条目作为来源页被收录。
- **A2**：未选身份 400 `SCENE_IDENTITY_REQUIRED` 要求先选身份并列可选身份、无任何卡片内容；
  未知身份 400 `SCENE_IDENTITY_UNKNOWN` 列可选身份不回落；显式 `generic=1` 返回标注「通用」的通用卡。
- 另：`lib/test/share-mount-wiring.test.mjs` 断言 `server.js` 真实挂载且 `db:null` 懒取生效；
  `lib/test/share-audit-acceptance.test.mjs` 以子进程真跑 `memory-share-package` 验收脚本
  （正常 10/10 exit 0 + 负例 exit 1），使 `S-ms-share-audit` 也能进入 `verification/bindings`。
