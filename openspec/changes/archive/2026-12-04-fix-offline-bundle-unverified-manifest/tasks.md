# Tasks

## 1. 复现（红）

- [x] 1.1 fixture：用 `buildBundle` 重建内部摘要自洽、manifest 被篡改的 bundle ⇒ 修复前 200 已装（修复后断言 400）。

## 2. 修复

- [x] 2.1 `server/offline-bundle.js` 导出键序无关的 `manifestFingerprint`。
- [x] 2.2 `import-bundle` 按 `(packId, version)` 取可信 manifest；不可达/无此版本 ⇒ `bundle_manifest_unverified` 拒绝。
- [x] 2.3 指纹不一致 ⇒ 400 `bundle_manifest_mismatch`。

## 3. 验证（绿 + 负例）

- [x] 3.1 `node --test scripts/test-pack-import-bundle.mjs`：合法 bundle 200，篡改 manifest 400，伪造版本 404，不可达 fail-closed，零半装。
- [x] 3.2 负例由 2.5b/2.5c 固化（`bundle_manifest_mismatch` / `bundle_manifest_unverified`）。
