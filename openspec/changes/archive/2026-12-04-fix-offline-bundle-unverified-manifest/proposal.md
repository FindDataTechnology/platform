# Proposal

## Why

`POST /api/mypacks/import-bundle` 只验 zip 内部摘要（server/offline-bundle.js:196-204）：
`bundle.json` 里的 `packId`/`version` 与 `manifest.json` 全是自报，且只与请求自身
比对（server/routes/packs.js 原 594-640）。攻击者重打包（内部摘要自洽）即可把
任意 manifest 以任意版本号（如 999）装进 cell，绕过市场发布事实。

## What Changes

1. 导入在进入 `installPack` 前，按 `(packId, version)` 从可信源（`fetchMarketManifest`：
   facet 远端或本地市场）取该版本的已发布 manifest。
2. bundle 的 manifest 必须与可信 manifest **指纹一致**（键序无关的规范化
   sha256，`manifestFingerprint`）；不一致 ⇒ 400 `bundle_manifest_mismatch`。
3. 可信源不可达或没有该版本 ⇒ fail-closed，返回结构化错误
   `bundle_manifest_unverified`，零写入。

## Impact

- 文件：`server/offline-bundle.js`（新增 `manifestFingerprint`）、
  `server/routes/packs.js`（导入路径绑定校验）。
- 取舍：气隙导入从此需要一个可信源（在线市场）；这是完整性换离线的明确取舍。
- 负例自证：重打包成内部摘要自洽但 manifest 被篡改 ⇒ 修复前 200、修复后 400；
  伪造 version 999 ⇒ 404 拒绝；合法 bundle 仍 200。
