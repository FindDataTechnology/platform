---
stories:
  - us-inv-caliber-diff
---

# investment-research 口径差异对比故事证据：同一指标的对账与快报两口径并排看数值与差异，缺口径明示缺报不以零值顶替

## Stories

- `us-inv-caliber-diff` — 同一指标两口径差异可直接对比（r-inv-analyst / r-agent-builder）。

## Why

investment-research 蓝图里 `us-inv-caliber-diff`（acc-inv-cd-1 / acc-inv-cd-2）的判据载体已在仓内落地：`lib/investment-caliber-diff.js`（口径读数登记、对账/快报并排对比、差值计算、缺报判定）、`server/routes/investment-caliber-diff.js`（REST `/api/investment-research/caliber-readings` 与 `/api/investment-research/caliber-diff`，`server.js` 已注册）、`lib/investment-caliber-diff.test.mjs` 与 `server/routes/investment-caliber-diff.test.js` 均通过；但 `scripts/test-investment-research-stories.mjs` 尚未为这两条场景提供带 dotted id 的判据，蓝图故事没有 `links.changes`，也没有承载它的 change 与 `acceptance.yaml`，实时缺口扫描因此持续把它列为无载体故事（carrier gap）。

本 change 只做验收收口：对照两条 Given/When/Then 场景核验当前行为，补齐带 dotted id 的真实 loopback 场景探针、story-evidence change 与蓝图侧 `links.changes` 双侧登记；不重复实现口径对比逻辑、不改 `lib/investment-caliber-diff.js` 与 `server/routes/investment-caliber-diff.js`，不把故事 `status` 手改成 verified（保持 draft）。

## What Changes

1. `scripts/test-investment-research-stories.mjs`：新增 `us-inv-caliber-diff.acc-inv-cd-1` / `.acc-inv-cd-2` 两条场景判据——真实 `lib/investment-caliber-diff.js` + 真实 REST 路由经真实 loopback HTTP（`http.createServer` + `fetch`）登记对账与快报两个口径的读数后并排对比，逐字段断言两口径数值、差值（对账 − 快报）与各自出处/时点，并验证反向口径顺序；只登记一个口径时断言明示「该口径缺报」（`status=missing`、`value=null`、`message=「该口径缺报」`）、`comparable=false`、`delta=null`，不以零值参与对比，同时对照真实 0 读数仍可比；每条判据带负例自证（抹掉出处/时点、改错差值、把缺报写成 0/标成 present/算出差值使同一判据判红）。
2. 新增 `acceptance.yaml`：2 条 `command-succeeds` 场景声明，覆盖 `us-inv-caliber-diff.acc-inv-cd-1` 与 `us-inv-caliber-diff.acc-inv-cd-2`，target 指向上述探针命令，expect 为 `pass`。
3. 新增 `specs/investment-research-caliber-diff-evidence/spec.md`：锁定两条场景的判据口径与声明/蓝图双侧登记要求，并带实质 `## Purpose`。
4. `product-blueprints/investment-research.yaml`：为 `us-inv-caliber-diff` 登记 `links.changes: [investment-research-caliber-diff-evidence]`，version 13→14 并追加 history 说明；故事正文、acceptance 与 `status: draft` 保持不变。
5. 新增 `tasks.yaml` / `tasks.md`：记录本 change 的收口任务与可执行验证判据。

## 判据口径

