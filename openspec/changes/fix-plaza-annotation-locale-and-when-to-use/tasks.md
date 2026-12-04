# Tasks

## 1. 五语槽不串语言

- [ ] 1.1 `scripts/plaza-export.mjs` 的 `annotatePack`(:219)：逐 locale，`display.promise` 只在该 locale 文本非 zh 原串时采用，否则回退该 locale `description`（按句读截断）；`counts.json` 预览 `blurb` 同改。
- [ ] 1.2 lint 负例：非 zh 槽字符串与 zh 槽相同且含 CJK → 红。验证：73 个中文 es/fr 槽中可救的（description 已本地化）转正，其余如实标注未翻译。

## 2. whenToUse 真语义

- [ ] 2.1 `:220` 分类模板与非分类回退(:303)：回退取整句（首个句读边界或完整 promise），不 120 字硬切；分类模板改写为真实使用场景或改名「取用路径」并同步 spec。
- [ ] 2.2 lint 负例：whenToUse 以逗号/中段截断即红。

## 3. 验收

- [ ] 3.1 红绿对照：非 zh 槽含中文、whenToUse 半句——先红后绿。
- [ ] 3.2 真机：抽查 5 个 pack 的 es/fr 槽为本地化文本或明确未翻译；whenToUse 整句。附证据。
