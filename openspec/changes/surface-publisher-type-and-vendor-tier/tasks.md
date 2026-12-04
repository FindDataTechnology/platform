# Tasks

## 1. 派生统一发布方类型

- [ ] 1.1 `gateway/packs.js` 读面：在 `isOfficial()` 之外增加 `publisherType: "official"|"vendor"|"community"` 派生——official 优先（名单命中），否则若有 `vendor` 署名且 `vendor_profiles.slug` 存在则 `vendor`（附 `vendorName`），否则 `community`。保留 `official` 布尔不动（additive）。验证：官方包 publisherType=official；有 vendor 署名的包=vendor；其余=community。
- [ ] 1.2 派生逻辑只写一处（不散落），marketplace/catalog 导出复用同一函数，防三处漂移。

## 2. 铺到对外市场面

- [ ] 2.1 `facet/marketplace-json.js`：条目补 `publisher: { type, vendorSlug?, vendorName? }`。验证：真机 marketplace.json 的 155 条均带 publisher.type，非 community 的条目正确。
- [ ] 2.2 `scripts/plaza-export.mjs` 的 pack `badges`：补 tier 表达（`official` 保留，新增 `publisherType`）。验证：catalog.json 的 pack 条目三档可区分。
- [ ] 2.3 市场卡片/详情页徽标如实渲染三档（官方 / 认证供应商 <名> / 社区），五语键位。验证：三档在 UI 可辨且不互串。

## 3. 验收

- [ ] 3.1 真机：`/api/packs`、`marketplace.json`、`catalog.json` 三面对同一 pack 的 publisher 类型一致。
- [ ] 3.2 负例：vendor 署名指向不存在的 slug → 回落 community（不冒充认证）；作者自声明 "official" 被结构忽略。
- [ ] 3.3 既有 `official` 布尔消费方（/api/packs/official 等）零回归。
