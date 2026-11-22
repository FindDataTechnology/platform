# Tasks

## 1. 判定对齐（核心，一行判断的替换）

- [x] 1.1 `server/routes/extensions.js` 的市场准入判定从 `entry?.origin === "registry"` 改为 `MARKET_ORIGINS.has(entry?.origin)`（从 `registry-bridge.js` 引入该集合）。验证：新增单测——构造 `origin: "facet-catalog"` 的 entry，断言走进凭据分支而非明文分支
- [x] 1.2 凭据分支按 `pack-store.js:296` 的形状实现：`credentialRefForEntry(entry)` → 未连接则 409 `{code:"credential-required", ref, connectPath}`；已连接则 `config = {...stripHeaders(configTemplate), credentialRef: refName}`。验证：单测覆盖「未连接拒绝」「已连接存 ref」「模板 header 被丢弃」三条
- [x] 1.3 断言记录里不含 `Authorization` 令牌。验证：装一条 facet-catalog 条目后读 DB，`config` 中 `headers` 为空且 `credentialRef === "registry"`

## 2. 读取面掩码

- [x] 2.1 序列化层对 `config.headers.authorization` / `x-authorization` 掩码（大小写不敏感），并给每条记录附 `credentialShape: "ref" | "inline"`。验证：单测——一条含明文 header 的存量记录，`GET /api/extensions/mcp` 响应里该字段为掩码且 `credentialShape === "inline"`
- [x] 2.2 引用式条目的 `credentialShape === "ref"`。验证：单测覆盖两种形态

## 3. 端到端

- [x] 3.1 用真实市场目录装一条 `origin: "facet-catalog"` 的条目（如 `fd-zhengxin`），断言：返回 200、DB 无明文、`credentialShape === "ref"`。验证：在 dev 实例上跑一次，贴出 DB 查询结果
- [x] 3.2 未连接凭据时同一操作返回 409 且带 `connectPath`。验证：清掉该 ref 的凭据后重试，断言状态码与字段

## 4. Spike（不改代码，只量）

- [x] 4.1 复现「extensions 有、mcp.patch.yml 无」：在一个干净 cell 里装一条 MCP → 看 `writeMcpPatch` 是否写入 → 再经 pack 装同一 server（走 `reused`）→ 看 patch 是否仍缺失。验证：报告两种情形的实际结果；**若复现不了，则 `reused` 分支不改**，把结论写进本 change 的 reports/
- [x] 4.2 量存量内联凭据的规模：`SELECT count(*) FROM extension_configs WHERE config LIKE '%Authorization%'`。验证：数字写进 reports/，供后续决定是否做显式迁移

## Workflow follow-up

- 归档：`openspec archive fix-facet-catalog-credential-parity`
- facet 仓的提示文案（指向已退役的「设置 → 功能集」）单独提，不在本变更内。
- 若 4.2 的存量规模大，另开一个显式迁移 change。
