# Tasks

## 1. 复现（红）

- [x] 1.1 fixture：本地市场 `getLatest/getVersion` 抛 502，带 body manifest 安装 ⇒ 修复前 200 已装（修复后断言 502）。

## 2. 修复

- [x] 2.1 install 与 import-bundle 的详情闸：非 404 错误返回 `market-unavailable`（上游状态码），不再 warn 放行。
- [x] 2.2 参数形状校验前移到闸之前，避免市场故障把「缺 version」误报成 502。

## 3. 验证（绿 + 负例）

- [x] 3.1 `node --test scripts/test-pack-install-fetch.mjs`：不可达 fail-closed、零写入；正常市场安装/私有可见性/取包失败语义不变。
- [x] 3.2 `node --test scripts/test-market-revenue-share.mjs`：未成交 402 与已成交放行不变。
- [x] 3.3 `node --test scripts/test-pack-import-bundle.mjs`：导入侧不可达 fail-closed。
