# Tasks

## 1. 故事证据载体

- [x] 1.1 在 `product-blueprints/education.yaml` 为 `us-edu-public-catalog-live` 登记 `links.changes: [education-public-catalog-evidence]` 并追加蓝图 history v7（故事正文/验收/`draft` 状态不变）
- [x] 1.2 新增 `acceptance.yaml` 与 `specs/education-public-catalog-evidence/spec.md`，以可跑命令声明覆盖 `acc-edu-pub-1` / `acc-edu-pub-2`
- [x] 1.3 新增 `receipts/public-catalog-2026-12-29.json` + `receipts/artifacts/{public-catalog-raw.json,pytest.txt}`（产物 sha256 与回执互锁）
- [x] 1.4 新增 `scripts/probe-education-public-catalog.mjs`：公网 `/api/mcp` 匿名只读探针（initialize → tools/list → 3 只读工具 → 首页 hoisted JS），不落完整会话 id
- [x] 1.5 新增 `scripts/test-education-public-catalog-stories.mjs`：JS 独立复算许可层分组求和 / 通道计数 / `fd_edu` 库计数三方对账，校验 Caddy 5 上游 / 3 只读工具 / 首页真 MCP 调用 / 恢复前失败留档 / pytest 34 passed + 负例自证

## 2. 外部验证（2026-12-29 10:22 CST，UTC+8；基线 a20f6dae2d 重做）

- [x] 2.1 公网 `POST https://qicai.finddatatech.cloud/api/mcp` 匿名 initialize（Accept 带 json+sse）→ 200（331ms，via 1.1 Caddy，text/event-stream）+ 32 hex `Mcp-Session-Id`；serverInfo `edu-catalog 4.2.11`；另 4 次复测全 200 带会话
- [x] 2.2 从 cheap1 复核 `/etc/caddy/Caddyfile`：`handle /api/mcp*` → `rewrite * /public/mcp` → 5 台 Ready 节点 `31909` 轮询（100.64.0.9/.11/.13/.15/.16），5 台直探 `GET /public/mcp` 全 400（0.003–0.015s）；deployment `fd-prod/edu-catalog` 1/1（镜像 `sha-b26aec0`，NodePort 31909）
- [x] 2.3 同会话 `tools/list` 仅 3 只读工具；匿名 `edu_overview` → 200（3658ms）`status=ok`、许可层 `{oa_cc_by:122, cc0_pd:230, metadata_only:134, cc-by-nc:2182}` 求和 2668 = 库 `catalog_items` 2668 = `by_channel` 7 通道求和；库 `by_source` 与 `published_items` 许可层计数逐项对账一致
- [x] 2.4 匿名 `edu_search(calculus, limit=2)` → 200（3596ms）2 条均带 `license_layer`/`license`/`source_url`/`as_of`（首条 `edu.book.wikibooks.en.5899` `oa_cc_by` `commercial_ok=true`）；`edu_item_detail` 同 id → 200（3513ms）`status=ok`、`oa_cc_by`、卡片边界「正文在原站，本目录未取正文」
- [x] 2.5 qicai 首页 200（7662 bytes，104ms）+ hoisted JS 200（8506 bytes）且含 `callTool("edu_search"` 与 `callTool("edu_overview"`；`fd-qicai-web@9d53eb3` 源指纹与 Given 行号漂移（:21/:60/:341/:356）登记
- [x] 2.6 `fd-industry-data@d067ac4` 用 `git archive d067ac4` 隔离目录跑 `pytest tests/test_edu_public_read_tier.py tests/test_edu_catalog_surface.py tests/test_edu_catalog_schema_sql.py -q` → `34 passed in 28.20s`
- [x] 2.7 恢复前 2026-12-25 20:48 CST `channel_failure/timeout/catalog-store`（3.23s）与 3s 连接超时/故障信封口径留档；`fd_edu` 库 7 通道 2668 条计数实查入 raw 产物

