# Tasks

## 1. source 用公开基址

- [ ] 1.1 `scripts/plaza-export.mjs` 的 `marketplaceToStatic(mp, base)`：绝对化改用 `siteBase`（或 `PLAZA_SITE_BASE`），不用 catalog loopback `base`。验证：导出的每条 `source` 为 `https://<公开域>/...`，无 `127.0.0.1`/`localhost`。
- [ ] 1.2 验收判据收紧：对 source 做 URL 解析并断言 host 是公开域且非私网；负例出现 loopback 判红。

## 2. 守卫覆盖素材面

- [ ] 2.1 `facet/machine-paths.js` 的 `machineSurfaceFile`/`isMachineSurfacePath`：扩展 `/generated/materials/<...>.md` 与 `/generated/infrastructure.md`（及 `/generated/counts.json` 若属机器面）。验证：存在页返回 markdown/JSON，缺失页返回 404，绝不落 catch-all 软 200 HTML。
- [ ] 2.2 素材 slug 不存在时直接 404。

## 3. mp 失败诚实 + G1 报警

- [ ] 3.1 `plaza-export.mjs`：mp 取数失败时非零退出或保留旧代/带 stale 结转旧 `marketplace.json`；G1 在 mp 失败时也报警而非跳过（当前 `marketplaceCount != null &&` 才比对）。验证：注入 mp 失败，导出要么失败要么带 stale 且旧面仍在，G1 报警。

## 4. 验收

- [ ] 4.1 红绿对照：loopback source 判红、缺失素材页落 SPA 判红、mp 失败静默丢面判红——修到绿。
- [ ] 4.2 真机：导出后 source 为公开域；缺失素材页 404；单点 mp 失败被 G1 报警。附证据。
