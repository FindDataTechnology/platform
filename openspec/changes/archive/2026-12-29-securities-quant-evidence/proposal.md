---
lane: fix
stories:
  - us-sec-quant-evidence
---

# Change: securities-quant-evidence

## Why

`us-sec-quant-evidence`（量化工具带计算证据，结果可复核）已有仓内实现（`lib/securities-quant-evidence.js`、`server/routes/securities-quant.js` 与 `scripts/test-securities-trading-stories.mjs` 的 `acc-sec-5` / `acc-sec-6` 判据，来自 sprint-20261229-000715 的 pkt-094），但蓝图故事没有登记任何载体 change（`links.changes` 为空），也没有本 change 作为故事证据载体，Goal Loop 实时扫描仍把它判成 `no-carrier` 故事缺口。本 change 不重复大规模实现：补齐故事证据载体（`acceptance.yaml` 把两条验收场景绑定到可复跑命令、`spec.md` 锁住 evidence 口径与计数冲突不裁决边界），并在蓝图 `us-sec-quant-evidence` 登记 `links.changes: [securities-quant-evidence]`、升 version 8→9 与 history v9；故事 `status` 保持 `draft`，不手改 `verified`。

## Stories

- us-sec-quant-evidence — 量化工具带计算证据，结果可复核：调确定性量化工具（如 compute_sma），拿到计算步骤与参数，能复核口径。

## What Changes

- 新增 `openspec/changes/securities-quant-evidence/acceptance.yaml`：以 `command-succeeds` 将 `us-sec-quant-evidence` 的两条验收场景 `acc-sec-5` / `acc-sec-6` 绑定到 `node scripts/test-securities-trading-stories.mjs --story us-sec-quant-evidence --scenario acc-sec-5|acc-sec-6`（`expect: "pass"`）。
- 新增 `openspec/changes/securities-quant-evidence/specs/securities-quant-evidence/spec.md` 规格增量：锁住 `compute_sma` 返回 `value`/`params`/`warmup` 与含计算步骤（`label`）和参数（`source` 内 `window=N`）的六字段 `evidence`；调用者身份只来自注入请求上下文（`body.caller` 无效）；同输入逐字段确定性；越界数据点名拒绝；工具清单可读并把 `domains.json` 52 与 `market-catalog`「58 commercial tools」两读原样带出、`adjudicated=false` 不裁决；显式声明仓内口径器不等于 fd-quant 线上带日期真实回执、故事保持 `draft`。
- 蓝图 `product-blueprints/securities-trading.yaml`：在 `us-sec-quant-evidence` 故事上登记 `links.changes: [securities-quant-evidence]`，`version` 8→9，追加 `history` v9；不改故事正文、acceptance 文本与 `status: draft`。
- 新增 change 元数据与任务清单（`.openspec.yaml`、`proposal.md`、`tasks.md`、`tasks.yaml`），并补全 `docs/tide/sprints/sprint-20261229-032154/pkt-091-change-summary/instance.json`（doc-change-summary@1.0.0，`status=review`）。

## 判据口径（复用既有实现与探针，不新增产品行为）

- `acc-sec-5`：Given 调用者身份已注入（`user.email=quant@example.com`，`body.caller=spoof@evil.io` 不得覆盖）；When 经 REST `POST /api/securities-trading/quant/tools/compute_sma` 调 `compute_sma(dates 5 期, values [10,20,30,40,50], as_of=2026-01-05, window=3)`；Then 返回 `value=[null,null,20,30,40]`、`params.window=3`、`warmup.value=2`，`evidence` 3 条六字段（`evidence_id,label,value,unit,as_of,source`），`source=fd-quant:compute_sma(window=3)`，步骤读数 `value length=5 / value first=20 / value last=40`，`evidence_id` 唯一；同输入两次调用逐字段一致；`as_of=2026-01-03` 时 400 `FUTURE_DATA` 点名 `2026-01-04` 且不产出 `value`。
- `acc-sec-6`：Given `fd-quant` 在册（`market-catalog.json` 描述含「58 commercial tools」）且 `web/public/domains.json` 的 `securities-trading` 条目 `tools=52`；When 经 REST `GET /api/securities-trading/quant/tools` 读工具清单；Then 清单可读（`compute_sma/compute_ema/compute_rsi`，含 `name/group/description/params/evidence_steps/evidence_semantics`），`compute_sma` 参数说明 `window.default=20`、`as_of.required=true`，`evidence_semantics.fields` 为六字段并点明参数随 `source` 回带；`catalog_readings` 原样带出 `domains_json_tools=52` 与 `market_catalog_description="58 commercial tools"`，`conflict=true`、`adjudicated=false`，不裁决计数。

## Non-goals

- 不接 `fd-quant` 线上 MCP/REST 面，不伪造单工具带日期的真实调用回执，不把 `us-sec-quant-evidence` 改成 `verified`；
- 不改 `product-blueprints/securities-trading.yaml` 的故事正文、acceptance 文本与 `draft` 状态；
- 不改 `lib/securities-quant-evidence.js` / `server/routes/securities-quant.js` / `server.js` / `scripts/test-securities-trading-stories.mjs` 的产品逻辑（本次只补证据载体与关系登记）；
- 不触碰 `lib/rbac-host-routes.js` 与 `rbac/services/facet-host.json` 等并行包常改的宿主路由生成文件。

## Impact

- 文档/规格：`openspec/changes/securities-quant-evidence/*`、`product-blueprints/securities-trading.yaml`、`docs/tide/sprints/sprint-20261229-032154/pkt-091-change-summary/instance.json`。
- 代码：无新增/修改运行时代码；验证复用既有 `lib/securities-quant-evidence.test.mjs`（6 条）、`server/routes/securities-quant.test.js`（4 条，含真实 loopback HTTP）与 `scripts/test-securities-trading-stories.mjs`（`us-sec-quant-evidence.acc-sec-5|acc-sec-6`）。
- 无新增运行时依赖。