## 3. 已跑验证

- [x] 3.1 `node scripts/test-education-public-catalog-stories.mjs --story us-edu-public-catalog-live --scenario acc-edu-pub-1` — PASS
- [x] 3.2 `node scripts/test-education-public-catalog-stories.mjs --story us-edu-public-catalog-live --scenario acc-edu-pub-2` — PASS
- [x] 3.3 `node scripts/test-education-public-catalog-stories.mjs --all` — PASS
- [x] 3.4 `node scripts/check-story-acceptance-decl.mjs education-public-catalog-evidence` — 2 scenario declaration(s) valid
- [x] 3.5 `node scripts/check-product-blueprint.mjs --strict product-blueprints/education.yaml` 与 `node scripts/check-product-blueprint.mjs changes --strict` — 见最终验证输出

## 4. 诚实边界 / 未做（不改故事状态）

- [x] 4.1 重建目录缺 `gutenberg_catalog` / `podcast_rss` 两通道：`fd_edu` 当前 7 通道 2668 条，首页写死的示例查询 `Democracy and Education` 返回 `no_match`（页面显示真 no_match 信封与「未实时确认」）；本轮未在生产库补灌，也未改 `fd-qicai-web` 示例查询（2026-12-31 pkt-004：`checkHonestBoundaries` 锁定 limitations[0] 的 7 通道 2668 条 / 缺 `gutenberg_catalog` 与 `podcast_rss` / 示例查询真 `no_match`（`item_count=0`）/ 未在生产库补灌口径，且断言 raw 与回执 `by_channel` 仅 7 通道不含缺失通道、示例查询均为 `no_match`；跨仓补灌与示例查询改造未做、不伪造）
- [x] 4.2 `edu-catalog` 单副本单 Pod，会话在进程内不跨 Pod 共享；本轮未改部署拓扑（2026-12-31 pkt-004：`checkHonestBoundaries` 断言回执与 raw 的 deployment `replicas=1`/`ready_replicas=1`、单 Pod `Running`，并锁定 limitations[1] 的「单副本单 Pod（fd-prod/edu-catalog 1/1）/ 会话存于进程内 / 不支持跨 Pod 会话共享」口径，改口径即报红；部署拓扑未改、不伪造）
- [x] 4.3 蓝图 Given 行号快照漂移（:21/:59/:316 → 当前 :21/:60/:341/:356）按约束只在回执/提案登记，未改验收正文（2026-12-31 pkt-004：`checkHonestBoundaries` 锁定 limitations[2] 与回执/raw 的 `source_anchors`（:21/:60/:341/:356）及旧快照登记（:21、:59、:316），`checkBlueprintStory` 断言蓝图 Given 仍保留旧快照文本；蓝图正文未改）
- [x] 4.4 2026-12-29 02:12 CST 左右单次公网 initialize 偶发 502（随后连续 10 次 + 本次 5 次均 200）未定位根因，记入回执 limitations（2026-12-31 pkt-004：`checkHonestBoundaries` 锁定 limitations[3] 的 2026-12-28 02:12 CST 单次 502 / 未复现（连续 10 次 + 本次 5 次均 200）/ 未定位到具体上游口径，并断言本次初始化稳定性复测不含 502；根因未定位）
- [x] 4.5 故事 `status` 保持 `draft`，不标 `verified`；是否归档与改状态留给流程/人类门（2026-12-31 pkt-004：`checkBlueprintStory` 断言蓝图故事 `status === "draft"` 且 `links.changes` 含本 change，`checkHonestBoundaries` 锁定 limitations[4] 的范围口径并负例自证改成 `verified` 即报红；蓝图正文/状态未改）

## Workflow follow-up

- 归档前若要把故事升为 verified，需人类确认上述 4.1–4.4 是否纳入验收或继续作为诚实边界；在此之前故事保持 `draft`，本 change 作为可复跑的 2026-12-29 证据载体留存。