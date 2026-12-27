# video-creation-asset-list-evidence Specification

## Purpose

锁定 video-creation 蓝图 `us-jc-asset-list`（产物可按批次回查与重下载）的场景判据与双侧登记：产物批次账本按批次回查每条带 `asset_id`/`file_path`/`generated_at` 并可按 `file_path` 重下载真实字节；存储侧清理后列表明确标注「产物不可取回」且下载返回 410 `ASSET_UNAVAILABLE` 而非 404 空响应。

## ADDED Requirements

### Requirement: us-jc-asset-list 的验收以产物批次账本、按批次可用性标注与按 file_path 重下载为证据源

video-creation 蓝图的 `us-jc-asset-list` SHALL 以 `lib/video-creation-asset-ledger.js`
（`VideoCreationAssetCatalog`）、`server/routes/video-creation-assets.js` 的 REST 面（含真实
loopback HTTP 与真实删档）以及 `scripts/test-video-creation-stories.mjs` 两条场景判据为验收
对象；列表缺 asset_id/file_path/生成时点、存储侧清理后仍谎报可下载、失效条目下载返回 404 空
响应时 MUST 具名报红。

#### Scenario: 按批次回查每条带 asset_id/file_path/生成时点，按 file_path 可重下载

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-asset-list --scenario acc-jc-al-1`
- **THEN** 退出 0：两个生成批次（3 条产物，asset_id/file_path 取 solves[0] 实测形态，对应仓内真实
  `web/public/domain-demo/video-creation/` 文件）按生成时点倒序回查；每条带非空 `asset_id`、
  `file_path` 与 ISO `generated_at` 且 `retrievable=true`/`status_label=可取回`；按 file_path
  重下载 `shot0.png`（PNG 魔数、`content-type=image/png`）与 `clip-i2v.mp4`（`content-type=video/mp4`）
  字节逐字节等于存储侧原文件；新 catalog 实例从同一落盘账本读回历史批次

#### Scenario: 存储侧清理后列表明确标注产物不可取回，下载 410 而非 404 空响应

- **WHEN** 运行 `node scripts/test-video-creation-stories.mjs --story us-jc-asset-list --scenario acc-jc-al-2`
- **THEN** 退出 0：真实写入 `keep.png`/`cleaned.png` 并记录批次后删除 `cleaned.png`，按批次回查仍列出
  两条且 `available_count=1`/`unavailable_count=1`；失效条目带 `asset_id`/`file_path`/`generated_at`
  且 `retrievable=false`、`status=unavailable`、`status_label=产物不可取回`、
  `unavailable_reason=file_missing`、`download_path=null`、`message` 含「产物不可取回」；下载该
  file_path 返回 HTTP 410（非 404）、无字节、`ok=false`、`error.code=ASSET_UNAVAILABLE` 且 message
  含「产物不可取回」；同批 `keep.png` 仍可 200 原字节重下载

#### Scenario: 声明与蓝图双侧登记

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs video-creation-asset-list-evidence`
- **THEN** 2 条 dotted 场景声明 valid；`product-blueprints/video-creation.yaml` 的
  `us-jc-asset-list` 的 `links.changes` 含 `video-creation-asset-list-evidence`，且 status 仍为 draft