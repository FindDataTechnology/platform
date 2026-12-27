# Tasks

## 1. 故事证据载体

- [x] 1.1 新增 `lib/video-creation-asset-ledger.js`：`VideoCreationAssetCatalog` 产物批次账本（`recordBatch` / `listBatches` / `listBatch` / `assetFor` / `downloadAsset`，逐条 `statSync` 标注实时可用性，失效条目具名 `ASSET_UNAVAILABLE` / 「产物不可取回」，`normalizeFilePath` / `resolveUnderRoot` + realpath 防越界与符号链接逃逸，JSON 账本 tmp+rename 原子落盘与具名错误）与 `server/routes/video-creation-assets.js`（`POST/GET /api/video-creation/assets/batches`、`GET .../batches/:batchId`、`GET .../download`）并在 `server.js` 注册，`lib/rbac-host-routes.js` / `rbac/services/facet-host.json` 重新生成收编新路由
- [x] 1.2 新增 `lib/video-creation-asset-ledger.test.mjs`（6 条，真实临时盘文件 + 持久化 + 符号链接越界）与 `server/routes/video-creation-assets.test.js`（4 条，含真实 loopback HTTP 与真实删档），`scripts/test-video-creation-stories.mjs` 新增 `us-jc-asset-list.acc-jc-al-1` / `.acc-jc-al-2` 两条场景判据
- [x] 1.3 新增 `acceptance.yaml`（2 条 `command-succeeds` 声明）与 `specs/video-creation-asset-list-evidence/spec.md`，并在 `product-blueprints/video-creation.yaml` 为 `us-jc-asset-list` 登记 `links.changes: [video-creation-asset-list-evidence]` 并追加 history v5（status 保持 draft，不手改 verified）

## 2. 验证

- [x] 2.1 复跑 `node scripts/test-video-creation-stories.mjs --story us-jc-asset-list --scenario acc-jc-al-1` 与 `--scenario acc-jc-al-2`，两条均 `pass`
- [x] 2.2 复跑 `node --test lib/video-creation-asset-ledger.test.mjs server/routes/video-creation-assets.test.js`，10/10 pass
- [x] 2.3 通过 `node scripts/check-story-acceptance-decl.mjs video-creation-asset-list-evidence`（2 scenario declaration(s) valid）、`node scripts/check-product-blueprint.mjs --strict product-blueprints/video-creation.yaml`（10 story / version 7）与 `openspec validate video-creation-asset-list-evidence --strict`

## Workflow follow-up

- 已用 `openspec archive video-creation-asset-list-evidence --yes` 归档到 `openspec/changes/archive/2026-12-28-video-creation-asset-list-evidence/`，并把 `specs/video-creation-asset-list-evidence/spec.md` 合并进 `openspec/specs/video-creation-asset-list-evidence/spec.md`；故事保持 draft，由 Tide gate/verdict 按证据判定是否 verified。