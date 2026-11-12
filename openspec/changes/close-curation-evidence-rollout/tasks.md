## 1. 目录首次出现条目时的证据回填

- [ ] 1.1 `packs/plugin-catalog.json` 一旦落地，逐条按 `docs/ecosystem-curation.md` §7.3 填 `evidence`：`pin` 用**真实**上游 commit 或 tag（浮动分支拒）、`licence` 用逐仓 LICENSE 原文核出来的 SPDX、`reviewedBy` 是真实审校人。**禁止从文档推导或脚本生成**——事实不能猜。验证：`node scripts/check-curation-evidence.mjs --all` 零问题，且 `node scripts/gen-curation-ledger.mjs` 生成的行与之一致
- [ ] 1.2 既有台账里 12 条 MCP server 计划若进入目录，同样逐条补齐（它们今天不在目录里：`ls packs/` 只有四个 pack 目录，无目录文件）；不进入目录的条目留在散文里，不生成行

## 2. 出片门切阻断

- [ ] 2.1 前置条件：`node scripts/check-curation-evidence.mjs --all` 零问题（否则改完就是构建红，不是门起作用）。切换＝删掉两处 `--warn`：`package.json` 的 `predist` 链与 `Dockerfile` 的 `RUN node scripts/check-curation-evidence.mjs`。验证：本地删 flag 后 `npm run predist` 仍绿；再造一条缺 `egress` 的条目应退出 1 并点名该字段（反向证明门是活的）

## 3. 外部仓立项（不在本仓实施）

- [ ] 3.1 在 `mcp-gateway-registry` 仓立一条变更：采集端按本仓冻结的形状写入证据（`lib/curation-evidence.js` 的字段与校验语义即契约，14 条形状用例可当契约测试）。本仓只作服务方登记，不代对方立项
