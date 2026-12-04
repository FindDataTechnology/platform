# Tasks

## 1. 守卫接管根路径

- [x] 1.1 `facet/machine-paths.js`：`MACHINE_SURFACE_PATHS` 增加 `"/marketplace.json"`，`SURFACE_FILES` 增加 `"/marketplace.json": "marketplace.json"`。验证：文件缺失时 `isMachineSurfacePath("/marketplace.json")` 为 true 且守卫返回 503 text/plain，不再落 SPA。
- [x] 1.2 大小写/尾斜杠归一沿用现有 `isMachineSurfacePath` 实现，不改其语义。验证：`/MARKETPLACE.JSON/` 同样被识别。

## 2. 静态导出落盘

- [x] 2.1 `scripts/plaza-export.mjs`：把 `:941` 已取的 `mp` 传入 `writeArtifacts`，在站点根写 `marketplace.json`（与 `catalog.json` 同一 `generatedAt`/as-of 口径）。验证：导出后站点根存在 `marketplace.json`，`application/json`。
- [x] 2.2 source 绝对化：静态版 `plugins[].source` 不得是 `./packs/...` 相对路径，改写为绝对 URL（`https://facet.finddatatech.cloud/api/marketplace/packs/<id>/v<version>`），或改为同一静态别名挂载方案并写明。验证：对静态文件里的每条 source 做 URL 解析，均指向可取回的绝对地址；负例：出现以 `./` 开头的 source 判红。
- [x] 2.3 保留 G1 计数对账（静态 plugins 数 == 动态 mp 数），导出失败不落半成品。验证：fixture 计数漂移时导出非零退出、站点根无新文件。

## 3. 兼容与验收

- [x] 3.1 `/api/marketplace/marketplace.json` 静态化后仍返回 JSON（兼容别名不被破坏）。验证：真机两路径都 200 application/json。（动态别名未改动，仍由 facet/marketplace-json.js 现算。）
- [~] 3.2 真机：`GET https://facet.finddatatech.cloud/marketplace.json` 返回 `application/json` 且 plugins 数与 `/api/...` 一致；删文件时返回 503 而非 text/html。附证据。（代码-only 交付，待部署后真机验收。） （[~] 待部署后 live 验收：实现 77cd971a8 已在 gitee/main，代码-only 交付，需部署后 GET /marketplace.json）
