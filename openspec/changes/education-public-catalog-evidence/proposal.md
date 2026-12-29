---
stories:
  - us-edu-public-catalog-live
---

# education 故事证据：qicai 公开面 3 只读工具匿名真调，返回带许可层的目录概况

## Stories

- us-edu-public-catalog-live

## Why

education 蓝图的 `us-edu-public-catalog-live`（draft）此前只登记了 2026-12-25 20:48 CST 的公网 `initialize` 200 与 `edu_overview` 失败观测（3.23s 返回 `status=channel_failure`、`reason=timeout`、`channel=catalog-store`），且当时目录数据面尚未恢复，`acc-edu-pub-2` 明确写「在目录数据面恢复并拿到带许可层计数的匿名回执前，本场景不可判过」。平台仓未登记任何证据载体。

2026-12-25 晚 `fd-industry-data` 完成目录库重建（`fd_edu`，7 通道 2668 条，DDL/loader 见 `e7cbe58` / `2513eb6`，含 3s 连接超时 + 存储异常折 `channel_failure` 的 `b26aec0`），部署镜像为 `edu-catalog:sha-b26aec0`（fd-prod/edu-catalog 1/1 Ready）。本包在平台仓（基线 `a20f6dae2d`）补一个证据载体 change，把 2026-12-29 10:22 CST 重新实测的公网匿名回执、产物与可执行判据登记在册；不改 `fd-industry-data` / `fd-qicai-web` 实现，不补灌生产目录数据，也不把故事 status 改成 verified。

## What Changes

1. `scripts/probe-education-public-catalog.mjs`：公网公开面只读探针（匿名 MCP streamable-http：`initialize` → `tools/list` → 3 只读工具真调 + 首页 hoisted JS 检查），产出原始回执 JSON，不落完整会话 id。
2. `scripts/test-education-public-catalog-stories.mjs`：`us-edu-public-catalog-live` 的 2 条场景判据（独立 JS 复算许可层分组求和 / 通道计数 / `fd_edu` 库计数三方对账 + 产物 sha256 互锁 + 负例自证）。
3. `acceptance.yaml`：2 条 dotted 场景声明（`us-edu-public-catalog-live.acc-edu-pub-1` / `us-edu-public-catalog-live.acc-edu-pub-2`）。
4. `receipts/public-catalog-2026-12-29.json` + `receipts/artifacts/{public-catalog-raw.json,pytest.txt}`：2026-12-29 实测回执与原始产物（sha256 互锁）。
5. 蓝图 `product-blueprints/education.yaml` 双侧登记：`us-edu-public-catalog-live.links.changes` 挂本 change，版本 6→7 并追加 history；故事正文/验收与 `status: draft` 不变。

## 证据源与口径（2026-12-29 10:22 CST，UTC+8）

