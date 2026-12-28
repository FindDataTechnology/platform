---
stories:
  - us-inv-series-registry
---

# investment-research 系列登记册故事证据：数据系列有可浏览的登记册（口径、频率、来源），来源停更标「来源停更」与最后更新时间

## Stories

- `us-inv-series-registry` — 数据系列有可浏览的登记册（口径、频率、来源）（r-inv-analyst / r-agent-builder）。

## Why

investment-research 蓝图里 `us-inv-series-registry`（acc-inv-reg-1 / acc-inv-reg-2）的判据载体已在仓内落地：`lib/investment-series-registry.js`（登记 / 浏览 / 关键词与结构化过滤 / 来源停更与超期判定）、`server/routes/investment-series-registry.js`（REST `/api/investment-research/series-registry[/register]`，`server.js` 已注册）、`lib/investment-series-registry.test.mjs` 与 `server/routes/investment-series-registry.test.js` 均通过；但 `scripts/test-investment-research-stories.mjs` 尚未为这两条场景提供带 dotted id 的判据，蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为无载体故事（carrier gap）。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐带 dotted id 的真实 loopback 场景探针、story-evidence change 与蓝图侧 `links.changes` 双侧登记；不重复实现登记册逻辑、不改 `lib/investment-series-registry.js` 与 `server/routes/investment-series-registry.js`，不把故事 `status` 手改成 verified（保持 draft）。

## What Changes

1. `scripts/test-investment-research-stories.mjs`：新增 `us-inv-series-registry.acc-inv-reg-1` / `.acc-inv-reg-2` 两条场景判据——真实 `lib/investment-series-registry.js` + 真实 REST 路由经真实 loopback HTTP（`http.createServer` + `fetch`）登记 5 个系列后浏览，逐字段断言名称、口径说明、更新频率（含标签）与来源，验证关键词/来源/频率过滤与无命中行为；验证来源停更/超期未更新系列标 `status=source_stopped`、`status_label=「来源停更」`、`stale=true`、`on_shelf=false` 且带最后更新时间，不出现在 `status=active` 结果里；每条判据带负例自证（篡改响应字段/在架状态使同一判据判红）。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-inv-series-registry.acc-inv-reg-1` 与 `us-inv-series-registry.acc-inv-reg-2`，target 指向上述探针命令，expect 为 `pass`。
3. 新增 `specs/investment-research-series-registry-evidence/spec.md`：锁定两条场景的判据口径与声明/蓝图双侧登记要求，并带实质 `## Purpose`。
4. `product-blueprints/investment-research.yaml`：为 `us-inv-series-registry` 登记 `links.changes: [investment-research-series-registry-evidence]`，version 11→12 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
5. 新增 `tasks.yaml` / `tasks.md`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-inv-reg-1`（数据面已登记多个系列（outcomes[0] 指标值与来源标识）→ 浏览系列登记册 → 每个系列列出名称、口径说明、更新频率与来源；可按关键词过滤）：`scripts/test-investment-research-stories.mjs --story us-inv-series-registry --scenario acc-inv-reg-1` 经真实 loopback HTTP 向 `POST /api/investment-research/series-registry/register` 登记 5 个系列（含 outcomes 的指标值与来源标识 `astock:000001_close` / `astock:000300_close` / `macro:macro_cpi_yoy`，另有显式停更 `astock-legacy:000001_ma10` 与超期 `wind-old:shibor_on`）→ `GET /api/investment-research/series-registry` 返回 total=count=5，每条都带非空 `name` / `caliber_description` / `frequency`（+`frequency_label`）/ `source` / `last_updated`；示例 `astock:000001_close` 为「平安银行收盘价 / 沪深 A 股日线收盘价（前复权）/ daily·每日 / astock」，`macro:macro_cpi_yoy` 为「CPI 同比 / 全国居民消费价格指数同比增速 / monthly·每月 / macro」；关键词过滤（`q=平安银行收盘`、`q=消费价格`、`q=MACRO` 大小写不敏感、`q=每月`、多词 AND `q=astock 300`）命中准确，`keyword=不存在的系列` 返回空列表且 total 仍为 5；结构化过滤 `source=astock` 命中 2 条、`frequency=日更` 命中 3 条；负例自证（抹掉名称 / 口径说明 / 更新频率 / 来源 / 计数不一致）同一判据均判红。
- `acc-inv-reg-2`（某系列登记信息过期（来源停更）→ 浏览登记册 → 该系列标注「来源停更」与最后更新时间，不显示成正常在架）：`scripts/test-investment-research-stories.mjs --story us-inv-series-registry --scenario acc-inv-reg-2` 登记 5 个系列（3 在架 + 2 过期：`astock-legacy:000001_ma10` 显式 `source_status=stopped` last_updated=2026-09-30；`wind-old:shibor_on` last_updated=2026-10-01 距评估时刻 2026-12-29 超默认 30 天）→ `GET` 浏览 `active_count=3` / `stale_count=2`，两条过期系列均 `status=source_stopped`、`status_label=「来源停更」`、`stale=true`、`on_shelf=false` 且带最后更新时间（`stale_reason` 分别为 `source_stopped` / `stale_last_updated`）；`status=active` 只返回 3 条在架且不含任何过期系列；`status=stopped` 只返回 2 条且逐条带「来源停更」与最后更新时间；关键词过滤 `q=平安银行` 命中 2 条且停更系列仍保持「来源停更」与 `on_shelf=false`；自定义 `stale_after_days=5` 的 `custom:weekly_note` 在到期后标「来源停更」、`as_of=2026-12-23` 到期前为在架；负例自证（过期系列改成在架 / 标签改错 / 丢最后更新时间 / 从列表消失）同一判据均判红。

## 证据边界

- 本仓已有实现为纯内存登记册服务（`lib/investment-series-registry.js`）与 REST 面（`server/routes/investment-series-registry.js`，`server.js` 已注册），不采集上游数据、不重实现 fd-daas-mcp；场景判据在真实 loopback HTTP + 真实路由 + 真实 lib 上复跑，不依赖外部服务或凭据，也没有伪造线上回执。
- 判据使用 `now: () => 2026-12-29T03:00:00.000Z` 固定评估时刻，超期判定可复现；指标值与来源标识取蓝图 outcomes[0] 审计的示例系列（`000001_close` / `000300_close` / `000001_ma10` / `astock` 等）。
- 本 change 不改蓝图故事正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；不在本包内归档本 change。

## 非目标

- 不重复实现或改动 `lib/investment-series-registry.js`、`server/routes/investment-series-registry.js`、`lib/investment-series-registry.test.mjs`、`server/routes/investment-series-registry.test.js`（只核验并作为证据源引用）。
- 不改 `web/public/domains.json`、`market-catalog.json` 或任何前端页面。
- 不手改 `product-blueprints/investment-research.yaml` 中 `us-inv-series-registry` 的 `status`。

## Impact

- 文档/规格：`openspec/changes/investment-research-series-registry-evidence/*`、`product-blueprints/investment-research.yaml`（links + version 12 / history）。
- 验证：`scripts/test-investment-research-stories.mjs`（新增 2 条场景判据）；既有 `lib/investment-series-registry.test.mjs` 与 `server/routes/investment-series-registry.test.js` 无改动。