- `acc-inv-cd-1`（某指标存在两个口径的读数 → 请求并排对比 → 返回两口径数值与差值，各自带出处与时点）：`scripts/test-investment-research-stories.mjs --story us-inv-caliber-diff --scenario acc-inv-cd-1` 经真实 loopback HTTP 向 `POST /api/investment-research/caliber-readings` 登记同一指标 `000001_close` 的对账口径 12.5（`source="fd-daas-mcp · alerts_get_series_latest"`、`as_of="2026-12-27"`）与快报口径 12.1（`source="投研快报 · 每日盘后"`、`as_of="2026-12-28T08:30:00+08:00"`）→ `GET /api/investment-research/caliber-diff?indicator=000001_close` 返回 `ok=true`、`schema=investment-caliber-diff/1`、`comparable=true`、`delta_definition="对账 − 快报"`、`delta=0.4`、`delta_abs=0.4`；`calibers` 两条分别带 `caliber=reconcile/flash`、`label=对账/快报`、`status=present`、`value=12.5/12.1`、各自非空 `source` 与 `as_of`；`POST /api/investment-research/caliber-diff` 同口径一致；指定 `calibers=快报,对账` 时 `delta=-0.4`、`delta_definition="快报 − 对账"`；负例自证（抹掉对账出处 / 抹掉快报时点 / 改错差值 / 清掉快报数值 / `comparable` 改 false）同一判据均判红。
- `acc-inv-cd-2`（某口径缺数据 → 对比 → 明示「该口径缺报」而非以零值参与对比）：`scripts/test-investment-research-stories.mjs --story us-inv-caliber-diff --scenario acc-inv-cd-2` 只登记对账口径 12.5 后经真实 loopback HTTP 对比 `000001_close` → 返回 200：`comparable=false`、`delta=null`、`delta_abs=null`、`delta_pct=null`，快报口径 `status=missing`、`present=false`、`missing=true`、`value=null`、`source=null`、`as_of=null`、`message=「该口径缺报」`，`missing` / `missing_calibers` 点名 `flash`，`missing_message` 明示「该口径缺报」且含「不以零值参与对比」，`summary` 含「快报：该口径缺报」「差值不计算」；响应中不出现缺报口径 `value:0` 或 `-12.5` / `12.5` 等把缺报当零算出的差值；反向只登记快报口径时明示对账缺报、双口径都缺报时逐条明示；对照真实 0 读数（`000300_close` 对账 0、快报 1.5）仍 `comparable=true`、`delta=-1.5`，证明 0 是有效读数而非缺报；负例自证（缺报值写成 0 / 缺报标成 present / 抹掉缺报文案 / `delta` 算出 0 或 12.5 / `comparable` 改 true / 缺报口径从 calibers 消失）同一判据均判红。

## 证据边界

- 本仓既有实现为纯内存口径读数登记与对比服务（`lib/investment-caliber-diff.js`）与 REST 面（`server/routes/investment-caliber-diff.js`，`server.js` 已注册），不采集上游数据、不重实现 fd-daas-mcp；场景判据在真实 loopback HTTP + 真实路由 + 真实 lib 上复跑，不依赖外部服务或凭据，也没有伪造线上回执。
- 判据使用固定评估时刻 `now: () => 2026-12-29T03:00:00.000Z` 与固定读数样本（对账 12.5、快报 12.1 等为登记入参，出处与时点由登记请求显式提供），结果可复现；示例指标 `000001_close` 与口径取值沿用既有 `lib/investment-caliber-diff.test.mjs` 的样本口径。
- 本 change 不改蓝图故事正文、acceptance 与 `status`（保持 `draft`，verified 由 Tide gate/verdict 按场景证据判定）；不在本包内归档本 change。

## 非目标

- 不重复实现或改动 `lib/investment-caliber-diff.js`、`server/routes/investment-caliber-diff.js`、`lib/investment-caliber-diff.test.mjs`、`server/routes/investment-caliber-diff.test.js`（只核验并作为证据源引用）。
- 不改 `web/public/domains.json`、`market-catalog.json` 或任何前端页面。
- 不手改 `product-blueprints/investment-research.yaml` 中 `us-inv-caliber-diff` 的 `status`。

## Impact

- 文档/规格：`openspec/changes/investment-research-caliber-diff-evidence/*`、`product-blueprints/investment-research.yaml`（links + version 14 / history）。
- 验证：`scripts/test-investment-research-stories.mjs`（新增 2 条场景判据）；既有 `lib/investment-caliber-diff.test.mjs` 与 `server/routes/investment-caliber-diff.test.js` 无改动。