- **被测代码**：`fd-industry-data@d067ac4cbeb04bd342bc8cc268fe91e1c1a40681`（2026-12-26 03:32:54 +0800，`origin/main`）；线上目录服务镜像 `ccr.ccs.tencentyun.com/finddata/edu-catalog:sha-b26aec0`（含 `b26aec0` 的 3s 连接超时 + 存储异常折 `channel_failure`）。关键文件 sha256 记入回执 `subject.file_hashes`。目录模块单测从 `git archive d067ac4` 隔离目录跑 `python -m pytest tests/test_edu_public_read_tier.py tests/test_edu_catalog_surface.py tests/test_edu_catalog_schema_sql.py -q` → `34 passed in 28.20s`（产物 `receipts/artifacts/pytest.txt`）。
- **公网匿名 `initialize`（acc-edu-pub-1）**：`POST https://qicai.finddatatech.cloud/api/mcp`，`Accept: application/json, text/event-stream` → HTTP 200（331ms，`via: 1.1 Caddy`，`content-type: text/event-stream`），`Mcp-Session-Id` 为 32 hex；`serverInfo={name:"edu-catalog",version:"4.2.11"}`，`protocolVersion=2025-03-26`。另 4 次匿名 initialize 稳定性复测均 200 且带会话 id（46–55ms）。
- **边缘路由**：`cheap1:/etc/caddy/Caddyfile` 的 `handle /api/mcp* { rewrite * /public/mcp; reverse_proxy ... }` 轮询 5 台 Ready 节点 NodePort `31909`（`100.64.0.9/.11/.13/.15/.16`，`lb_policy round_robin`，`dial_timeout 1s`，`fail_duration 15s`，`max_fails 1`）；2026-12-29 直探 5 台 `GET /public/mcp` 全部 400（健康 streamable-http 端点口径，0.003–0.015s）。
- **同会话 3 只读工具匿名真调（acc-edu-pub-2）**：
  - `tools/list` 仅 3 工具：`edu_search` / `edu_item_detail` / `edu_overview`（写工具不在公开面）。
  - `edu_overview` → 200（3658ms），`isError=false`，`status=ok`，`published_by_license_layer={oa_cc_by:122, cc0_pd:230, metadata_only:134, "cc-by-nc":2182}`（求和 2668 = `catalog.total_ingested` = `education_catalog.catalog_items` 实查 2668；`by_channel` 7 通道计数求和 2668 与库 `education_source` 分组逐项一致；库 `license_layer` 分组计数与返回逐项一致）。不再返回 `channel_failure`。
  - `edu_search(query="calculus", limit=2)` → 200（3596ms），2 条结果均带 `license_layer` / `license` / `source_url` / `as_of`；首条 `edu.book.wikibooks.en.5899`（`CC BY-SA` → `oa_cc_by`，`commercial_ok=true`，`body_state=link_only`）。
  - `edu_item_detail(resource_id="edu.book.wikibooks.en.5899")` → 200（3513ms），`status=ok`，带 `license_layer=oa_cc_by` 与 `card_boundary.note="正文在原站，本目录未取正文"`。
- **qicai 首页右栏**：`https://qicai.finddatatech.cloud/` 200（7662 bytes，104ms），加载 `/_astro/hoisted.D-4vb5zB.js` 200（8506 bytes）且 bundle 内存在 `callTool("edu_search"` 与 `callTool("edu_overview"`、页面/脚本含 `/api/mcp`、`edu_item_detail`、`license_layer`；对应 `fd-qicai-web@9d53eb3`（`src/pages/index.astro` sha256 `a27f73…0a30df`）。
- **恢复前失败留档**：2026-12-25 20:48 CST 实测 3.23s 返回 `status=channel_failure` / `reason=timeout` / `channel=catalog-store`；恢复后本回执记录 `prior_failure` 与 `failure_envelope_evidence`（3s 连接超时、`catalog-store`、`timeout|upstream_unreachable` 枚举与 34 passed 单测）。
- **蓝图 Given 漂移登记**：蓝图 acc-edu-pub-2 写 `fd-qicai-web` `src/pages/index.astro:21、:59、:316` 是旧快照；当前 `9d53eb3` 为 `:21` ENDPOINT / `:60` 右栏 record / `:341` `edu_search`（右栏初始查询）/ `:356` `edu_overview`（后续提交新增学习页/门 C 入口导致行号后移）。按约束未改验收正文，只在回执登记。

## 诚实边界

- 重建后的 `fd_edu` 目录为 7 通道 2668 条，缺 `gutenberg_catalog` 与 `podcast_rss`（2026-12-25 `--light` 重建时上游超时未入库）；因此首页写死的示例查询 `Democracy and Education` 当前返回真 `no_match` 信封（0 条），页面右栏会显示「未实时确认」而非编目卡。本故事 2 条验收判据要求的是匿名 `initialize` 200 与 `edu_overview` 按许可层分组的 2668 条真实概况，均已满足；未在生产库补灌缺失通道。
- `edu-catalog` 为单副本单 Pod（`fd-prod/edu-catalog` 1/1）；会话存于进程内，不支持跨 Pod 会话共享。
- 2026-12-28 02:12 CST 左右单次公网 `initialize` 曾出现一次 502（未保存响应体），随后未复现：2026-12-28 连续 10 次与 2026-12-29 本次 5 次复测均 200；未定位到具体上游，记录为残留风险。
- 本包不改 `fd-industry-data` / `fd-qicai-web` 实现，也不改生产目录数据，不触碰 `server.js` / `lib/rbac-host-routes.js` / `rbac/services/facet-host.json`；按工作约束不把 `us-edu-public-catalog-live` 标成 verified，故事保持 `draft`，后续是否 verified 由人类/流程在归档时判定。