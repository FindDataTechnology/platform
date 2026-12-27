---
stories:
  - us-jc-asset-list
---

# video-creation 产物批次故事证据：产物可按批次回查与重下载

## Stories

- us-jc-asset-list

## Why

`us-jc-asset-list`（按批次列出历史产物并重新下载，出过的片不丢、可复用）是 draft、没有挂任何
change，也没有活跃/已归档的载体 change——蓝图无法把它判成 verified。

仓内已有剧创领域登记（`web/public/domains.json` 的 video-creation 条目，含 solves[0] 实测
asset_id / file_path 形态与真实 demo 产物 `web/public/domain-demo/video-creation/`），但没有
「产物批次账本 + 按批次回查 + 按 file_path 重下载」的载体：

- 没有批次账本：多次生成产生的 asset 无法按批次（batch_id）回查，每条缺 asset_id /
  file_path / 生成时点三要素的统一读数；
- 没有可用性判定：存储侧清理（文件从盘上消失）后，列表仍只给出 file_path，点下载才发现
  404，没有明确标注「产物不可取回」；
- 没有重下载面：file_path 到存储根目录的安全映射与真实字节回传缺失；
- `scripts/test-video-creation-stories.mjs` 只覆盖 `us-jc-script-to-shots` /
  `us-jc-shot-to-video` / `us-jc-probe-before-burn` / `us-jc-asset-verifiable` /
  `us-jc-lane-preflight`。

## What Changes

1. 新增 `lib/video-creation-asset-ledger.js`：
   - `VideoCreationAssetCatalog`：产物批次账本——`recordBatch({ batch_id, generated_at, assets[] })`
     校验并记录批次（每条 asset 落 `asset_id` / `file_path` / `generated_at`，可选
     `kind` / `width` / `height` / `duration_sec` / `mime`）；`listBatches()` 按生成时点倒序
     返回批次摘要（含 `asset_count` / `available_count` / `unavailable_count`）；
     `listBatch(batch_id)` 按批次回查每条 `asset_id` / `file_path` / `generated_at` 与实时
     可用性标注；`assetFor(asset_id)` 单条回查；`downloadAsset(file_path)` 按 file_path
     取回真实字节（content_type / size_bytes / body）。
   - 可用性以真实存储为准：列表回查逐条 `statSync` 存储根（默认 `web/public`，可经
     `VIDEO_CREATION_ASSET_ROOT` 覆盖）下的目标文件；文件不存在或非普通文件时该条标注
     `status=unavailable` / `status_label=产物不可取回` / `retrievable=false` /
     `unavailable_reason=file_missing|not_a_file|storage_unreadable` / `download_path=null`
     / `message=产物不可取回：…`，不静默省略、不谎报可下载；下载这类条目具名抛
     `AssetCatalogError(ASSET_UNAVAILABLE)`（message 含「产物不可取回」）。
   - 路径安全：`normalizeFilePath` 规范化 file_path（拒绝空值、`..`/`.` 段、反斜杠、
     query/hash），`resolveUnderRoot` 拒绝越出存储根，下载时再用 realpath 拦截符号链接逃逸。
   - 账本持久化：可选 `catalogPath`（JSON，tmp + rename 原子写）；新实例可读回历史批次与
     实时可用性；损坏账本具名抛 `CATALOG_CORRUPTED`；落盘失败 `CATALOG_WRITE_FAILED`
     且内存索引不变（不留下半截批次）。
   - 错误具名：`MISSING_BATCH_ID` / `MISSING_ASSETS` / `MISSING_ASSET_ID` /
     `MISSING_FILE_PATH` / `MISSING_GENERATED_AT` / `INVALID_FILE_PATH` /
     `INVALID_GENERATED_AT` / `DUPLICATE_BATCH_ID` / `DUPLICATE_ASSET_ID` /
     `BATCH_NOT_FOUND` / `ASSET_NOT_FOUND` / `ASSET_UNAVAILABLE` 等。
