# Proposal

## Why

蓝图 D3：目录 API、`marketplace.json`、`llms.txt`、`catalog.json` 等机器面「由发布事件再生成、CDN 直出，公开的供给域读路径永不下线」。今天的 `marketplace.json` 是四张根机器面里唯一没进静态导出、且随应用挂在就消失的一张：

- 根 `/marketplace.json` 不存在真身：`facet.finddatatech.cloud/marketplace.json` 返回 **200 text/html**（SPA 壳，2034B），`agent.finddatatech.cloud/marketplace.json` 301 到该 HTML。机器面守卫 `facet/machine-paths.js` 的 `MACHINE_SURFACE_PATHS` 只拥有 `/llms.txt`、`/llms-full.txt`、`/catalog.json`、`/robots.txt` 四条，`/marketplace.json` 不在表里 → 落 SPA catch-all。
- 真身是 `facet/marketplace-json.js:84` 的 `/api/marketplace/marketplace.json`，**每请求**从 registry 现算（`loadListedPacks`），无 Last-Modified。它恰是六客户端里 Claude Code 插件市场实际消费的 URL，却是唯一非静态、会随应用挂掉的面。
- 静态导出器 `scripts/plaza-export.mjs` 已在该轮拉过它（`:941` 取 `mp` 供 G1 计数对账），但 `writeArtifacts` 只写 `snapshot.json/catalog.json/llms.txt/llms-full.txt/infrastructure.md/materials/*/counts.json`，从不落 `marketplace.json`。

## What Changes

- `facet/machine-paths.js`：把 `/marketplace.json` 纳入 `MACHINE_SURFACE_PATHS` 与 `SURFACE_FILES`，缺文件时守卫返回 503（而非 SPA soft 200）。
- `scripts/plaza-export.mjs`：把已取到的 `mp` 传进 `writeArtifacts`，在站点根落 `marketplace.json`；保留既有 G1 计数对账。
- **source 绝对化（本变更有设计成本的一点）**：动态端的 `source: "./packs/<id>/v<version>"` 按清单目录相对解析；根静态文件会把 `./packs/...` 解析到根 `/packs/...`（不存在）。静态版 SHALL 把 source 写成绝对地址 `https://facet.finddatatech.cloud/api/marketplace/packs/<id>/v<version>`（或同时把静态文件挂到 `/api/marketplace/marketplace.json` 的静态别名下，二选一并写清）。
- `/api/marketplace/marketplace.json` 保留为兼容别名，不被静态化破坏。

## Capabilities

### New Capabilities

无。

### Modified Capabilities

无。实现既有 D3「机器面静态直出」架构要求，`.openspec.yaml` 设 `skip_specs: true`。

## Impact

- `facet/machine-paths.js`、`scripts/plaza-export.mjs`、`facet/marketplace-json.js`（source 形状）。
- 影响人群：AI 爬虫、未来客户端、以及「动态服务挂了公开供给域仍可读」的架构承诺；Claude Code 当前指向 `/api/...` 仍活。

**Non-goals**：不改 `marketplace.json` 的准入（`loadListedPacks`）与策展字段；不改其余四张机器面。
