# education-public-catalog-evidence Specification

## ADDED Requirements

### Requirement: education 的 us-edu-public-catalog-live 以带日期的公网匿名回执为证据源，判据独立可复算

education 蓝图的 `us-edu-public-catalog-live` SHALL 以 `openspec/changes/education-public-catalog-evidence/receipts/public-catalog-2026-12-29.json` 与 `receipts/artifacts/` 的在册产物为证据对象；判据 MUST 可执行，且在匿名 `initialize`/Caddy 路由/3 只读工具/许可层计数/`fd_edu` 库计数/首页真响应/恢复前失败留档缺失或漂移时 MUST 具名报红。判据 MUST NOT 依赖外部仓、网络或 Python；许可层分组求和与通道/库计数 MUST 在 JS 里独立复算，产物 sha256 MUST 互锁。故事 MUST 保持 `draft`（本 change 不把故事标 verified）。

#### Scenario: acc-edu-pub-1 公网 /api/mcp 经边缘 Caddy 匿名 initialize 返回 200 与 Mcp-Session-Id

- **WHEN** 运行 `node scripts/test-education-public-catalog-stories.mjs --story us-edu-public-catalog-live --scenario acc-edu-pub-1`
- **THEN** 退出 0：回执 schema/日期（2026-12-29）/被测提交（`fd-industry-data@d067ac4`）与关键文件及探针脚本 sha256 齐备，产物指纹一致；公网 `https://qicai.finddatatech.cloud/api/mcp` 匿名 `POST initialize`（`Accept: application/json, text/event-stream`）HTTP 200、`via` 含 Caddy、`content-type` 为 `text/event-stream`、`Mcp-Session-Id` 为 32 hex 且与 raw 产物 sha256 一致，`serverInfo.name=edu-catalog`、`protocolVersion=2025-03-26`；Caddy 配置块有 `handle /api/mcp*`、`rewrite * /public/mcp` 与 5 台 Ready 节点 `31909` 上游（`100.64.0.9/.11/.13/.15/.16`），5 台上游直探均 400 健康；deployment 为 `fd-prod/edu-catalog`（镜像 `sha-b26aec0`，NodePort 31909，ready≥1）；4 次 initialize 稳定性复测全 200 带会话；initialize 502 / 缺会话头 / 上游少于 5 台 / 非 Caddy / 稳定性掺 502 负例均被拒绝

#### Scenario: acc-edu-pub-2 同会话匿名真调 3 只读工具，edu_overview 返回带许可层的目录概况

- **WHEN** 运行 `node scripts/test-education-public-catalog-stories.mjs --story us-edu-public-catalog-live --scenario acc-edu-pub-2`
- **THEN** 退出 0：公开面 `tools/list` 仅 `edu_search` / `edu_item_detail` / `edu_overview` 三只读工具且 `structuredContent` 与 content text 信封一致；`edu_overview` HTTP 200、`isError=false`、`status=ok`、无 `channel_failure` 字段，`published_by_license_layer={oa_cc_by:122, cc0_pd:230, metadata_only:134, "cc-by-nc":2182}` 求和 2668 = `catalog.total_ingested` = `fd_edu` 库 `catalog_items` 2668 = `by_channel` 7 通道求和，且库 `by_source` 与返回 `by_channel` 逐项一致、库 `published_by_license_layer` 与返回逐项一致；`edu_search(calculus, limit=2)` 200 返回 2 条均带 `license_layer`/`license`/`source_url`/`as_of`（首条 `edu.book.wikibooks.en.5899`、`oa_cc_by`、`commercial_ok=true`）；`edu_item_detail` 对该 id 返回 `status=ok`、`license_layer=oa_cc_by` 与 `card_boundary.note` 以「正文在原站」开头；首页 200 且 hoisted JS 含 `callTool("edu_search"` 与 `callTool("edu_overview"`、`/api/mcp`、`edu_item_detail`、`license_layer`，`fd-qicai-web@9d53eb3` 源指纹与行号漂移在册；2026-12-25 20:48 CST `channel_failure/timeout/catalog-store` 恢复前观测与 3s 超时故障信封口径在册；pytest 产物含 34 passed；缺工具 / `channel_failure` / 许可层计数篡改 / 求和不等 / search 缺许可层 / detail 无详情 / 首页不调 edu_overview / raw 产物篡改 / 产物指纹不符负例均被拒绝

#### Scenario: 蓝图双侧登记且不把故事标 verified

- **WHEN** 运行 `node scripts/check-story-acceptance-decl.mjs education-public-catalog-evidence` 与 `node scripts/check-product-blueprint.mjs --strict product-blueprints/education.yaml`
- **THEN** acceptance 声明 2 条 dotted 场景 valid；`product-blueprints/education.yaml` 的 `us-edu-public-catalog-live.links.changes` 含 `education-public-catalog-evidence`，蓝图 version=7 且 history v7 登记，故事 `status` 仍为 `draft`，验收正文未改