2. 新增 `server/routes/video-creation-assets.js` 并在 `server.js` 注册：
   - `POST /api/video-creation/assets/batches`（记录生成批次）；
   - `GET /api/video-creation/assets/batches`（批次列表，按生成时点倒序）；
   - `GET /api/video-creation/assets/batches/:batchId`（按批次回查每条产物与可用性标注）；
   - `GET /api/video-creation/assets/download?file_path=...`（按 file_path 重下载真实字节，
     带 `content-type` / `content-length` / `content-disposition` / `x-asset-id` /
     `x-asset-generated-at`）。
   - 错误映射：未知批次/未登记 file_path → 404（具名 JSON 错误，非空响应）；
     `ASSET_UNAVAILABLE` → 410「产物不可取回」；重复批次/重复 asset_id → 409；
     参数/路径非法 → 400。
   - `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` 由
     `scripts/rbac-host-wire-gen.mjs` 重新生成收编新写/读路由。
3. 测试与场景证据：
   - `lib/video-creation-asset-ledger.test.mjs`（6 条，真实临时盘文件 + 持久化 + 符号链接越界）
     与 `server/routes/video-creation-assets.test.js`（4 条，含真实 loopback HTTP 与真实删档）。
   - `scripts/test-video-creation-stories.mjs` 新增 `us-jc-asset-list.acc-jc-al-1` /
     `.acc-jc-al-2` 两条场景判据。
   - `acceptance.yaml` 声明 2 条场景；`product-blueprints/video-creation.yaml` 为
     `us-jc-asset-list` 登记 `links.changes: [video-creation-asset-list-evidence]` 并追加
     history v5（version 4→5，status 保持 draft，不手改 verified）。

## 判据口径

- `acc-jc-al-1`：两次生成两个批次（`gen-20261201-a` 含 asset `fda63304` → `/domain-demo/video-creation/shot0.png`、
  `a6eabf44` → `shot1.png`；`gen-20261201-b` 含 `c4c3c226-62c0-4232-8b8b-eb48716fcb6e` →
  `/domain-demo/video-creation/clip-i2v.mp4`，均为 solves[0] 实测形态与仓内真实文件）。`GET /batches`
  返回 2 批且按生成时点倒序（b→a，计数 1/2）；`GET /batches/gen-20261201-a` 每条带非空
  `asset_id`、`file_path`、ISO `generated_at`（`fda63304` 为 `2026-12-01T08:00:12.000Z`），
  且 `retrievable=true`/`status=available`/`status_label=可取回`。按 file_path 下载
  `shot0.png`（1,453,254B，PNG 魔数 89504e470d0a1a0a，`content-type=image/png`，`x-asset-id=fda63304`）
  与 `clip-i2v.mp4`（5,262,153B，`content-type=video/mp4`，`x-asset-id=c4c3c226…`）逐字节等于
  存储侧原文件；新 catalog 实例从同一 `catalogPath` 读回 2 批历史且字段一致。
- `acc-jc-al-2`：真实写入 `keep.png` 与 `cleaned.png` 后记录批次 `gen-cleaned`（两条均
  `retrievable=true`）；从盘上删除 `cleaned.png` 后 `GET /batches/gen-cleaned` 仍列出两条，
  `available_count=1`/`unavailable_count=1`，`asset-gone` 带 `asset_id=asset-gone` /
  `file_path=/domain-demo/video-creation/cleaned.png` / `generated_at=2026-12-01T09:00:02.000Z`
  且 `retrievable=false` / `status=unavailable` / `status_label=产物不可取回` /
  `unavailable_reason=file_missing` / `download_path=null` / `message` 含「产物不可取回」；
  `GET /download?file_path=…/cleaned.png` 返回 HTTP 410（非 404）且无字节、`ok=false`、
  `error.code=ASSET_UNAVAILABLE`、message 含「产物不可取回」与文件名；同批 `keep.png` 仍 200
  原字节下载；`GET /batches` 摘要 `unavailable_count=1`/`available_count=1`。

## 非目标与证据边界

- 不接剧创外部生成服务（juchuang.finddatatech.cloud / fd-juchuang 本体不在本仓实现），不伪造线上
  实测；本模块是仓内的产物批次账本/回查口径器，存储根默认指向仓内真实 demo 产物目录
  `web/public`（`VIDEO_CREATION_ASSET_ROOT` 可覆盖），账本元数据落 `storeDir("data")`
  下的 JSON（`VIDEO_CREATION_ASSET_CATALOG` 可覆盖）。
- 不把生成任务提交/轮询（`us-jc-job-submit-poll`）、提示词复现（`us-jc-prompt-reproduce`）纳入本包。
- 不改 `product-blueprints/*.yaml` 的故事正文与 draft 状态；不改历史归档；不把故事状态手改成
  verified（由 Tide gate/verdict 按证据判定）。