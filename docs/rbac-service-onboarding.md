# RBAC 服务接入与合规机制（内部系统建设/维护 + 外部系统接入）

> 目标：不再靠「每个系统自觉接权限」。内部系统按同一份服务清单构建与维护，写路由漏接在提交前就红；
> 外部系统不改代码也能通过接入代理纳入统一裁决；智能体团队按 `rbac-onboarding` 模式 / Tide 七岗职责执行。

## 1. 单一契约：服务接入清单 `rbac/services/<service>.json`

一个业务服务（内部自建或外部接入）用一份 JSON 清单声明自己：

```json
{
  "schema": "rbac-service/v1",
  "service": "erp",
  "title": "ERP 供应链垂直 API",
  "domain": "erp",
  "kind": "external",
  "owner": "erp",
  "mode": "shadow",
  "rollout": { "stage": "shadow", "since": "2026-12-25", "target": "enforce" },
  "identity": { "require": false, "audience": "erp" },
  "upstream": { "baseUrlEnv": "ERP_VERTICAL_API_URL", "repo": "fd-erp-vertical-api" },
  "guard": { "unmatched": "deny" },
  "scan": {
    "repo": "fd-erp-vertical-api",
    "files": ["fd_erp_vertical_api/app.py"],
    "framework": "fastapi",
    "prefix": "/erp/supply-chain/v1",
    "exclude": ["/health", "/healthz", "/.well-known/*", "/metrics"]
  },
  "actions": [
    { "name": "orders-list", "title": "订单列表", "kind": "read", "method": "GET", "path": "/erp/supply-chain/v1/ue/orders" },
    { "name": "orders-create", "title": "创建订单", "kind": "create", "method": "POST", "path": "/erp/supply-chain/v1/ue/orders" }
  ],
  "roles": [
    { "id": "viewer", "title": "只读", "actions": ["orders-list"] },
    { "id": "operator", "title": "操作员", "actions": ["*"] }
  ]
}
```

约定（校验器 `lib/rbac-service-manifest.js` 只报错不静默修正）：

- **资源名**：`api:<service>/<action>`（`service` 与文件 `service` 字段一致；同一领域可有多个服务，例如 coding 工作区当前服务名 `acp-chat`，与 `lib/rbac-wire.js` 同口径）。
- **kind → 策略动作**：`read→read`、`create→create`、`update/write→update`、`delete→delete`、`call→call`；`kind=read` 的 POST（如价格预览）仍按 `read` 裁决。
- **actions**：动作名唯一、`method+path` 唯一；不允许通配路径；`{id}` 与 `:id` 视为同一路径参数，只差参数名判冲突。
- **roles**：`actions` 只能引用已声明动作或 `*`；`plan` 会按角色展开成可写入 `/api/rbac/policies` 的权限骨架。
- **mode**：`shadow`（裁决照常记录但不拦）→ `enforce`（拒绝返回 403 且业务 handler / 上游不执行）；`rollout.stage` 必须与 `mode` 一致。
- **identity**：最终态 `require: true` + `audience`；滚动期可先 `false`，切签票后再收紧。
- **guard.unmatched**：`deny` 时清单外的写请求直接 403 `RBAC_ROUTE_UNMAPPED`，不静默裸奔。
- **scan**：内部系统必配；`scan.repo` 为 `self` 时扫描当前仓库自身（如 `facet/acp-chat.js`），Express 挂载在 router 上的相对路径会按 `scan.prefix` 补齐后再匹配；声明仓内哪些源码文件需要巡检写路由覆盖。

## 2. 内部系统：构建与维护期保障

### 2.1 构建期闸（漏一条写路由就红）

```bash
node scripts/rbac-onboarding.mjs check --repos-root /Users/chengsishi/finddata
# 或 CI 单服务：
node scripts/rbac-onboarding.mjs check --service erp --json
```

- `lib/rbac-route-scan.js` 扫 FastAPI（`@app/@router.get/post/put/patch/delete`、`api_route(methods=[...])`）与 Express（`app/router.get/post/...`）。
- **清单外的 POST/PUT/PATCH/DELETE 路由 → exit 1**；`check` 输出点名 `METHOD path` 与源文件。
- 清单声明了源码里找不到的路由 → 警告（防清单漂移）；GET 未声明 → 警告（读面可分批，写面必须一步到位）。
- 新增业务路由的正确顺序：先改清单 → 挂闸 → 写策略 → `check` 绿 → 再合并；不允许先上线后补权限。

### 2.2 运行时闸（按清单执行，服务内不写死权限）

Express：

```js
import { createManifestBusinessGate } from "./lib/rbac-business-api.js";
import manifest from "./rbac/services/erp.json" with { type: "json" };

app.use(createManifestBusinessGate({
  manifest,
  authorize: ({ principal, action, resource, args, context }) =>
    createFacetAuthzClient({ baseUrl: process.env.FACET_URL }).authorize({ principal, action, resource, args, context }),
  envFromRequest: (req) => ({ tenant: req.get("x-tenant") ?? "" }),
}));
```

行为：

| 情况 | 结果 |
| --- | --- |
| 清单内路由 + 裁决 allow | 放行，响应带 `x-rbac-verdict` |
| 裁决 deny + `mode=enforce` | 403 `RBAC_DENIED`（带 `resource/action/policyId/reason`），handler 不执行 |
| 裁决 deny + `mode=shadow` | 放行，响应带 `x-rbac-verdict: deny`、`x-rbac-mode: shadow` |
| 清单外写路由 + `guard.unmatched=deny` | 403 `RBAC_ROUTE_UNMAPPED` |
| 无凭证 / 凭证非法 | 401 `RBAC_IDENTITY_REQUIRED` / `RBAC_IDENTITY_INVALID`（带 `reasonCode`），不回退 |
| 裁决点异常 | 上抛 5xx / 由上层兜底，不放行 |

上下文：`args` = query + 路径参数 + body；条件可写 `args.amount`、`resource.path`、`env.tenant`、`meta.channel` 等（五根见 `docs/rbac-rule-layer.md` §2）。

### 2.3 维护期

- 改任何业务写路由，必须同步清单；CI 跑 `rbac-onboarding check` + RBAC 测试。
- 改策略 / 条件走 `/api/rbac/policies`，#/rbac 可查、可撤；撤销下一请求即生效。
- 规则层语义改动必须跑 `node scripts/rbac-replay.mjs run`（31 条冻结语料不能退化）。

## 3. 外部系统：不改代码也能接入（RBAC 接入代理）

适用：ERP 垂直 API、投研 API 等已有/外部服务，短期无法内部改造鉴权，或需要统一收口入口。

```
调用方 ──(签名凭证)──> scripts/rbac-proxy.mjs ──POST /api/rbac/authorize──> Facet 统一裁决点
                              │ 放行才转发（剥离入口凭证）
                              └──────────────> 上游业务服务
```

启动：

```bash
RBAC_IDENTITY_SECRET=… ERP_VERTICAL_API_URL=http://127.0.0.1:8090 \
  node scripts/rbac-proxy.mjs --manifest rbac/services/erp.json \
    --facet http://127.0.0.1:3155 --port 3190
# 多服务：--manifest rbac/services（目录，上游按各清单 upstream.baseUrlEnv 取）
# 全领域一服务一端口（推荐，避免 /api/v1 等重叠路由互相抢占）：
#   RBAC_IDENTITY_SECRET=… node scripts/rbac-proxy.mjs --manifest rbac/services --fleet --base-port 3190
#   （只启动设置了 upstream.baseUrlEnv 的服务，缺环境的打印 RBAC_PROXY_FLEET_SKIP，不会假装 ready）
# 不改清单临时切 enforce：--mode enforce
```

行为：

- 路由匹配用同一份清单；`/health`、`/healthz` 本地健康响应；清单外写请求 403 `RBAC_ROUTE_UNMAPPED`。
- 代理把 `x-rbac-identity` / `Authorization: Bearer rbac1.…` 原样转给 Facet 验签（不自己把裸头当可信身份）；Facet 以凭证主体裁决并落 `rbac_decisions`（`channel=business-api:<service>`）。
- 裁决点不可达 / 返回缺 `decision` → 503 `RBAC_UNAVAILABLE`，**不转发上游**（fail-closed）。
- 放行后转发，剥离入口 RBAC 凭证头（避免泄露给上游），注入 `x-rbac-verdict` / `x-rbac-mode` / `x-rbac-principal` / `x-rbac-resource`。
- 拒绝（enforce）→ 返回 403 `RBAC_DENIED`，上游请求不发生；`shadow` → 照常转发并带 `x-rbac-mode: shadow`、`x-rbac-verdict: deny`。
- 上游返回原样透传；上游不可达 → 502 `RBAC_UPSTREAM_ERROR`。

> 若外部系统愿意轻改造，也可以不挂代理：直接按 `lib/rbac-business-api.js` 的 `createFacetAuthzClient` 在动作前调 `POST /api/rbac/authorize`，请求头带自身签名主体凭证；语义与代理一致。

## 4. `shadow → enforce` 切换流程（每个领域照抄）

1. **声明清单**：`node scripts/rbac-onboarding.mjs scaffold --service <name> --domain <d> --kind internal|external --owner <o>`，补全 actions / roles / scan / upstream；`check` 绿。
2. **角色落策略**：`node scripts/rbac-onboarding.mjs plan --service <name> --json` 产出扁平策略骨架（每条一个 `resource`+`actions`，可直接 POST `/api/rbac/policies`）；由管理员确认后写库（CLI 不自动落库）。
3. **入口与身份**：外部系统挂 `rbac-proxy`，内部系统挂 `createManifestBusinessGate`；保持 `mode=shadow`，先跑通签票（`identity.require` 可视调用方改造进度最后收紧）。
4. **影子观察**：看 `/api/rbac/decisions` 里 `channel=business-api:<service>` 的 deny/allow 与参数是否符合预期；误拒先改策略，不改裁决内核。
5. **切 enforce**：把清单 `mode` 与 `rollout.stage` 改为 `enforce`（记录日期）并重启服务/代理；用「未授权写 403 且业务数据不变」「授权读 200」「撤销策略下一请求即拒」三条实证收口。
6. **回滚**：把清单改回 `shadow`（或代理 `--mode shadow`）；策略撤销即时生效，无需重启 Facet。

> **CLI 边界**：`rbac-onboarding` 的 `list / check / plan / domains` 只做体检与计划（不改清单、不写库）；`plan` 只输出策略骨架，**不自动写策略库**；`scaffold` 只新建一份默认 `mode: "shadow"` 的清单骨架且不覆盖已有文件；**任何命令都不自动把清单 `mode` 切 `enforce`**。策略落库与 `shadow → enforce` 切档必须由管理员 / steward 确认并留实证后人工执行。

## 5. 智能体团队 / 模式 / Tide 岗位

### 5.1 模式：`rbac-onboarding` 技能（装在 `tide-guide` pack）

`packs/tide-guide/skills/rbac-onboarding/SKILL.md` 是给智能体团队的执行口径：识别场景（新服务接入 / 维护存量 / 外部接入 / 切档）→ 读清单与文档 → 跑 `check` → 补清单/挂闸/挂代理 → 跑单测与实证 → 交证据。

故事场景证据载体：`openspec/changes/archive/2026-12-29-agent-rbac-onboarding-mode-evidence`（2026-12-29 收尾归档；`us-rbac-onboarding-mode` 的 A1 技能声明一致 / A2 接入链·七岗·DoD·CLI 只读边界 / A3 首批清单与全领域体检），可复跑回归 `packs/tide-guide/test-skills.test.mjs` + `test/rbac-onboarding-workflow.test.mjs` + `test/rbac-onboarding.test.mjs`。

### 5.2 复用 Tide 七岗（不新增岗位）

| 岗位 | 在这套机制里的职责 | 产出 / 判据 |
| --- | --- | --- |
| planner | 把「某领域接入/切 enforce」拆成卡：清单、策略、入口、验证、切档 | 每张卡带所属服务清单路径与验收命令 |
| implementer | 新增/维护 `rbac/services/<service>.json`，挂 `createManifestBusinessGate` 或 `rbac-proxy`，补角色模板 | `rbac-onboarding check` 绿；未声明写路由 0 条 |
| reviewer | 对拍规则：资源命名、写路由全覆盖、无服务内自造鉴权、条件写进统一策略、fail-closed 分支齐全 | 逐条 must-fix / should-fix；不接受「先上线后补权限」 |
| verifier | 跑 `check` + RBAC 单测 + 代理/闸实证：未授权写 403 且上游/账簿不变、授权读 200、shadow 带标志、裁决点挂了 503 | 命令 + 真实输出 + 决策日志（`channel=business-api:<service>`） |
| steward | 唯一允许把 `mode` 从 shadow 改 enforce 的门；改前核对 verifier 证据与合法来源 | 清单 `rollout.stage=enforce` + 记录到 fix-log / 台账 |
| proposer | 领域蓝图里补/改相关用户故事（如 ERP/投研/Coding 接入验收） | 蓝图 story 与清单对齐 |
| dispatcher | 按卡派发；未通过 `check` 的卡不进入合并批次 | 派发记录 / 不派红卡 |

### 5.3 领域接入完成定义（DoD）

- 清单入库且 `rbac-onboarding check --service <name>` 通过；
- 入口接闸/代理，shadow 或 enforce 档位与 `rollout.stage` 一致；
- 角色策略已落库（或明确记录由哪个管理员动作落库），撤销可即时生效；
- 实证留档：授权读 200、未授权写 403（业务数据/上游未被触碰）、非法凭证 401、裁决点故障 503；
- 蓝图 story 状态与 fix-log / 台账记录同步；生产切 enforce 另行按发布流程走。

## 6. 全领域清单现状（2026-12-29 快照）

`rbac/domains.json` 覆盖 17 个产品域 + 13 个能力域共 30 个领域：**18 个 http-api、4 个 mcp-surface、6 个 platform-host、2 个 no-api**，`node scripts/rbac-onboarding.mjs domains` 校验 30/30 登记齐备。当前 **22 份服务清单、2272 个动作（全部 enforce）**；本机 `finddata` 布局实测 `RBAC_ONBOARDING_CHECK OK services=22 actions=2272 errors=0 warnings=2`（2 条为环境性告警：`facet-host` 内部系统未配 scan、本机未检出 `zhiyantai-internal` 扫描仓；19 个可扫描服务全部 covered=routes，无 uncoveredWrites/staleActions）。每份清单均由 `scaffold` 以 `mode: "shadow"` 起步，再按各领域 enforce 试点 story 切到下表所示档位（新增领域/脚手架仍默认 `shadow` 起步）：

| 服务 | 领域 | 类型 | 档位 | 动作 | 扫描/入口 |
| --- | --- | --- | --- | --- | --- |
| `erp` | erp | external | **enforce**（2026-12-25 试点） | 154（app.py + faces.py + trade.py 供应链全量） | `fd-erp-vertical-api` 154/154；入口 `rbac-proxy`；`identity.require=true` |
| `agriculture` | erp | external | **enforce**（2026-12-25） | 18（农业垂直） | `agriculture_face.py` 18/18；入口 `rbac-proxy`；`identity.require=true` |
| `restaurant` | erp | external | **enforce**（2026-12-25） | 24（餐饮垂直） | `restaurant_face.py` 24/24；入口 `rbac-proxy`；`identity.require=true` |
| `hotel` | erp | external | **enforce**（2026-12-25） | 5（酒店垂直） | `hotel_face.py` 5/5；入口 `rbac-proxy`；`identity.require=true` |
| `ecommerce` | ecommerce | external | **enforce**（2026-12-25） | 74（storefront + trade） | `fd-erp-vertical-api` 74/74（FastAPI）；`identity.require=true` |
| `facet-host` | facet | internal | **enforce**（2026-12-26） | 992（481 写 + 511 读，宿主 `/api/*` 路由自动收编） | 宿主内建 `rbacMiddleware` + `lib/rbac-host-routes.js` 生成表；`scripts/rbac-host-wire-gen.mjs` 守护生成物（`--check` 输出 `HOST_WIRE_CHECK OK HOST_WIRE actions=992 writes=481 reads=511`）；`identity.require=true` |
| `shop-directory` | ecommerce | external | **enforce**（2026-12-25） | 4（商城目录） | `fd_shop_directory/app.py` 4/4；入口 `rbac-proxy`；`identity.require=true` |
| `research` | investment-research | external | **enforce**（2026-12-25，REST façade 试点） | 9（系列/取数/告警/看板） | 窄 REST façade `scripts/rbac-research-upstream.mjs` 读写 DAAS SQLite 副本（隔离、不写原库）；`identity.require=true`；角色 viewer/alert_operator/dashboard_editor/analyst/admin；本地栈 9/9 角色隔离实证通过 |
| `paper-trading` | securities-trading | external | **enforce**（2026-12-25） | 43（账户/订单/策略/分组/行情） | `fd-paper-trading` 43/43（真实 SQLite 迁移 + JWT）；`identity.require=true` |
| `lex` | serious-text / legal-text | external | **enforce**（2026-12-25） | 68（控制台/后台/计量/分发/案件/电子签） | `fd-lex` 68/68（FastAPI + SQLite + X-Admin-Token）；`identity.require=true` |
| `shilun` | serious-text / legal-text | external | **enforce**（2026-12-25） | 16（公文/核验/校对/检索） | `fd-shilun` 16/16（FastAPI）；`identity.require=true` |
| `zhengxin` | gov-politics | external | **enforce**（2026-12-25） | 21（理解卡/闭环/态势/判断 + solution-ops 运维只读面） | `fd-zhengxin` 21/21（FastAPI）；`identity.require=true` |
| `zhesi` | gov-politics | external | **enforce**（2026-12-25，含业务角色隔离实证） | 20（立场卡/综合/循环/契约） | `fd-zhesi` 20/20（FastAPI + 业务 Bearer token1）；`identity.require=true`；角色 debater/synthesis_editor/grant_operator；本地栈 6/6 角色隔离实证通过 |
| `juchuang` | video-creation / video-generation | external | **enforce**（2026-12-25） | 77（剧本/流水线/账本/质量/内核） | `fd-juchuang` 77/77（FastAPI）；`identity.require=true` |
| `wanxing` | wanxing / wanxing-runtime | external | **enforce**（2026-12-25） | 86（对话/控制台/部署/任务/A2A/设备/邮箱） | `fd-wanxing` 86/86（Node/Express facade）；`identity.require=true`；控制台写接口另需 Logto 部署者身份 |
| `knowledge` | document-processing | external | **enforce**（2026-12-25） | 52（知识页/检索/审核/发布） | `fd-knowledge` 52/52（Express 正则参数规范化）；`identity.require=true` |
| `open-data-control` | crawl-platform | external | **enforce**（2026-12-25） | 9（scope / edge 控制面） | `fd-open-data-mcp` 9/9（FastAPI + SQLite + SCOPE_API_TOKEN）；`identity.require=true` |
| `wire` | data-intelligence | external | **enforce**（2026-12-25） | 285（数据集/实体/数据面/市场/管线/质量/溯源） | `fd-wire` 285/285（FastAPI + 现成 SQLite）；`identity.require=true` |
| `edu-lti` | education | external | **enforce**（2026-12-25） | 3（LTI 登录/launch/深链） | `fd-industry-data` 3/3（FastAPI LTI）；`identity.require=true` |
| `file-service` | artifact-studio | external | **enforce**（2026-12-25） | 10（上传/确认/下载/回收站/配额） | `fd-file-service` 10/10（FastAPI）；`identity.require=true` |
| `acp-chat` | coding-workspace | internal | **enforce**（宿主内建强制，不走代理） | 45（28 写 + 17 读） | `facet/acp-chat.js` 45/45（`scan.repo=self`）；运行时 `rbacMiddleware` + wire 表；不依赖清单 rollout |
| `zhiyantai` | law-workbench | external | **enforce**（2026-12-26） | 252（126 写 + 126 读） | `zhiyantai-internal` 25 个路由文件；本机缺该仓时 check 告警跳过扫描；`identity.require=true` |

> 非 HTTP 领域不是「漏了」，而是已在 `rbac/domains.json` 写明归宿：`data-ontology` / `bench` / `marketing` / `yongyi-memory` 走 MCP 工具面（MCP RBAC 统一裁决）；`serious-social` / `facet` / `yizuo-platform` / `zhiyu-communication` / `yizuo-cluster` / `tide-orchestration` 属平台宿主面（`rbacMiddleware` / 统一交流内核 / 基础设施）；`commitment-market` / `service-desk` 本地尚无独立 HTTP 业务仓，未来起 API 前必须先补服务清单。宿主内仍可能有未入清单的独立路由，下一阶段按同一 `rbac/services/` 契约逐服务补齐。

### 6.1 全领域扩展怎么复跑

- **领域注册表**：`rbac/domains.json` 每个领域写 `status`（`http-api | mcp-surface | platform-host | no-api`）、绑定的服务清单、或 `surfaces`（入口 + 理由）；新增领域/服务必须同步登记，不能静默。
- **源配置**：`rbac/onboarding-sources.json` 记录每个服务对应哪个 fd-* 仓、哪些路由文件（或 `roots` 自动发现）、FastAPI/Express、挂载前缀、`prefixMode`、排除项与 `upstream.baseUrlEnv`。
- **清单同步**：`node scripts/rbac-domain-sweep.mjs --repos-root /Users/chengsishi/finddata` 扫真实路由生成/合并清单：同 `METHOD + path` 保留人工 name/title/kind（`:id` 与 `{id}` 视为同一路径参数），只补新路由、不删既有动作；已有清单的 `kind/mode/rollout/identity/guard/upstream` 与既有角色原样保留（已切 enforce 的服务复跑不会被降级，复跑幂等）；新动作按 `viewer=读 / operator=非删除写 / admin=*` 入角色；写面不合规直接失败。默认 `--repos-root` 取 `RBAC_REPOS_ROOT` 或仓库上级目录；本机未检出的仓用 `--allow-missing-repos` 只告警跳过并保留其现有清单。
- **运行时启动**：`node scripts/rbac-proxy.mjs --manifest rbac/services --fleet --base-port 3190 --facet http://127.0.0.1:3155` 每个清单一端口；缺 `*_API_URL` 的服务显式 `RBAC_PROXY_FLEET_SKIP`，不会假 ready。内建服务（`acp-chat`）不走代理，由宿主中间件兜底。

### 6.2 首个 enforce 试点：ERP（2026-12-25）

ERP 是本机制第一个走完 `shadow → enforce` 的真实领域，不再用桩上游：

1. **真实上游**：本机用 `fd-erp-vertical-api` 虚拟环境启动真实 FastAPI（`127.0.0.1:8102`），租户 `pilot_tenant`，内核库为本机共享 PG 5432 上独立逻辑库 `erp_rbac_pilot`（schema `tenant_pilot_tenant`，`migrate` 24/24）。
2. **角色策略落库**：按 `rbac-onboarding plan --service erp --json` 的扁平骨架，由 `owner@local` 写入 400 条角色策略（`viewer` 92 / `operator` 154 / `admin` 154），全部 `mode=enforce`。撤销后重新 POST 同一 ID 可恢复。
3. **shadow 观察**：`viewer` 读 `pagesets` → `200, x-rbac-verdict=allow, x-rbac-mode=shadow`；`viewer` 写 `cart/lines` → 仍转发上游且响应带 `x-rbac-verdict=deny, x-rbac-mode=shadow`；`operator` 写 `se/leads` → `allow` 且真实落库。`/api/rbac/decisions` 的 `channel=business-api:erp` 可逐条核对。
4. **切 enforce**：`rbac/services/erp.json` 的 `mode`/`rollout.stage` 改为 `enforce`，`identity.require` 改为 `true`；重启代理后 `/health` 返回 `mode=enforce`，`rbac-onboarding check --service erp` → `services=1 actions=154 errors=0 warnings=0`（扫描 154/154）。
5. **三项实证（真实 ERP 上游）**：
   - **授权读 200**：`viewer` `GET /erp/supply-chain/v1/se/leads` → `200`，`x-rbac-verdict=allow`，`x-rbac-mode=enforce`，返回 `total=1`。
   - **未授权写 403 且业务数据不变**：`viewer` `POST /erp/supply-chain/v1/se/leads` → `403 RBAC_DENIED`（`reason=岗位声明收窄…`），再读线索仍为 `total=1`、无被拒线索；`operator` 同写 → `200 allow`，线索增为 `total=2`（证明不是上游本身坏）。
   - **撤销下一请求即拒，恢复即放行**：撤销 `erp-viewer-get-erp-supply-chain-v1-se-leads` → 下一请求立即 `403`；重新写入同 ID 策略 → 下一请求恢复 `200`。
6. **附带上线修复**：真实代理实测发现 `executeProxyRequest` 只回传上游响应头，导致入口看不到 `x-rbac-verdict/mode/principal/resource`（文档此前承诺有）；已让代理剥离上游伪造的 `x-rbac-*` 并回填本次裁决头，补 E2E 断言。另验证无凭证 `401 RBAC_IDENTITY_INVALID`、未映射写 `403 RBAC_ROUTE_UNMAPPED`。
7. **仍待**：`viewer/operator/admin` 通用角色保留作兜底，真实业务角色（销售/采购/仓管/财务）已在 6.18 落清单并实证；其余 19 份清单的逐条业务角色确认按「先观察再切」继续；宿主 facet/platform 自身路由入清单；生产发布按 `paas-release + fix` 等 cheap-7 恢复。
8. **复跑（2026-12-28 实测）**：`node scripts/rbac-erp-acceptance.mjs`（真起本机 `fd-erp-vertical-api` 8141 + 独立 Facet 3178 + rbac-proxy 3213；租户 `pilot_tenant` / 逻辑库 `erp_rbac_pilot`，迁移 24 条，数据目录隔离在 `/tmp/rbac-erp-acceptance`；先 400 条核心策略 + `--mode shadow`，再切 enforce 按清单重启，结束恢复 enforce 态）输出 `ERP_ENFORCE_ACCEPTANCE 15/15 passed`：shadow viewer GET 200 allow、viewer POST 转发上游 200 verdict=deny mode=shadow、operator POST 200 allow 真实落库、`rbac_decisions` 有 `channel=business-api:erp` 记录；enforce 400 条核心策略生效（viewer 92 / operator 154 / admin 154）、viewer 读 200 allow、viewer 未授权写 403 `RBAC_DENIED` 且业务数据不变、operator 写 200 allow 落库、无凭证 401 `RBAC_IDENTITY_INVALID`、清单外写 403 `RBAC_ROUTE_UNMAPPED`、撤销读策略下一请求 403、恢复同 ID 下一请求 200、入口保留 `x-rbac-verdict/mode/principal/resource`、`rbac-onboarding check --service erp` → `actions=154 errors=0 warnings=0`（`scan=154/154`）。契约测试 `node --test test/rbac-erp-enforce.test.mjs`（4/4，含真 HTTP 伪上游同名 `x-rbac-*` 头不覆盖回归）；缺真实上游/逻辑库时脚本输出 `BLOCKED(needs-environment)` 并退出 2。故事证据载体 `openspec/changes/agent-rbac-erp-enforce-evidence`（`links.changes` + acceptance A1/A2/A3）。

### 6.3 第二/三/四个 enforce 领域：农业 · 餐饮 · 酒店（2026-12-25）

三个垂直面与 ERP 共用同一真实上游 `fd-erp-vertical-api`，但各自是独立服务清单、独立上游路由前缀与独立审计通道（`business-api:agriculture` / `business-api:restaurant` / `business-api:hotel`）。用同一个 fleet 代理一次编排四个端口：`--ports agriculture=3190,hotel=3191,restaurant=3192,erp=3193`。

- **策略落库**：`plan --service <svc> --json` 生成并写入 117 条角色策略（agriculture 46 / restaurant 59 / hotel 12），均 `mode=enforce`。
- **shadow 观察**：viewer 读 200 allow；viewer 写被转发上游且带 `x-rbac-verdict=deny, x-rbac-mode=shadow`（农业建了 1 个 base、餐饮建了 1 个会员、酒店写了 12-26 的 3 间房态）；operator 写 allow 且真实落库。
- **切 enforce + 三项实证（真实上游）**：
  - **农业**：viewer `GET /erp/agriculture/v1/master/base` 200 allow（total=2）；viewer `POST master/base` 403 `RBAC_DENIED`（再读仍 total=2，无被拒档案）；operator 同写 200 allow（total=3）。
  - **餐饮**：viewer `GET /erp/restaurant/v1/members` 200 allow（total=2）；viewer `POST members` 403 `RBAC_DENIED`（再读仍 total=2，无 `13800000003`）；operator 同写 200 allow（total=3，出现 `13800000004`）。
  - **酒店**：viewer `GET /erp/hotel/v1/availability?...day=2026-12-28` 200，`data=0`；viewer `POST availability qty=7` 403 `RBAC_DENIED`（再读仍 `data=0`）；operator 同写 200 allow（再读 `data=7`）。
  - **撤销即时拒**：分别撤销 `agriculture-viewer-get-erp-agriculture-v1-master-kind`、`restaurant-viewer-get-erp-restaurant-v1-members`、`hotel-viewer-get-erp-hotel-v1-availability` → 下一请求均立即 403；重新 POST 同 ID → 下一请求恢复 200 allow。
- **当前 enforce 覆盖**：`erp`、`agriculture`、`restaurant`、`hotel` 共 4/20 个服务清单；其余 16 个仍 shadow（时为 2026-12-25 口径）。
- **复跑**：`node scripts/rbac-erp-verticals-acceptance.mjs`（真起同一真实上游 `fd-erp-vertical-api` 8150 + Facet 3184 + `rbac-proxy --fleet` 3219/3220/3221；逻辑库 `erp_rbac_pilot` 隔离租户 `erp_verticals_rbac` + tide 隔离 schema `erp_verticals_acceptance`，落库 117 条核心角色策略 agriculture 46 / restaurant 59 / hotel 12，岗位声明带团队前缀满足岗位 ⊆ 团队保存期校验；先 `--mode shadow` 再按清单 enforce，输出 `ERP_VERTICALS_ACCEPTANCE 22/22 passed`：shadow viewer 读 200 allow、viewer 写转发上游且 `x-rbac-verdict=deny`/`x-rbac-mode=shadow` 并落库、operator 写 200 allow 且落库、三服务各有 `business-api:<service>` 审计通道；enforce 授权读 200 allow、viewer 未授权写 403 `RBAC_DENIED` 且再读业务数据不变、operator 写 200 allow 落库、逐服务撤销读策略下一请求 403 / 恢复同 ID 下一请求 200 allow、无凭证 401；onboarding 三服务 check 18/24/5 actions、scan 全满、errors=0 warnings=0，全量 check errors=0 且 enforce 含 `erp/agriculture/restaurant/hotel`——当前 main 已扩到 22 份清单 / 2177 动作，蓝图成文时 20 份 / 1016 动作，另本机缺 `zhiyantai-internal` 扫描仓留 1 条环境 warn）；契约测试 `node --test test/rbac-erp-verticals-enforce.test.mjs`。
- **复跑（2026-12-29，收口验收 + 故事证据载体）**：`node scripts/rbac-erp-verticals-acceptance.mjs` → `ERP_VERTICALS_ACCEPTANCE 22/22 passed`（真起 fd-erp-vertical-api 8150 + Facet 3184 + rbac-proxy fleet 3219/3220/3221，隔离 schema `erp_verticals_acceptance` 与租户 `erp_verticals_rbac` 结束清理）；`node --test test/rbac-erp-verticals-enforce.test.mjs` → tests 4 / pass 4 / fail 0；单服务 `check --service agriculture|restaurant|hotel --repos-root /Users/chengsishi/finddata` → `services=1 actions=18/24/5 errors=0 warnings=0`（scan 18/18 · 24/24 · 5/5）；全量 `check --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=22 actions=2266 errors=0 warnings=2`（2 条为环境性告警：facet-host 内部系统未配 scan、本机缺 `zhiyantai-internal` 扫描仓；22 份清单全部 enforce 含 `erp/agriculture/restaurant/hotel`）。故事证据载体 `openspec/changes/agent-rbac-erp-verticals-enforce-evidence`（`links.changes` + acceptance A1/A2/A3，`status: ready` 由 Tide gate 按证据结算）。

### 6.4 跨仓库 enforce 试点：店目录 fd-shop-directory（2026-12-25）

前四个 enforce 都来自 `fd-erp-vertical-api`；店目录是**独立仓库、独立进程、独立数据文件**，用来验证机制不依赖 ERP 同仓：

- 真实上游：`fd-shop-directory` 跑在 `127.0.0.1:8103`（数据 `/tmp/shop-directory-rbac.jsonl`，`SHOP_DIRECTORY_WRITE_TOKEN` 为原有业务写令牌）；`rbac-proxy` 3194 只做 RBAC 裁决，业务令牌仍由上游自己校验（两层正交）。
- 策略落库：`plan --service shop-directory --json` 写入 10 条角色策略（viewer 2 / operator 4 / admin 4）。
- shadow 观察：viewer `GET /directory/shops` 200 allow；viewer `POST /directory/shops` 带有效业务写令牌仍转发上游且 `x-rbac-verdict=deny, x-rbac-mode=shadow`（真实登记了 `shadow-blocked`）；operator 同写 200 allow（登记 `shadow-allowed`）。
- 切 enforce（`rbac/services/shop-directory.json` `mode/rollout.stage=enforce`、`identity.require=true`）后：
  - viewer `GET /directory/shops` 200 allow（tenants=`shadow-blocked, shadow-allowed`）；
  - viewer `POST /directory/shops` → 403 `RBAC_DENIED`；再读仍 2 条、无 `enforce-blocked`；
  - operator `POST` → 200 `created`；再读 3 条、出现 `enforce-allowed`；
  - 撤销 `shop-directory-viewer-get-directory-shops` → 下一 GET 立即 403；重新 POST 同 ID → 下一 GET 恢复 200 allow。
- 当前 enforce 覆盖：`erp`、`agriculture`、`restaurant`、`hotel`、`shop-directory` 共 5/20。
- **复跑（2026-12-28，独立验收脚本）**：`node scripts/rbac-shop-directory-acceptance.mjs`（真起独立仓库 fd-shop-directory 8103（隔离 JSONL 数据文件 + 原有 `SHOP_DIRECTORY_WRITE_TOKEN` 业务写令牌）+ Facet 3182 + rbac-proxy 3194，在 tide 库隔离 schema `shop_directory_acceptance` 落团队授权 `shop-directory-acceptance` + viewer 2 / operator 4 / admin 4 共 10 条核心策略，走 shadow → enforce，实测 `SHOP_DIRECTORY_ENFORCE_ACCEPTANCE 14/14 passed`：shadow viewer GET 200 allow / 无 RBAC 凭证 401 / viewer 带有效业务写令牌 POST 仍转发上游 200 并落 `shadow-blocked`（`x-rbac-verdict=deny, x-rbac-mode=shadow`）/ operator POST 200 落 `shadow-allowed`；enforce viewer GET 200 allow（2 条影子登记）/ viewer POST 403 `RBAC_DENIED` 且目录仍 2 条无 `enforce-blocked` / operator POST 200 `created` 落 `enforce-allowed` 且再读 3 条 / 无 RBAC 凭证 401 / RBAC 放行但缺业务写令牌上游仍 403 `WRITE_DENIED`（两层鉴权正交）/ 撤销 viewer 读策略下一 GET 403、恢复同 ID 下一 GET 200 allow）；契约测试 `node --test test/rbac-shop-directory-enforce.test.mjs`（4/4）；`node scripts/rbac-onboarding.mjs check --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=22 actions=2177 errors=0 warnings=1`（`shop-directory [external/enforce] actions=4 roles=5 scan=4/4 routes`；1 条 warning 为 `zhiyantai-internal` 扫描仓不在本机，不涉及 shop-directory）。
- **复跑（2026-12-29，收口验收 + 故事证据载体）**：`node scripts/rbac-shop-directory-acceptance.mjs` → `SHOP_DIRECTORY_ENFORCE_ACCEPTANCE 14/14 passed`（真起 fd-shop-directory 8103 + Facet 3182 + rbac-proxy 3194，隔离 schema `shop_directory_acceptance` 落 10 条核心策略并走 shadow → enforce，结束 drop）；`node --test test/rbac-shop-directory-enforce.test.mjs` → 4/4 pass（A3 判据加固：全量 check 只按 `shop-directory.json` 自身 error/warning 归属，不被其它服务上游漂移连坐，并补单服务 check 断言）；`node scripts/rbac-onboarding.mjs check --service shop-directory --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=4 errors=0 warnings=0`（`scan=4/4 routes`）；全量 check 当前 `services=22 actions=2236 errors=1 warnings=2`（22 份清单全部 enforce 含 `erp/agriculture/restaurant/hotel/shop-directory`，`shop-directory` 行零 error 零 warning；唯一 error 为无关的 `knowledge.json` 漏声明 fd-knowledge 新增删除路由，warnings 为 facet-host 内部扫描提示与 `zhiyantai-internal` 扫描仓缺失）。故事证据载体 `openspec/changes/agent-rbac-shop-directory-enforce-evidence`（2026-12-29 收口；`links.changes` + acceptance A1/A2/A3，`status: ready` 由 Tide gate 按证据结算）。

### 6.5 跨仓库 enforce 试点：知识库 fd-knowledge（2026-12-25）

`fd-knowledge` 是 Node/Express、零依赖 SQLite 模式的独立仓库，用来验证代理机制在 Node 服务上同样成立：

- 真实上游：`node src/cli.js serve --port 8104 --data-dir /tmp/knowledge-rbac-pilot`（空知识包起步）；`rbac-proxy` 3195。
- 策略落库：`plan --service knowledge --json` 写入 122 条角色策略（viewer 23 / operator 47 / admin 52；2026-12-29 fd-knowledge 新增 DELETE `/api/knowledge/pages/{id}/artifacts/:sha256` 后 admin 模板 +1，动作 52）。
- shadow 观察：viewer `GET /api/knowledge/health` 200 allow；viewer `POST /api/knowledge/pages` 转发上游且 201 + `x-rbac-verdict=deny, x-rbac-mode=shadow`（影子建了 `shadow-blocked-know`）；operator 写 201 allow（`shadow-allowed-know`）。
- 切 enforce 后：
  - viewer `GET /api/knowledge/health` 200 allow（`conceptCount=2`）；
  - viewer `POST /api/knowledge/pages` → 403 `RBAC_DENIED`；再查 `pages` 仍只有两条影子页、无 `enforce-blocked-know`；
  - operator `POST /api/knowledge/pages` → 201（`enforce-allowed-know`）；再查共 3 页；
  - 撤销 `knowledge-viewer-get-api-knowledge-health` → 下一 GET 立即 403；重新 POST 同 ID → 下一 GET 恢复 200 allow。
- 当前 enforce 覆盖：`erp`、`agriculture`、`restaurant`、`hotel`、`shop-directory`、`knowledge` 共 6/20。
- 复跑：`node scripts/rbac-knowledge-acceptance.mjs`（真起 fd-knowledge 8104 + Facet 3168 + 代理 3195，在 tide 库隔离 schema `knowledge_acceptance` 落团队授权 `knowledge-acceptance` + 122 条核心策略（岗位声明带团队前缀，满足岗位 ⊆ 团队保存期校验，结束自动 drop schema）并走 shadow → enforce，输出 `KNOWLEDGE_ENFORCE_ACCEPTANCE 13/13 passed`，含 shadow viewer POST 201 verdict=deny / operator POST 201 且 pages=2 / enforce viewer GET health 200 allow（`conceptCount=2`）/ viewer POST 403 且仍 2 页无 `enforce-blocked-know` / operator POST 201 且 3 页 / 无凭证 401 / 撤销即拒恢复即放行）；契约测试 `node --test test/rbac-knowledge-enforce.test.mjs`。
- **复跑（2026-12-29，收口验收 + 故事证据载体）**：`node scripts/rbac-knowledge-acceptance.mjs` → `KNOWLEDGE_ENFORCE_ACCEPTANCE 13/13 passed`（真起 fd-knowledge 8104 零依赖 `node:sqlite` + Facet 3168 隔离 schema `knowledge_acceptance` + rbac-proxy 3195，落团队授权 `knowledge-acceptance` + viewer 23 / operator 47 / admin 52 共 122 条核心策略并走 shadow → enforce，结束 drop）；`node --test test/rbac-knowledge-enforce.test.mjs` → 4/4 pass；`node scripts/rbac-onboarding.mjs check --service knowledge --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=52 errors=0 warnings=0`（`knowledge [external/enforce] actions=52 roles=7 scan=52/52 routes`），默认布局 `check --service knowledge` → `warnings=1`（scan=off）仍 OK；全量 check 带真实仓 `services=22 actions=2266 errors=0`（22 份清单全部 enforce 含 knowledge，warnings 为 facet-host 内部系统未配 scan 与 zhiyantai-internal 扫描仓缺失；蓝图 A3 的 20/1016 为 2026-12-25 快照）。故事证据载体 `openspec/changes/agent-rbac-knowledge-enforce-evidence`（2026-12-29 收口；`links.changes` + acceptance A1/A2/A3，`status: ready` 由 Tide gate 按证据结算）。

### 6.6 带业务 Bearer 鉴权的独立仓 enforce 试点：剧创 fd-juchuang（2026-12-25）

`fd-juchuang` 是带 `FD_JUCHUANG_AUTH_DEV_TOKENS` 业务 Bearer 鉴权的 FastAPI 服务，用来证明 RBAC 身份层与业务鉴权层正交：

- 真实上游：`uvicorn fd_juchuang_api.main:app --host 127.0.0.1 --port 8105`，`FD_JUCHUANG_DB=/tmp/juchuang-rbac-pilot/juchuang.db`，`FD_JUCHUANG_AUTH_DEV_TOKENS=token1=user_a`；`rbac-proxy` 3196。
- 策略落库：`plan --service juchuang` 写入 189 条角色策略（viewer 39 / operator 73 / admin 77）。
- shadow 观察：viewer `GET /api/v1/screenplay/projects` 200 allow；viewer `POST /api/v1/screenplay/projects` 转发上游且 201 + `x-rbac-verdict=deny, x-rbac-mode=shadow`（影子建了 `shadow-blocked-jc`）；operator 写 201 allow（`shadow-allowed-jc`）。
- 切 enforce 后：
  - viewer GET 200 allow，返回 2 个影子项目；
  - viewer POST → 403 `RBAC_DENIED`；再查仍 2 条、无 `enforce-blocked-jc`；
  - operator POST → 201（`enforce-allowed-jc`）；再查 3 条；
  - 无 RBAC 凭证 POST → 401 `RBAC_IDENTITY_REQUIRED`；
  - 撤销 `juchuang-viewer-get-api-v1-screenplay-projects` → 下一 GET 403；重新 POST 同 ID → 下一 GET 200 allow。
- 当前 enforce 覆盖：`erp`、`agriculture`、`restaurant`、`hotel`、`shop-directory`、`knowledge`、`juchuang` 共 7/20。
- 复跑（独立最小环境，2026-12-28）：`node scripts/rbac-juchuang-acceptance.mjs`（真起 fd-juchuang 8105（临时 SQLite + `FD_JUCHUANG_AUTH_DEV_TOKENS=token1=user_a`）+ Facet 3182 + 代理 3196，在 tide 库隔离 schema `juchuang_acceptance` 落团队授权 `juchuang-acceptance` + viewer 39 / operator 73 / admin 77 共 189 条核心策略并走 shadow → enforce，输出 `JUCHUANG_ENFORCE_ACCEPTANCE 13/13 passed`，含 shadow viewer/operator POST 落 `shadow-blocked-jc`/`shadow-allowed-jc`、enforce viewer GET 2 条影子项目、viewer POST 403 且仍 2 条、operator POST 201 且 3 条、无 RBAC 凭证 401 `RBAC_IDENTITY_REQUIRED`、撤销即拒恢复即放行、RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交））；契约测试 `node --test test/rbac-juchuang-enforce.test.mjs`。故事证据载体 `openspec/changes/agent-rbac-juchuang-enforce-evidence`（`links.changes` + acceptance A1/A2/A3）。

### 6.7 独立仓 enforce 试点：政心 fd-zhengxin（2026-12-25）

`fd-zhengxin` 是带业务 Bearer 鉴权与个人层 SQLite 的 FastAPI 服务，验证「读 + 写状态变更」的 enforce 闭环：

- 真实上游：`uvicorn fd_zhengxin_api.main:app --host 127.0.0.1 --port 8106`，`FDZX__DB=/tmp/zhengxin-rbac-pilot/personal.db`，`FDZX__AUTH_DEV_TOKENS=token1=user_a`；`rbac-proxy` 3197。
- 策略落库：`plan --service zhengxin` 写入 51 条角色策略（viewer 10 / operator 20 / admin 21；2026-12-29 sweep 合入 `GET /api/solution/gov-politics/ops` 只读动作后各角色 +1）。
- shadow 观察：viewer `GET /api/v1/me` 200 allow；viewer `PUT /api/v1/judgment/prefs {"statistical":false}` 转发且 200 + `x-rbac-verdict=deny, x-rbac-mode=shadow`（偏好真实变 false）；operator PUT `{"personal":false}` 200 allow 且偏好变 false。
- 切 enforce 后：
  - viewer GET me 200 allow（`{"user_id":"user_a"}`）；
  - viewer PUT prefs `{"means":false}` → 403 `RBAC_DENIED`；再查偏好仍 `means=true`；
  - operator PUT prefs `{"personal":true}` → 200 allow；再查 `personal=true`；
  - 无 RBAC 凭证 GET → 401 `RBAC_IDENTITY_REQUIRED`；
  - 撤销 `zhengxin-viewer-get-api-v1-me` → 下一 GET 403；重新 POST 同 ID → 下一 GET 200 allow。
- 当前 enforce 覆盖：`erp`、`agriculture`、`restaurant`、`hotel`、`shop-directory`、`knowledge`、`juchuang`、`zhengxin` 共 8/20。
- 复跑（独立最小环境，2026-12-28 首次复跑为 48 条：viewer 9 / operator 19 / admin 20；2026-12-29 sweep 补入 solution-ops 只读动作后脚本口径为 viewer 10 / operator 20 / admin 21 共 51 条）：`node scripts/rbac-zhengxin-acceptance.mjs`（真起 fd-zhengxin 8106（临时个人层 SQLite `personal.db` + `FDZX__AUTH_DEV_TOKENS=token1=user_a`）+ Facet 3182 + 代理 3197，在 tide 库隔离 schema `zhengxin_acceptance` 落团队授权 `zhengxin-acceptance` + viewer 10 / operator 20 / admin 21 共 51 条核心策略并走 shadow → enforce，输出 `ZHENGXIN_ENFORCE_ACCEPTANCE 13/13 passed`，含 shadow viewer/operator PUT 落 `statistical=false`/`personal=false`、enforce viewer PUT prefs 403 且 `means=true` 不变、operator PUT prefs 200 且 `personal=true`、无 RBAC 凭证 401 `RBAC_IDENTITY_REQUIRED`、撤销即拒恢复即放行、RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交））；契约测试 `node --test test/rbac-zhengxin-enforce.test.mjs`。故事证据载体 `openspec/changes/archive/2026-12-28-agent-rbac-zhengxin-enforce-evidence`（2026-12-28 收尾归档；`links.changes` + acceptance A1/A2/A3）。

### 6.8 独立仓 enforce 试点：实论 fd-shilun（2026-12-25）

`fd-shilun` 是带业务 Bearer 鉴权与个人层 SQLite 的 FastAPI 服务：

- 真实上游：`uvicorn fd_shilun_api.main:app --host 127.0.0.1 --port 8117`，`FD_SHILUN_DB=/tmp/shilun-rbac-pilot2/shilun.db`，`FD_SHILUN_AUTH_DEV_TOKENS=token1=user_a`；`rbac-proxy` 3199（独立 Facet 3170，避免并行会话端口冲突）。
- 策略落库：`plan --service shilun` 写入 39 条角色策略（viewer 7 / operator 16 / admin 16）。
- shadow 观察：viewer GET `/api/v1/gov/doctypes` 200 allow；viewer POST `/api/v1/writing/projects {"title":"shadow-blocked-sl","kind":"thesis"}` 转发且 201 + `x-rbac-verdict=deny, x-rbac-mode=shadow`（项目真实创建）；operator POST 201 allow（`shadow-allowed-sl`）；项目共 2 条。
- 切 enforce 后：
  - viewer GET doctypes 200 allow；
  - viewer POST project → 403 `RBAC_DENIED`；再查仍 2 条、无 `enforce-blocked-sl`；
  - operator POST project → 201（`enforce-allowed-sl`）；再查 3 条；
  - 无 RBAC 凭证 GET → 401 `RBAC_IDENTITY_REQUIRED`；
  - 撤销 `shilun-viewer-get-api-v1-gov-doctypes` → 下一 GET 403；重新 POST 同 ID → 下一 GET 200 allow。
- 当前 enforce 覆盖：`erp`、`agriculture`、`restaurant`、`hotel`、`shop-directory`、`knowledge`、`juchuang`、`zhengxin`、`shilun` 共 9/20。
- 复跑（独立最小环境，2026-12-28）：`node scripts/rbac-shilun-acceptance.mjs`（真起 fd-shilun 8117（临时 SQLite + `FD_SHILUN_AUTH_DEV_TOKENS=token1=user_a`）+ Facet 3183 + 代理 3199，在 tide 库隔离 schema `shilun_acceptance` 落团队授权 `shilun-acceptance` + viewer 7 / operator 16 / admin 16 共 39 条核心策略并走 shadow → enforce，输出 `SHILUN_ENFORCE_ACCEPTANCE 13/13 passed`：shadow viewer GET gov/doctypes 200 allow、viewer/operator POST 落 `shadow-blocked-sl`/`shadow-allowed-sl`、enforce viewer GET 200、viewer POST 403 且仍 2 条、operator POST 201 且 3 条、无 RBAC 凭证 401（`code=RBAC_IDENTITY_INVALID, reasonCode=RBAC_IDENTITY_REQUIRED`）、撤销即拒恢复同 ID 即放行、RBAC 放行但缺业务 Bearer 上游仍 401（两层鉴权正交））；契约测试 `node --test test/rbac-shilun-enforce.test.mjs`（4/4）。故事证据载体 `openspec/changes/agent-rbac-shilun-enforce-evidence`（`links.changes` + acceptance A1/A2/A3）。

### 6.9 独立仓 enforce 试点：文件服务 fd-file-service（2026-12-25）

`fd-file-service` 是带 S3 对象存储与 SQLite 元数据的 FastAPI 服务：

- 真实上游：`uvicorn fd_file_service.app:app --host 127.0.0.1 --port 8128`，`FILE_DATABASE_URL=sqlite:////tmp/file-rbac-pilot/file.db`；启动时的 S3 `ensure_bucket` 指向本地 9010 S3 桩（只做建桶探活，不改变业务路径）；`rbac-proxy` 3208、独立 Facet 3172。
- 策略落库：`plan --service file-service` 写入 24 条角色策略（viewer 5 / operator 9 / admin 10）。
- shadow 观察：viewer GET `/files?owner=user_a` 200 allow；viewer POST `/files/upload-url` 转发且 200 + `x-rbac-verdict=deny, x-rbac-mode=shadow`（SQLite `file_assets` 真实多出 `shadow-blocked.txt` 行）；operator POST 200 allow（`shadow-allowed.txt`）；共 2 行。
- 切 enforce 后：
  - viewer GET files 200 allow；
  - viewer POST upload-url → 403 `RBAC_DENIED`；再查 `file_assets` 仍 2 行、无 `enforce-blocked.txt`；
  - operator POST upload-url → 200 allow；再查 `file_assets` 3 行、新增 `enforce-allowed.txt`；
  - 无 RBAC 凭证 GET → 401 `RBAC_IDENTITY_REQUIRED`；
  - 撤销 `file-service-viewer-get-files` → 下一 GET 403；重新 POST 同 ID → 下一 GET 200 allow。
- 复跑：`node scripts/rbac-file-service-acceptance.mjs`（真起上游 8128 + 本地 S3 桩 9010 + Facet 3172 + 代理 3208，临时 SQLite 自动建表，在 tide 库隔离 schema `file_service_acceptance` 落团队授权 + viewer 5 / operator 9 / admin 10 共 24 条核心策略（结束自动 drop schema）并走 shadow → enforce，输出 `FILE_SERVICE_ENFORCE_ACCEPTANCE 13/13 passed`，含 shadow viewer POST 转发且 `file_assets` 真实多出 `shadow-blocked.txt` / enforce viewer POST 403 且仍 2 行无 `enforce-blocked.txt` / operator POST 200 后 3 行含 `enforce-allowed.txt` / 无凭证 401 `RBAC_IDENTITY_REQUIRED` / 撤销即拒恢复即放行）；契约测试 `node --test test/rbac-file-service-enforce.test.mjs`。故事证据载体 `openspec/changes/agent-rbac-file-service-enforce-evidence`（`links.changes` + acceptance A1/A2/A3）。
- 当前 enforce 覆盖：`erp`、`agriculture`、`restaurant`、`hotel`、`shop-directory`、`knowledge`、`juchuang`、`zhengxin`、`shilun`、`file-service`（以及并行会话推进的 `zhesi`）共 10+/20。

### 6.10 电商店面 enforce 试点：fd-erp-vertical-api storefront（2026-12-25）

`ecommerce` 复用 ERP 真实上游的店面路由，是首个带**商家令牌二次鉴权**的 enforce 试点：

- 真实上游：`ERP_TENANT_ID=pilot_tenant`、`ERP_LEDGER_DATABASE_URL=postgresql://fd@127.0.0.1:5432/erp_rbac_pilot`、`ERP_RETAIL_CHANNEL=storefront`、`ERP_MERCHANT_TOKEN=merchant-token`，`fd-erp-vertical-api serve --port 8130`；`rbac-proxy` 3209、独立 Facet 3174。
- 策略落库：`plan --service ecommerce` 写入 173 条角色策略（viewer/operator/admin 覆盖 74 个动作）。
- shadow 观察：viewer `GET /shop/pilot_tenant/products` 200 allow；viewer `POST /shop/pilot_tenant/merchant/coupons` 转发上游且 201 建券 `SHADOWBLK`，响应头 `x-rbac-verdict=deny, x-rbac-mode=shadow`；operator 同写 201 allow（`SHADOWOK`）。
- 切 enforce 后：
  - viewer GET products 200 allow；
  - viewer POST coupons → 403 `RBAC_DENIED`；上游券列表无 `ENFBLK`；
  - operator POST coupons → 201 allow；上游券列表出现 `ENFOK`（`SHADOWBLK/SHADOWOK/ENFOK` 三张，证明被拒请求从未到达上游）；
  - 无 RBAC 凭证 GET → 401；
  - 撤销 `ecommerce-viewer-get-shop-tenant-products` → 下一 GET 403；重新 POST 同 ID → 下一 GET 200 allow。
- 注意：店面写接口还需 `X-ERP-Merchant-Token` 通过上游自身的商家鉴权，RBAC 凭证（`x-rbac-identity`）与之正交——两者同时缺失时先由 RBAC 401/403 拦住；仅缺商家令牌而上游返回 401 不是 RBAC 失败。
- 当前 enforce 覆盖：`erp`、`agriculture`、`restaurant`、`hotel`、`shop-directory`、`knowledge`、`juchuang`、`zhengxin`、`shilun`、`file-service`、`ecommerce`（以及并行会话推进的 `zhesi`）共 11+/20。
- 复跑：`node scripts/rbac-ecommerce-acceptance.mjs`（真起上游 8130 + Facet 3174 + 代理 3209，在 tide 库隔离 schema `ecommerce_acceptance` 落 ecommerce 团队授权 + 173 条核心策略并走 shadow → enforce，输出 `ECOMMERCE_ENFORCE_ACCEPTANCE 18/18 passed`，含 shadow viewer POST 转发建 `SHADOWBLK` / operator 建 `SHADOWOK` / enforce viewer POST 403 且券列表无 `ENFBLK` / operator POST 201 建 `ENFOK` / 仅带 RBAC 凭证缺 `X-ERP-Merchant-Token` 放行到上游仍 401 `AUTH_REQUIRED`（两层鉴权正交）/ 无凭证 401 `RBAC_IDENTITY_INVALID` / 撤销即拒恢复即放行 / onboarding check，结束自动 drop schema）；契约测试 `node --test test/rbac-ecommerce-enforce.test.mjs`。当前 main（22 份清单）onboarding check 实测 `services=22 actions=2177 errors=0 warnings=1`（唯一告警为缺兄弟仓 `zhiyantai-internal` 跳过扫描）、`enforce=22` 含 ecommerce。

### 6.11 open-data-control（fd-open-data-mcp）scope 控制面（2026-12-25）

- 真实上游：`fd-open-data-mcp serve --transport http --port 8141`，`FD_OPEN_DATA_MCP_DATABASE_URL=sqlite:////tmp/open-data-rbac/od.db`（先 `migrate` 建 57 表，seed 一条示例 concept `TEST_IND` 供 scope 匹配），`SCOPE_API_TOKEN=scope-token`；独立 Facet 3175 + 代理 3210。
- 策略：18 条（viewer 1 / operator 8 / admin 9）；落 `tide` 库内隔离 schema `open_data_acceptance`（`FACET_PG_URI` 带 `search_path`，结束 `DROP SCHEMA ... CASCADE`），并先落覆盖全动作的团队授权 `open-data-acceptance-team-grant`、策略与 RBAC 凭证带 `teamId=open-data-acceptance`（满足「岗位 ⊆ 团队」保存期校验）。
- shadow：viewer GET `/scopes` 200 allow；viewer POST `/scopes` 转发且 200 `x-rbac-verdict=deny`（建 `shadow-blk`）；operator POST 200 allow（`shadow-ok`）。
- enforce：viewer GET 200；viewer POST 403 `RBAC_DENIED` 且列表无 `enf-blk`；operator POST 200 且列表出现 `enf-ok`；无 RBAC 凭证 401；撤销 `open-data-control-operator-post-scopes`（operator 另有 7 条岗位声明，收窄清单仍生效）后 operator POST 403、恢复同 ID 后 operator POST 200 并落 `enf-restored`（注：viewer 仅有 1 条 allow 声明，岗位继承语义下撤销其唯一声明会回到团队继承而非拒绝，故撤销/恢复证据取 operator 写策略）。
- 复跑：`node scripts/rbac-open-data-acceptance.mjs`（真起上游 8141 + Facet 3175 + 代理 3210，自动 `migrate` 建 57 表并 seed `TEST_IND`、在隔离 schema 落团队授权 + 18 条核心策略并走 shadow → enforce，输出 `OPEN_DATA_ENFORCE_ACCEPTANCE 15/15 passed`，含 shadow viewer POST 转发落 `shadow-blk` / enforce viewer POST 403 且无 `enf-blk` / operator POST 建 `enf-ok` / 仅带 RBAC 凭证缺 `SCOPE_API_TOKEN` 放行到上游仍 401（两层鉴权正交）/ 无凭证 401 / 撤销即拒恢复即放行，结束自动 drop schema）；契约测试 `node --test test/rbac-open-data-enforce.test.mjs`；故事证据载体 change `agent-rbac-open-data-control-enforce-evidence`。

### 6.12 edu-lti（fd-industry-data）LTI 3 路由（2026-12-25）

- 真实上游：`uvicorn edu_assembly.lti.app:app --port 8142`（FastAPI）；独立 Facet 3176 + 代理 3211。
- 策略：7 条（viewer 1 / operator 3 / admin 3）。
- shadow：viewer GET `/lti/login` 307 allow；viewer POST `/lti/launch` 转发上游 422（缺 id_token 校验）+ verdict=deny；operator POST 422 allow。
- enforce：viewer GET 307；viewer POST 403 `RBAC_DENIED`；operator POST 放行到上游 422（缺 `id_token` 的表单校验；本机无 LTI IdP/JWKS，未做真实 launch 登录态闭环）；无 RBAC 凭证 401；撤销 `edu-lti-viewer-get-lti-login` 后 403、恢复后 307。
- 边界：LTI 业务本身依赖平台签名 JWT，RBAC 只负责入口动作；真实 launch 成功链路需 LTI IdP 环境（BLOCKED(needs-environment) 仅指业务 token 签发，不阻塞 RBAC 入口 enforce）。
- 复跑：`node scripts/rbac-edu-lti-acceptance.mjs`（真起上游 8142 + Facet 3176 + 代理 3211，自动落库 7 条核心策略并走 shadow → enforce，输出 `EDU_LTI_ENFORCE_ACCEPTANCE 11/11 passed`，含 operator 放行上游 422 / 无凭证 401 / 撤销即拒恢复即放行）；契约测试 `node --test test/rbac-edu-lti-enforce.test.mjs`。

### 6.13 wanxing（fd-wanxing）Express facade（2026-12-25）

- 真实上游：`node services/wanxing-facade/index.js`（Express，8143，`WANXING_PORT=8143`，dummy `SUB2API_BASE_URL`/`PACKS_INTERNAL_BASE_URL`，`WANXING_CONSOLE_TOKEN=pilot-console-token`）；独立 Facet 3177 + 代理 3212。
- 策略：212 条（viewer 45 / operator 81 / admin 86）。
- shadow：viewer GET `/api/wanxing/v1/status` 200 allow；viewer POST `/api/wanxing/v1/console/collections` 转发上游 403 + verdict=deny；operator POST 上游 403 + verdict=allow。
- enforce：viewer GET 200；viewer POST 403 `RBAC_DENIED`；operator POST 已越过 RBAC 到达上游控制台身份闸（403 `the ops token carries no identity`——本机未配 Logto，无法验证控制台写落库）；无 RBAC 凭证 401；撤销 `wanxing-viewer-get-api-wanxing-v1-status` 后 403、恢复后 200。
- 边界：控制台写接口的真实写落库需 Logto 部署者身份；待补一条带真实 Logto 身份或 dev-identity 的写落库实证。
- 复跑（独立最小环境，2026-12-28）：`node scripts/rbac-wanxing-acceptance.mjs`（真起 fd-wanxing facade 8143 + Facet 3177 + 代理 3212，自动落库 viewer 45 / operator 81 / admin 86 共 212 条核心策略并走 shadow → enforce，输出 `WANXING_ENFORCE_ACCEPTANCE 11/11 passed`，含 shadow viewer POST 转发上游 403 verdict=deny / enforce viewer POST 403 RBAC_DENIED / operator POST 越过 RBAC 到上游身份闸 403（the ops token carries no identity）/ 仅带 RBAC 凭证缺控制台令牌放行到上游仍 401（两层鉴权正交）/ 无凭证 401 / 撤销即拒恢复即放行；控制台写落库闭环输出 `BLOCKED(needs-environment)` 待 Logto 环境）；契约测试 `node --test test/rbac-wanxing-enforce.test.mjs`。

### 6.14 paper-trading（fd-paper-trading）账户接口（2026-12-25）

- 真实上游：`fd-paper-trading`（FastAPI + SQLite）：修复 `.venv/bin/python` 软链后，`DATABASE_URL=sqlite+aiosqlite:////tmp/paper-rbac/pt.db alembic upgrade head`，`uvicorn fd_paper_trading.main:app --port 8144`；注册/登录 pilot 用户取 JWT；独立 Facet 3178 + 代理 3213。
- 策略：102 条（viewer 21 / operator 38 / admin 43）。
- shadow：viewer GET `/api/v1/accounts` 200 allow；viewer POST `/api/v1/accounts` 201 建 `shadow-blk` + verdict=deny；operator POST 201 建 `shadow-ok` allow（列表 2 条）。
- enforce：viewer GET 200；viewer POST 403 `RBAC_DENIED` 且列表无 `enf-blk`；operator POST 201 建 `enf-ok` 且列表 3 条；无 RBAC 凭证 401；撤销 `paper-trading-viewer-get-api-v1-accounts` 后 403、恢复后 200。
- 复跑：`node scripts/rbac-paper-trading-acceptance.mjs`（真起上游 8144 + Facet 3178 + 代理 3213，策略落 tide 库隔离 schema `paper_trading_acceptance`（团队授权 `paper-trading-acceptance` + 岗位团队前缀，结束即 drop 不污染共享策略），自动 `alembic upgrade head` 建 SQLite 库并注册/登录 pilot 取 JWT、落库 102 条核心策略并走 shadow → enforce，输出 `PAPER_TRADING_ENFORCE_ACCEPTANCE 15/15 passed`，含 shadow viewer POST 落 `shadow-blk` / operator 落 `shadow-ok` / enforce viewer POST 403 且列表无 `enf-blk` / operator POST 201 建 `enf-ok` 列表 3 条 / 仅带 RBAC 凭证缺业务 JWT 放行到上游仍 401（JWT 鉴权正交）/ 无凭证 401 / 撤销即拒恢复即放行）；契约测试 `node --test test/rbac-paper-trading-enforce.test.mjs`。
- 故事证据载体（2026-12-29 复跑）：change `agent-rbac-paper-trading-enforce-evidence`（A1 `command-succeeds` 绑定契约测试 + `node scripts/rbac-onboarding.mjs check --service paper-trading`，spec 增量 `openspec/specs/rbac-paper-trading/spec.md`）；真跑实测 15/15 passed、契约测试 3/3 pass、onboarding check `services=1 actions=43 errors=0`（`paper-trading [external/enforce] roles=6 scan=off`，warn 为相邻目录缺 `fd-paper-trading` 仓跳过扫描）；故事 `status` 保持 `ready` 不手改。

### 6.15 lex（fd-lex）管理面套餐写接口（2026-12-25）

- 真实上游：`fd-lex-api`（FastAPI + SQLite）：修复 `.venv` 软链并安装 `fd-line-auth` 后，`INTERNAL_API_TOKEN=lex-admin-token DATABASE_URL=sqlite:////tmp/lex-rbac.db uvicorn fd_lex_api.main:app --port 8145`；独立 Facet 3179 + 代理 3214。
- 策略：172 条（viewer 39 / operator 65 / admin 68）。
- shadow：先 `PUT /api/admin/plans/pilot` 建套餐；viewer GET `/api/admin/plans` 200 allow；viewer PUT `/api/admin/plans/pilot` 200 改名为 `Shadow Blocked` + verdict=deny；operator PUT 200 改名 `Shadow Operator` allow。
- enforce：viewer GET 200；viewer PUT 403 `RBAC_DENIED` 且套餐名仍 `Shadow Operator`；operator PUT 200 改名为 `Enforce OK` 并读回确认；无 RBAC 凭证 401；撤销 `lex-viewer-get-api-admin-plans` 后 403、恢复后 200。
- 说明：`POST /api/admin/customers` 本机返回 502（需 sub2api 开户），因此选用本地可落库的套餐更新路由做写实证。
- 复跑（2026-12-29）：`node scripts/rbac-lex-acceptance.mjs`（真起 fd-lex-api 8145（FastAPI + SQLite + `INTERNAL_API_TOKEN`）+ Facet 3179 + rbac-proxy 3214，在 tide 库隔离 schema `lex_acceptance` 落团队授权 `lex-acceptance` + viewer 39 / operator 65 / admin 68 共 172 条核心策略并走 shadow → enforce，结束自动 drop schema，输出 `LEX_ENFORCE_ACCEPTANCE 14/14 passed`：shadow operator PUT 建 `pilot` 套餐 200 allow / viewer GET 200 allow / viewer PUT 转发上游 200 改名 `Shadow Blocked` verdict=deny / operator PUT 200 改名 `Shadow Operator`；enforce 172/172 策略落库 / viewer GET 200 allow / viewer PUT 403 `RBAC_DENIED` 且套餐名仍 `Shadow Operator` / operator PUT 200 改名 `Enforce OK` 并读回 / 无 RBAC 凭证 401 `RBAC_IDENTITY_INVALID` / 仅带 RBAC 凭证缺 `X-Admin-Token` 放行到上游仍 401 `admin credentials required`（两层鉴权正交）/ 撤销 viewer 读策略即拒 403、恢复即放行 200）；契约测试 `node --test test/rbac-lex-enforce.test.mjs`（3/3）；`node scripts/rbac-onboarding.mjs check --service lex --repos-root /Users/chengsishi/finddata` → `RBAC_ONBOARDING_CHECK OK services=1 actions=68 errors=0 warnings=0`（`lex [external/enforce] actions=68 roles=7 scan=68/68 routes`）。
- 故事证据载体（2026-12-29 复跑）：change `agent-rbac-lex-enforce-evidence`（A1 `command-succeeds` 绑定契约测试 + `node scripts/rbac-onboarding.mjs check --service lex`，spec 增量 `openspec/specs/rbac-lex/spec.md`）；真跑实测 14/14 passed、契约测试 3/3 pass、onboarding check `services=1 actions=68 errors=0`（有 fd-lex 仓 `scan=68/68 routes` 零 warn；默认布局 `scan=off` warnings=1 仍 OK）；故事 `status` 保持 `ready` 不手改。

### 6.16 wire（fd-wire）公开联系表单写接口（2026-12-25）

- 真实上游：`fd-wire-api`（FastAPI + 现成 SQLite 库）：修复 `.venv` 软链，`FD_WIRE_ADMIN_TOKEN=wire-admin-token`，五个 `FD_WIRE_*_DATABASE_URL` 指向 `api/*.db`，`uvicorn fd_wire_api.app:app --port 8146`；独立 Facet 3180 + 代理 3215。
- 策略：670 条（viewer 123 / operator 262 / admin 285）。
- shadow：viewer GET `/api/v1/plans` 200 allow；viewer POST `/api/v1/contact` 202 落 `SHADOW-BLK` + verdict=deny；operator POST 202 落 `SHADOW-OK` allow（`contact_messages` 表可查）。
- enforce：viewer GET 200；viewer POST 403 `RBAC_DENIED` 且 `contact_messages` 无 `ENF-BLK`；operator POST 202 且表出现 `ENF-OK`；无 RBAC 凭证 401；撤销 `wire-viewer-get-api-v1-plans` 后 403、恢复后 200。
- 说明：`/internal/admin/*` 是双闸（X-Admin-Token + 管理员 Bearer 身份），本机未配置管理员登录令牌，写实证选公开联系表单（真实落库）；其余 284 个动作仍已按同一清单落策略。
- 复跑：`node scripts/rbac-wire-acceptance.mjs`（真起上游 8146 + Facet 3180 + 代理 3215，复制仓库现成 SQLite 库到隔离目录，在 tide 库隔离 schema `wire_acceptance` 落团队授权 `wire-acceptance` + 670 条核心策略，岗位声明带团队前缀，满足岗位 ⊆ 团队保存期校验，结束自动 drop schema，并走 shadow → enforce，输出 `WIRE_ENFORCE_ACCEPTANCE 12/12 passed`，含 shadow viewer POST 落 `SHADOW-BLK` / operator 落 `SHADOW-OK` / enforce viewer POST 403 且 `contact_messages` 无 `ENF-BLK` / operator POST 202 落 `ENF-OK` / 无凭证 401 / 撤销即拒恢复即放行）；契约测试 `node --test test/rbac-wire-enforce.test.mjs`。

## 7. 复跑命令

```bash
node scripts/rbac-onboarding.mjs list
node scripts/rbac-onboarding.mjs domains
node scripts/rbac-onboarding.mjs check --repos-root /Users/chengsishi/finddata
node scripts/rbac-domain-sweep.mjs --repos-root /Users/chengsishi/finddata --dry-run
node scripts/rbac-onboarding.mjs plan --service erp --json
RBAC_IDENTITY_SECRET=… node scripts/rbac-proxy.mjs --manifest rbac/services --fleet --base-port 3190 --facet http://127.0.0.1:3155
node --test test/rbac-service-manifest.test.mjs test/rbac-manifest-gate.test.mjs \
  test/rbac-business-proxy.test.mjs test/rbac-authorize-identity.test.mjs \
  test/rbac-onboarding.test.mjs test/rbac-onboarding-workflow.test.mjs \
  packs/tide-guide/test-skills.test.mjs
```

### 6.17 本地整套运行栈：一条命令跑通全部 enforce 服务（2026-12-25）

`scripts/rbac-local-stack.mjs` 把本机全部外部 enforce 服务清单的「真实上游 + `rbac-proxy`」统一编排起来，共用一个带 `RBAC_IDENTITY_SECRET` 的独立 Facet 裁决点（端口 3270，读共享 tide 库里的策略；缺策略按清单 `plan` 自动补齐），并逐个做运行时三实证。测试：`test/rbac-local-stack.test.mjs`。

```bash
node scripts/rbac-local-stack.mjs up       # 起栈 + 校验策略 + 当前全部外部 enforce 服务（20 个）全量实证
node scripts/rbac-local-stack.mjs verify   # 重跑实证（不重启）
node scripts/rbac-local-stack.mjs status   # 代理 UP/DOWN
node scripts/rbac-local-stack.mjs down     # 停掉本脚本起的进程
```

- **端口**：上游 8202–8248、代理 3250–3269、本栈 Facet 3270；全部避开 3155 Facet 与 8100–8146 试点端口。运行日志与临时库在 `/tmp/rbac-local-stack/`（ERP 主数据、wire SQLite、DAAS SQLite 副本均复制隔离，不写用户仓库）。
- **范围**：按工作树清单 `mode=enforce` 动态过滤（不把 shadow 服务假报 ready）。2026-12-25 本机实测覆盖 **19/19**（19 个外部服务全部 enforce，新增 `zhesi` 业务角色隔离实证；`acp-chat` 为宿主内建强制，不在代理栈）；2026-12-29 复跑当前 main 已扩到 **20/20**（补入 `research`/`zhiyantai`，`zhesi` 3259 在列）。
- **每服务三实证**：① 签发 `viewer` 凭证读 → `x-rbac-verdict=allow`、`x-rbac-mode=enforce` 且 200/307（`edu-lti` 为 307 登录跳转）；② 同凭证打清单首个变更动作（优先 `create/update/delete`，避免把只读 `call` 类 POST 当写探针）→ `403` 且 body `code=RBAC_DENIED`（请求不触达上游）；③ 不带 RBAC 凭证 → `401 RBAC_IDENTITY_REQUIRED`。2026-12-25 当时实测输出 `LOCAL_STACK_VERIFY 19/19 passed`；2026-12-29 当前 20 个外部 enforce 清单输出 `LOCAL_STACK_VERIFY 20/20 passed`。
- **业务角色隔离实证**：除每服务三实证外，`verifyErpRoles()` 跑 `ERP_ROLE_SEPARATION 6/6 passed`，`verifyResearchRoles()` 跑 `RESEARCH_ROLE_SEPARATION 9/9 passed`，`verifyZhesiRoles()` 跑 `ZHESI_ROLE_SEPARATION 6/6 passed`（debater 不可授 grants、grant_operator 可授 grants 不可综合、synthesis_editor 可综合不可授 grants）。
- **业务鉴权与 RBAC 正交**：ERP 四垂直面另带 `X-ERP-Tenant`/`X-ERP-Staff`/`X-ERP-Customer` 与 `ERP_PAGESET_AUTH`；`juchuang`/`zhengxin`/`zhesi`/`shilun` 带业务 `Authorization: Bearer token1`；`paper-trading` 先直连上游注册登录拿 JWT；`lex` 带 `X-Admin-Token`；`open-data-control` 带 `SCOPE_API_TOKEN`；`wanxing` 用 dummy 上游依赖与 `WANXING_CONSOLE_TOKEN`。
- **环境注意**：`open-data-control` 必须从临时目录（非仓库目录）启动，避免仓库 `.env.local` 覆盖 `FD_OPEN_DATA_MCP_DATABASE_URL`；`fd-file-service/.venv/bin/python` 软链已重指 `/opt/homebrew/bin/python3.12`（与 paper/lex/wire 同类的本机 venv 修复，不入仓）；`research` 上游在隔离 DAAS 副本上由 `ensureSchema()` 建覆盖索引 `ix_observations_series`（9.1 万行 observed 上 `/api/research/series` 从 5s+ 降到 0.021s）；本地栈补齐缺失岗位策略时统一挂团队 `rbac-local-stack` 并先落 `rbac-local-stack-team-grant`（保存面要求 role 声明带 teamId）。
- **高负载瞬时 503**：本机并行会话多、负载高时，Facet 策略读面 800ms 超时熔断（30s 内走默认档）或 rbac-proxy 1500ms 裁决超时，会让个别服务行返回 `503 RBAC_UNAVAILABLE` / `"This operation was aborted"`；属环境瞬时抖动（非清单或角色策略缺陷），负载回落后重跑 `verify` 即可复验，不代表 enforce 失效。
- **已知边界不变**：`wanxing` 控制台写落库仍缺 Logto 部署者身份；`edu-lti` 真实 IdP launch 缺 JWKS；均如实标注，不是全闭环。


### 6.18 ERP 真实业务角色（销售 / 采购 / 仓管 / 财务）与本地隔离实证（2026-12-25）

`rbac/services/erp.json` 在保留 `viewer/operator/admin` 兜底角色的同时，新增四个按业务面收窄的真实角色（不含 `*`，动作全部取自清单自身）：

| 角色 | 动作数 | 范围 |
| --- | --- | --- |
| `sales` | 27 | `pagesets-list` + 全部 `/se/` 销售面动作 + 3 个 trade 动作 |
| `procurement` | 18 | `pagesets-list` + 全部 `/sp/` 采购/供应商协同动作 + 3 个 trade 动作 |
| `warehouse` | 12 | `pagesets-list` + 全部 `/wh/` 仓储动作 |
| `finance` | 69 | `pagesets-list` + 全部 `/fi/` 财务动作 |

- **清单校验**：`node scripts/rbac-onboarding.mjs check --service erp` → `actions=154 roles=7 errors=0`；plan 输出 526 条模板（viewer 92 / operator 154 / admin 154 / sales 27 / procurement 18 / warehouse 12 / finance 69）。
- **运行时隔离实证**：`scripts/rbac-local-stack.mjs` 的 `up`/`verify` 内置 `verifyErpRoles()`，用统一 Facet 3270 的 enforce 策略与真实 ERP 上游逐条打点，实测 `ERP_ROLE_SEPARATION 6/6 passed`：sales 读 SE 200 allow、sales 读 FI 403 deny、finance 读 FI 报表（`?period=2026-12`，`x-erp-staff: finance-1`）200 allow、finance 读 WH 403 deny、warehouse 读 WH（`x-erp-warehouse: wh-1`）200 allow、procurement 读 SP 采购单（`x-erp-supplier: supp-pilot-0001`，脚本自动 seed 已确认供应商档案）200 allow。
- **正交说明**：上游业务头（`X-ERP-Tenant`/`X-ERP-Staff`/`X-ERP-Warehouse`/`X-ERP-Supplier`/`X-ERP-Customer`）与 RBAC 凭证是两层：RP B AC 缺省拒绝发生在代理层，业务头缺失是上游 `AUTH_REQUIRED`（401）。四角色越面请求均在代理层 403，不触达上游。
- **边界**：这是本地整套运行栈的 enforce 实证；生产环境尚未发布（cheap-7 NotReady），不能视为线上生效。


### 6.19 宿主 facet/platform 路由入清单：盘点基线（2026-12-25）

宿主路由入清单的第一步是拿到可重复的盘点，而不是凭 grep 估数：新增 `scripts/rbac-host-inventory.mjs`（只读静态扫描 facet/ 与 server/ 的 Express 路由，解析同文件 `app.use("<prefix>", routerVar)` 挂载前缀并标注未解析动态前缀），对照 `lib/rbac-wire.js` 的规范动作目录统计已映射/未映射写路由；契约测试 `test/rbac-host-inventory.test.mjs`。

```bash
node scripts/rbac-host-inventory.mjs                # 汇总 + 未映射写路由最多的服务组
node scripts/rbac-host-inventory.mjs --json         # 全量路由与分组
node scripts/rbac-host-inventory.mjs --service /api/packs
```

本机实测（2026-12-25）：`HOST_INVENTORY total=711 reads=331 writes=380 mappedWrites=25 unmappedWrites=355`，共 122 个服务组；已入清单的 `/api/acp-chat`（24 写）与 `/api/packs`（1 写）全部识别为已映射。未映射写路由最多的组：`(非 /api 相对路由)` 57、`/api/extensions` 15、`/api/fleets` 14、`/api/voice` 13、`/api/resources` 13、`/api/flows` 11、`/api/blueprints` 10。

说明：这是入清单的盘点底座，不是完成态——355 条未映射写路由仍需按服务逐个写清单 + 补 `WRITE_ROUTE_TABLE` 并做本地实证。生产发布仍因 cheap-7 NotReady（kubelet 停止上报）与 platform Pending 阻塞。

### 6.20 宿主 `/api/*` 写路由自动收编（2026-12-25）

在 6.19 盘点基础上把宿主 facet/platform 的 `/api/*` 业务路由一次性收编进规范动作目录，不再逐服务手工列：

- **盘点器补全**（`scripts/rbac-host-inventory.mjs`）：支持同文件带 guard 的 `app.use("/api/x", guard, router)`；支持工厂注册函数默认挂载 `{ mount = "/api/..." }` + `.use(mount, [guard,] router)`（`server/routes/fleets.js`、`server/fleet-architect.js`、`server/routes/role-guidance.js`、`server/routes/steward.js`）；展开同文件字符串常量（`RELAY_PREFIX`）与简单 `for (const x of [...])` 路由模板（`/api/memory/promotions/accept|ignore`）；同一方法+同形状路由按参数名最长者规范化去重（`{memberId}` 与 `{mid}`）。
- **生成器**（`scripts/rbac-host-wire-gen.mjs`）：从源码路由确定生成 `lib/rbac-host-routes.js`（`HOST_WRITE_ROUTE_TABLE`）与 `rbac/services/facet-host.json`；动作名 = `/api/` 后路径段小写连字符拼接，冲突补方法后缀、超长加稳定短哈希；自带 `--check` 防生成物漂移。排除控制面 `/api/rbac/*` 与已手写显式映射的写路由（packs/acp-chat，显式表优先：`lib/rbac-wire.js` 的 `EXPLICIT_WRITE_ROUTE_TABLE` 导出后与 `HOST_WRITE_ROUTE_TABLE` 合并为 `WRITE_ROUTE_TABLE`）。
- **本次结果**：`HOST_WIRE actions=656 writes=345 reads=311`；`facet-host` 清单 `mode=shadow`，角色 viewer=311 读 / operator=656 / admin=`*`；`HOST_INVENTORY total=707 reads=328 writes=379 mappedWrites=372 unmappedWrites=7`，剩余 7 条全部是 `/api/rbac/*` 控制面（`rbacMiddleware` 显式豁免，不登记为业务动作）；`RBAC_ONBOARDING_CHECK OK services=21 actions=1672 errors=0 warnings=18`（18 条为本地缺 17 个 fd-* 扫码仓的 warn）；`node --test test/rbac-host-wire.test.mjs test/rbac-host-inventory.test.mjs test/rbac-*.test.mjs test/team-rbac-build.test.mjs` → 99 tests / 98 pass / 1 skip / 0 fail。
- **复跑命令**：

```bash
node scripts/rbac-host-inventory.mjs
node scripts/rbac-host-wire-gen.mjs --check
node scripts/rbac-onboarding.mjs check --service facet-host
node --test test/rbac-host-wire.test.mjs test/rbac-host-inventory.test.mjs test/rbac-*.test.mjs test/team-rbac-build.test.mjs
```

边界：`facet-host` 清单仍为 shadow（记录裁决不拦截），切 enforce 按现有 `rbac_settings` 档位或服务清单推进；本轮变更已进主干，但生产镜像当前仍是 `sha-9682109`，尚未包含本轮宿主动作表，随下一次发布快照生效。


### 6.21 全服务真实业务角色细化 + research 解除 BLOCKED（2026-12-25）

在 6.18 ERP 业务角色之后，把剩余领域服务清单也按真实岗位/业务面补齐角色（保留 `viewer/operator/admin` 兜底，全部动作取自清单自身、不含 `*`）：

| 服务 | 新增业务角色（动作数） |
| --- | --- |
| `agriculture` | field_operator 11 / master_data_clerk 5 / farm_manager 15 |
| `restaurant` | cashier 13 / kitchen_lead 9 / scheduler 12 / store_manager 24 |
| `hotel` | front_desk 4 / night_auditor 3 / revenue_manager 3 |
| `ecommerce` | shopper 36 / customer_service 27 / warehouse_clerk 13 / store_manager 73 |
| `juchuang` | screenwriter 49 / storyboard_artist 46 / quality_reviewer 44 / director 75 |
| `knowledge` | knowledge_editor 39 / reviewer 26 / feed_operator 31 / publisher 29 |
| `lex` | customer 37 / esign_operator 50 / account_manager 45 / billing_operator 46 |
| `open-data-control` | scope_manager 4 / indicator_publisher 3 / edge_operator 4 |
| `file-service` | uploader 8 / file_manager 9 / maintenance_operator 6 |
| `shilun` | writer 10 / document_officer 10 / proofreader 8 |
| `zhengxin` | researcher 18 / card_editor 11 / card_reviewer 12 |
| `zhesi` | debater 14 / synthesis_editor 13 / grant_operator 8 |
| `edu-lti` | instructor 3 / learner 2 / content_author 2 |
| `shop-directory` | merchant 3 / directory_moderator 4 |
| `paper-trading` | trader 34 / strategy_researcher 29 / account_admin 29 |
| `wanxing` | console_member 67 / deployment_operator 66 / agent_builder 61 / plan_admin 51 |
| `wire` | data_analyst 127 / data_engineer 128 / connector_operator 43 / market_publisher 47 / workspace_admin 150 |
| `research` | viewer 5（含只读 `data-query`）/ alert_operator 7 / dashboard_editor 7 / analyst 9 / admin 1 |
| `acp-chat` | 新增 reviewer 18（viewer 17 读 + `rule-review`） |

- **research 解除 BLOCKED**：本机 DAAS 是 MCP-only，但 SQLite 有真实业务表（`observations` / `alert_rules` / `dashboards`）。新增 `scripts/rbac-research-upstream.mjs`（Node 26 内置 `node:sqlite`，只读写调用方传入的副本、不碰原库；空库自动建表+种子；9 个端点与清单一一对应），并把 `/api/research/*` 清单切 `enforce` + `identity.require=true`。`scripts/rbac-local-stack.mjs` 统一编排：上游 8247、代理 3268、启动前复制 DAAS SQLite 到 `/tmp/rbac-local-stack/research/daas.db`，`verifyResearchRoles()` 做业务角色隔离实证。
- **复跑与实测**：

```bash
node scripts/rbac-onboarding.mjs check
node --test test/rbac-business-roles.test.mjs test/rbac-research-upstream.test.mjs test/rbac-local-stack.test.mjs
FD_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-local-stack.mjs up
```

  - `RBAC_ONBOARDING_CHECK OK services=21 actions=1672 errors=0 warnings=18`（warn 为缺 17 个 `fd-*` 扫码仓；`research [external/enforce] actions=9 roles=5`）。
  - `node --test test/rbac-*.test.mjs test/team-rbac-build.test.mjs` → 103 tests / 102 pass / 1 skip / 0 fail（新增 `test/rbac-business-roles.test.mjs` 3 项与 `test/rbac-research-upstream.test.mjs` 1 项）。
  - 本地栈：`LOCAL_STACK_VERIFY 18/18 passed`、`ERP_ROLE_SEPARATION 6/6 passed`、`RESEARCH_ROLE_SEPARATION 9/9 passed`（viewer 读系列 200 allow / 写告警 403 RBAC_DENIED；alert_operator 建删告警 allow、建看板 403；dashboard_editor 建改看板 allow、建告警 403；analyst 取数查询 200 allow）。
- **边界**：研究 façade 是本机 RBAC 试点上游（读 DAAS SQLite 副本），不改 DAAS 原库；生产仍为 `sha-9682109`，本轮改动随下次发布快照生效。


### 6.22 最后一个外部 shadow 服务 zhesi 切 enforce（2026-12-25）

`rbac/services/zhesi.json` 从 shadow 切 enforce（`identity.require=true`，20 动作，业务鉴权仍由上游 `Authorization: Bearer token1` 承担），本地栈将其纳入全量实测：

- `scripts/rbac-local-stack.mjs` 新增 `verifyZhesiRoles()`（6 用例），`up`/`verify` 执行：
  - debater 读 `/api/v1/cards/annals` → 200 allow；debater 调 `POST /api/v1/grants` → 403 `RBAC_DENIED`。
  - grant_operator `POST /api/v1/grants` → 201 allow；grant_operator 调 `POST /api/v1/synthesis/detect-tensions` → 403 `RBAC_DENIED`。
  - synthesis_editor `POST /api/v1/synthesis/detect-tensions` → 200 allow；synthesis_editor 调 `POST /api/v1/grants` → 403 `RBAC_DENIED`。
- 实测：`LOCAL_STACK_VERIFY 19/19 passed`、`ZHESI_ROLE_SEPARATION 6/6 passed`、`RBAC_ONBOARDING_CHECK OK services=21 actions=1672 errors=0`。19 个外部服务清单现已全部 enforce。
- **复跑（2026-12-28）**：新增独立验收脚本 `scripts/rbac-zhesi-acceptance.mjs`（真实 fd-zhesi 上游 8148 + Facet 3182 + rbac-proxy 3217；82 条角色策略在位时复用已有 bare 岗位策略，缺失才按团队归属补落库；撤销/恢复用独立探测 agent 策略，不碰共享岗位策略）与契约测试 `test/rbac-zhesi-enforce.test.mjs`（清单 enforce/20 动作/6 角色 82 模板/越面不生成策略/本地栈 6 项同名检查）。实测 `node scripts/rbac-zhesi-acceptance.mjs` → `ZHESI_ROLE_SEPARATION 6/6 passed`、`ZHESI_ENFORCE_ACCEPTANCE 11/11 passed`（含无凭证 401、撤销即拒 403、恢复即放行 200）；`FD_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-local-stack.mjs up` → `LOCAL_STACK_VERIFY 20/20 passed`（当前工作树 20 个外部 enforce 清单，含 zhesi 与 research/zhiyantai）、`ZHESI_ROLE_SEPARATION 6/6 passed`（debater 读 200 / 授 grants 403；grant_operator 授 grants 201 / 综合 403；synthesis_editor 综合 200 / 授 grants 403）。
- **复跑（2026-12-29，sprint-1798513213040 pkt-010 收口）**：基线已含 `rbac/services/zhesi.json`（mode/rollout.stage=enforce、identity.require=true、20 动作 / 6 角色）、`scripts/rbac-local-stack.mjs` 的 `verifyZhesiRoles()`（6 项）、独立验收脚本与契约测试，本次未改实现代码，只补复跑记录。实测：`node --test test/rbac-zhesi-enforce.test.mjs test/rbac-local-stack.test.mjs test/rbac-business-roles.test.mjs` → `tests 12 / pass 12 / fail 0`；`FD_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-zhesi-acceptance.mjs` → `ZHESI_ROLE_SEPARATION 6/6 passed`、`ZHESI_ENFORCE_ACCEPTANCE 11/11 passed`（82 条角色策略在位 `added=0`；无凭证 401；撤销即拒 403；恢复即放行 200）；本地栈（由 `up` 拉起后 `verify`）→ `LOCAL_STACK_VERIFY 20/20 passed`（zhesi 3259 读 200 allow / 写 403 / 无凭证 401）、`ZHESI_ROLE_SEPARATION 6/6 passed`（debater 读 200 / 授 grants 403；grant_operator 授 grants 201 / 综合 403；synthesis_editor 综合 200 / 授 grants 403）、`ERP_ROLE_SEPARATION 6/6`、`RESEARCH_ROLE_SEPARATION 9/9`、`ACP_CHAT_ROLE_SEPARATION 6/6`；`RBAC_ONBOARDING_CHECK OK services=1 actions=20 errors=0 warnings=0`（`zhesi [external/enforce] actions=20 roles=6 scan=20/20 routes`）。
- **复跑（2026-12-29，sprint-1798519920380 pkt-011 收口）**：A1 验收命令在当前基线上暴露两处真实阻塞并已修复：① `rbac-local-stack.mjs` 的 `ensurePolicies()` 补齐缺失岗位策略时未带团队归属（`knowledge-admin-delete-api-knowledge-pages-id-267e72` 被 Facet 保存面 400 `ROLE_TEAM_REQUIRED` 拒收）→ 改为补齐前先确保团队授权 `rbac-local-stack-team-grant`、role 模板带 `teamId: rbac-local-stack`（`policyPostBody()`）、本地栈身份签发加 `--team rbac-local-stack`；② `rbac-research-upstream.mjs` 在 9.1 万行 DAAS 副本上 `/api/research/series` 聚合耗时 5s+（本地栈 1.5s 探针超时后请求堆积）→ `ensureSchema()` 在隔离副本建覆盖索引 `ix_observations_series (source, function_name, indicator, date)`，实测同查询 0.021s。另在 `test/rbac-local-stack.test.mjs` 增「全部外部服务清单均已 enforce 且强制可信身份（无 shadow 缺口）」与岗位策略团队归属契约断言。实测：`node --test test/rbac-zhesi-enforce.test.mjs test/rbac-local-stack.test.mjs test/rbac-business-roles.test.mjs test/rbac-research-upstream.test.mjs` → `tests 17 / pass 17 / fail 0`；`node scripts/rbac-zhesi-acceptance.mjs` → `ZHESI_ROLE_SEPARATION 6/6 passed`、`ZHESI_ENFORCE_ACCEPTANCE 11/11 passed`；`RBAC_ONBOARDING_CHECK OK services=1 actions=20 errors=0 warnings=0`；`FD_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-local-stack.mjs up`（退出码 0）→ 17 个真实上游就绪（含 zhesi 8208）、策略已存在 5070 条补齐 2 条（团队授权 + 缺失的 knowledge admin 岗位策略）、rbac-proxy fleet 20/20（enforce）、`LOCAL_STACK_VERIFY 20/20 passed`（zhesi 3259 读 200 allow / 写 403 / 无凭证 401）、`ZHESI_ROLE_SEPARATION 6/6 passed`（debater 读 200 / 授 grants 403；grant_operator 授 grants 201 / 综合 403；synthesis_editor 综合 200 / 授 grants 403）、`ERP_ROLE_SEPARATION 6/6`、`RESEARCH_ROLE_SEPARATION 9/9`、`ACP_CHAT_ROLE_SEPARATION 6/6`；收尾已 `down` 停栈。

```bash
FD_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-local-stack.mjs up
node --test test/rbac-business-roles.test.mjs test/rbac-local-stack.test.mjs
```

- **边界**：业务 Bearer 与 RBAC 凭证两层正交；生产仍为 `sha-9682109`，本轮随下次发布生效。


### 6.23 生产发布与镜像内治理资产（2026-12-25）

- **生产发布**：公开快照 `28ab2aa`（源 `origin/main 235005efcd`）出平台镜像 `platform:sha-28ab2aa`，后继快照 `3371148` 出 `facet:facet-3371148`（含 `28ab2aa` 全部 RBAC 改动 + facet-pg COLLATE 修复）；部署仓 `9cc3c2d3` → `a104a626` → `d0e03f46`（补 `facet.yaml` 的 `imagePullSecrets: harbor-finddata-pull`，否则新镜像在 cheap-8 长期 `PodInitializing`）同步到生产，platform 2/2、facet 1/1 Running。
- **生产实证**：`facet.finddatatech.cloud/api/health` 200；`facet`/`platform` 的 `/api/rbac/catalog`、`/api/rbac/settings` 均 401（登录保护生效）；Pod 内存在 `lib/rbac-host-routes.js`、`lib/rbac-wire.js`、`scripts/rbac-research-upstream.mjs`。
- **镜像资产补齐**：`Dockerfile` runtime 阶段新增 `COPY --from=builder /app/rbac ./rbac`，把 `rbac/services/*.json`（21 份清单）、`rbac/domains.json`（29 领域登记）和 `rbac/onboarding-sources.json` 随镜像发布，Pod 内可直接复跑 `node scripts/rbac-onboarding.mjs check` / `domains`；新增 `test/rbac-image-manifests.test.mjs` 锁死 runtime COPY 与 21 份清单/领域资产契约。
- **仍待**：公网/多租户入口签发方接入 `rbac1.…` 签票并切 `RBAC_IDENTITY_REQUIRE=1`（当前 `x-facet-agent-id` / `x-fleet-*` 仍按内部信任边界使用）；`facet-host` 清单切 enforce 按 `rbac_settings` 档位逐步推进；本轮 Dockerfile 变更需随下一次快照发布到生产镜像后做 Pod 内 `rbac-onboarding check` 复检。


### 6.24 Coding 工作区 `acp-chat` 切 enforce（2026-12-25）

- **`rbac/services/acp-chat.json`**：`mode=enforce`、`rollout.stage=enforce`、`identity.require=true`；Coding 工作区是宿主内建 `rbacMiddleware` 直接强制，不走 `rbac-proxy`，这是最后一份内部 shadow 服务清单。
- **本地栈补齐**：`scripts/rbac-local-stack.mjs` 新增 `HOST_INTERNAL_SERVICES = ["acp-chat"]`，`ensurePolicies()` 落 113 条 acp-chat 角色策略（viewer/reviewer/coder/admin），新增 `verifyAcpChatRoles()` 6 用例接入 `up`/`verify`：
  - viewer `PUT /api/acp-chat/workspace/file` → 403 `RBAC_DENIED`；coder 同请求 → 400 `PATH_INVALID` + `x-rbac-verdict=allow`；reviewer → 403 `RBAC_DENIED`。
  - viewer `POST /api/acp-chat/outcomes/rule-review` → 403 `RBAC_DENIED`；reviewer/coder → 400 `REVIEW_TARGET_REQUIRED` + `x-rbac-verdict=allow`。
- **实测**：`LOCAL_STACK_VERIFY 19/19 passed`、`ACP_CHAT_ROLE_SEPARATION 6/6 passed`、`RBAC_ONBOARDING_CHECK OK services=1 actions=40 errors=0 warnings=0 ✓ acp-chat [internal/enforce] roles=4 scan=40/40 routes`。
- **并行故障确认**：并行提交 `d63c095` 曾让 `packages/facet-kernel/src/index.js` 同时导出 `export * as capabilityAttribution` 与具名 `capabilityAttribution`，导致 `node facet/index.js` 报 `SyntaxError: Duplicate export`；该问题已由并行提交 `62f2b1aac5` 移除重复命名空间导出，本轮本地栈 3270 启动验证 facet-kernel 加载正常。
- **边界**：`facet-host` 清单仍为 shadow（宿主 656 动作运行档由 `rbac_settings` 控制）；公网/多租户入口签票与 `RBAC_IDENTITY_REQUIRE=1` 仍待后续。


### 6.25 入口签发方接入与严格模式实证（2026-12-26，change `agent-rbac-entry-identity`）

- **入口签发模块**：`lib/rbac-entry-issuer.js`（`issuerConfigFromEnv` / `verifyIssuerToken` / `createEntryIssuer` / `ENTRY_ISSUER_HEADER`）：
  - 入口签票只接受两类授权：owner 人类登录会话，或独立 `RBAC_ENTRY_ISSUER_TOKEN`（`x-rbac-issuer-token`，timing-safe 比对，≥16 字符）。普通 agent/service 的 `rbac1` 凭证不能签发新票（403 `RBAC_ISSUER_REQUIRED`），避免自签提权链。
  - 只能为 `agent` / `service` 签发；`ttlSec` 默认 900s、上限 `RBAC_IDENTITY_MAX_TTL_SEC`（缺省 86400s）；配置 `RBAC_IDENTITY_AUDIENCE` 时强制一致，不允许 body 覆盖成其它 audience。
- **Facet 控制面**：`facet/rbac-routes.js`
  - 新增 `POST /api/rbac/identity/sign`：返回 `{ok, token, expiresAt, ttlSec, audience, principal, issuedBy}`，向 `rbac_decisions` 写一条 `channel=rbac-entry-issuer`、`action=call`、`resource=identity:rbac` 的审计；不记录 token 本体与密钥。
  - `GET /api/rbac/settings` 新增 `identity: { configured, require, expectedAudience, entryIssuerConfigured }`（不返回 secret/token 值）。
  - 修复严格模式误伤人类会话：`principalFromRequest` 先按 `require=false` 验票；无票时人类登录会话仍推导为 `user`，只有裸 `x-facet-agent-id` / 无人类会话的匿名请求才返回 `RBAC_IDENTITY_REQUIRED`（401）。
- **真实进程实证**：`scripts/rbac-entry-identity-check.mjs` 起独立 Facet（`RBAC_IDENTITY_REQUIRE=1`，共享本地 tide PG），10 项判据全过：人类会话可读 settings/签票、独立入口 bearer 可签票、裸头 401 `RBAC_IDENTITY_REQUIRED`、伪造票 401 `BAD_SIGNATURE`、合法短票命中 allow（authorize 与 `/api/mypacks` 写路由中间件）、审计可查、人类会话不误伤。
- **部署变量**：Facet 与各验签服务配置同一 `RBAC_IDENTITY_SECRET`（≥16 字符）；网关/入口调用方配置 `RBAC_ENTRY_ISSUER_TOKEN`（仅注入签发调用方）；严格模式滚动开启时设 `RBAC_IDENTITY_REQUIRE=1`，未开启保持 `0` 兼容旧客户端。
- **复跑**：

```bash
node --test test/rbac-entry-issuer.test.mjs test/rbac-entry-identity-routes.test.mjs test/rbac-entry-identity-check.test.mjs
node scripts/rbac-entry-identity-check.mjs
node scripts/rbac-onboarding.mjs check --service acp-chat
```

- **边界**：本地/独立进程验证已完成；生产镜像（含 Dockerfile `rbac/` 与 `acp-chat` enforce）与集群 Pod 内复检见下一步发布记录；密钥轮换 / 多密钥与网关自身登录态注入另立后续 change。

### 6.26 入口签票/严格模式的生产发布与 facet 独立片资产补齐（2026-12-26，change `agent-rbac-entry-identity`）

- **生产镜像**：`platform:sha-619a289`（公开快照 `619a289`，源 `gitee/main ca8ce19260`）运行于 `platform` 2/2、`agent-runner-c` 1/1、`agent-runner-serving` 1/1；`facet:facet-126f6db`（快照 `126f6db`，源 `gitee/main 49cd6a47bb`，ccr digest `sha256:9e81f150dbe2d440d11db841a1d9d2cb74288bd149505e7b670acf074ee9eaa2`）运行于 `facet` 1/1。
- **发现并修复**：首次 Pod 内复检发现 facet 独立片 `Dockerfile.facet` 漏了 `COPY /app/rbac ./rbac`（platform 同片 `Dockerfile` 有），`node scripts/rbac-onboarding.mjs check --service acp-chat` 报「服务清单目录不存在：/app/rbac/services」。已在 `Dockerfile.facet` runtime 阶段补 `COPY --from=builder /app/rbac ./rbac`，`test/rbac-image-manifests.test.mjs` 同时锁 `Dockerfile` 与 `Dockerfile.facet`（3 pass/0 fail）。
- **部署仓**：GitHub main `ce469c22`（`facet.yaml` 滚 `facet:facet-126f6db`；platform/agent-runner 保持 `sha-619a289`），gitee main 已快进一致；ArgoCD `all-services-prod` 已同步 rev `ce469c22`。
- **生产复检三项（4.1）**：
  - 四 Deployment 镜像：`platform`/`agent-runner-c`/`agent-runner-serving` = `platform:sha-619a289`、`facet` = `facet:facet-126f6db`，readyReplicas 各 1。
  - Pod 内：`HAS_RBAC_ASSETS` + `RBAC_ONBOARDING_CHECK OK services=1 actions=40 errors=0 warnings=0`（`acp-chat [internal/enforce] roles=4 scan=40/40 routes`）。
  - 公网：`facet /api/health` 200、`/api/rbac/settings` 401、`/api/rbac/catalog` 401；`platform /healthz` 200、`/api/rbac/catalog` 401。
- **posture 边界**：生产当前未配置 `RBAC_IDENTITY_SECRET` / `RBAC_IDENTITY_REQUIRE=1`，保持兼容默认档；入口签发方接入时按 6.25 配置密钥与 `RBAC_ENTRY_ISSUER_TOKEN`，再分批开严格模式。

### 6.27 生产严格身份模式启用与 token-only GET 挂起修复（2026-12-26，fix 车道）

- **生产 Secret（带外，未打印值）**：`platform-secrets` 增 `RBAC_IDENTITY_SECRET`（随机）与 `RBAC_IDENTITY_REQUIRE=1`；`facet-secrets` 增 `RBAC_ENTRY_ISSUER_TOKEN`（随机）。
- **生产镜像**：facet `ccr.ccs.tencentyun.com/law-bench/facet:facet-c4522e1`、platform `platform:sha-c4522e1` ready=1；公网 `https://facet.finddatatech.cloud/api/health` 200、`https://platform.finddatatech.cloud/healthz` 200；Pod 内 settings 返回 `configured:true, require:"1", issuerConfigured:true`。
- **严格模式生产实证（facet-c4522e1）**：
  - `POST /api/rbac/identity/sign` 用 `x-rbac-issuer-token` → 200，`rbac1.*` 短票，`issuedBy: issuer-token`。
  - 裸 `x-facet-agent-id` 调 `POST /api/rbac/authorize` 与 `POST /api/mypacks` → 401 `RBAC_IDENTITY_INVALID` / `reasonCode=RBAC_IDENTITY_REQUIRED`。
  - 伪造 `rbac1.*` → 401 `RBAC_IDENTITY_INVALID` / `BAD_SIGNATURE`。
  - 合法短票调 `POST /api/rbac/authorize` → 200，`decision=false, verdict=default-deny`；调 `POST /api/mypacks` → 403 `RBAC_DENIED`（身份闸通过，策略默认拒绝）。
  - `rbac_decisions` 已落生产 row：`identity:rbac` allow（`channel=rbac-entry-issuer`）、`/api/mypacks` create default-deny（`channel=facet-api`）、`api:prod-rbac-probe/read` read default-deny（`channel=business-api`）。
- **发现并修复的 bug**：token-only 主体（合法 `rbac1.*`、无人类 user）调 `GET /api/rbac/settings|catalog|policies` 会无限挂起。根因是 `facet/rbac-routes.js` `requireUser()` 验签通过后返回 `user`（null），调用方 `if (!requireUser(req,res)) return;` 误判为失败而不响应。修复：`return user ?? true;`，并在 `test/rbac-entry-identity-routes.test.mjs` 新增严格模式合法 token 调 `GET /api/rbac/settings` 返回 200 且 `identity.require=true` 的回归断言。
- **提交与验证**：gitee/main `cbd74628f9 fix(rbac): token principals pass requireUser and do not hang GET /api/rbac/*`；`node --test test/rbac-entry-identity-routes.test.mjs` 6/6 pass。修复已在 main，尚未进入当前生产镜像 `facet-c4522e1`（随下一次快照生效）。
- **边界**：生产 `rbac_policies=0`、`rbac_settings=0`，严格模式下开发 agent 持有合法票仍会 default-deny（403）；需按开发角色导入策略后再开放给开发。`facet-host` 657 动作、`law-bench` 252 动作仍 shadow。

### 6.28 token-only GET 修复上生产与 acp-chat 角色策略播种（2026-12-26，fix 车道）

- **生产镜像**：快照 `744546d`（源 `gitee/main 76fd19cc5a`）→ facet 镜像 `facet:facet-744546d`（ccr digest `sha256:833d652777c1b1c1eac1caf84999b44c9d62414abbd17c4fa6e28b6c0e101fdf`）；部署仓提交 `bb4a6cd3` 仅滚 `all-services/prod/facet.yaml`；ArgoCD 同步后 facet 1/1 Running、公网 `/api/health` 200。
- **严格模式修复复测（Pod 内 3200）**：入口 token 签出 admin 短票后，`GET /api/rbac/settings` 200（`require=true`）、`GET /api/rbac/catalog` 200、`GET /api/rbac/policies` 200，均 5 秒内返回，不再挂起；`POST /api/rbac/authorize` 未授权资源仍 default-deny。
- **策略播种 CLI**：新增 `scripts/rbac-policy-seed.mjs`，通过 `POST /api/rbac/identity/sign` 以 `RBAC_ENTRY_ISSUER_TOKEN` 换 admin 短票，按 `rbac-onboarding plan --service <svc>` 幂等补齐缺失策略（已存在的 id 不再重复创建），支持 `--dry-run`；新增 `test/rbac-policy-seed.test.mjs`（stub 签票校验 principal.roleId=admin，首次 added=112 present=1，二次 added=0 present=113）。
- **生产 acp-chat 策略**：执行 `node scripts/rbac-policy-seed.mjs --base https://facet.finddatatech.cloud --services acp-chat` → `added=112 present=1 failed=0`；复跑 `added=0 present=113 failed=0`；`GET /api/rbac/policies` 返回 113 条。
- **生产角色裁决实证**：viewer 读 `api:acp-chat/harnesses-list` → `decision=true verdict=allow`；viewer 写 `api:acp-chat/rule-publish` → `decision=false verdict=deny`；coder 写 `api:acp-chat/rule-publish` → deny（coder 不含规则发布）；coder 写 `api:acp-chat/file-write` → `decision=true verdict=allow`。
- **生产 facet-host 策略**：执行 `node scripts/rbac-policy-seed.mjs --base https://facet.finddatatech.cloud --services facet-host` → `added=1626 present=0 failed=0`；复跑 `added=0 present=1626 failed=0`；`GET /api/rbac/policies` 共 1739 条（acp-chat 113 + facet-host 1626）。实证 viewer 读 `api:facet-host/acp-chat-files` allow；operator 写 `api:facet-host/zhiyu-im-bridge-bots-bot-id-room-put` allow，viewer 对同一写动作 deny。
- **边界**：`facet-host` 清单 mode 仍为 shadow（运行时已由 strict identity + 角色策略裁决，控制面可切 enforce 标注）；`rbac_settings=0`（使用运行时默认档）；`law-bench` 仍 shadow。

### 6.29 law-bench 真实 app 切 enforce + facet-host 清单切 enforce（2026-12-26，fix 车道）

- **law-bench 清单**：`rbac/services/law-bench.json` 由 shadow 切 enforce（`mode=enforce`、`rollout.stage=enforce`、`rollout.since=2026-12-26`、`identity.require=true`，252 动作 / 5 角色）。`RBAC_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-onboarding.mjs check --service law-bench` → `RBAC_ONBOARDING_CHECK OK services=1 actions=252 errors=0 warnings=0`（`law-bench [external/enforce] roles=5 scan=252/252 routes`）。
- **真实上游**：在本地启动真实 `law-bench-internal` FastAPI app（`uvicorn src.web.app:app --port 8010`，openapi 74 routes；用远端库 `pg_dump` 恢复出的本地副本 `law_bench_rbac_test`，真实 Logto `verify_reachable() -> LOGTO_REACHABLE_OK`，API key 仅写入本地副本库）；独立 Facet 3270（播种 law-bench 687 条角色策略）+ `rbac-proxy 3290`（`LAW_BENCH_API_URL=http://127.0.0.1:8010`）。
- **shadow 观察**：viewer `GET /api/rubrics` → 200 `x-rbac-mode=shadow x-rbac-verdict=allow`；viewer `POST /api/rubrics` → 201 且 `x-rbac-verdict=deny`（影子档只记录不拦，上游实际落库）；`/api/rbac/decisions` 出现 `channel=business-api:law-bench` 两条（allow / deny）。
- **enforce 清单实证**：
  - viewer `GET /api/rubrics` → 200，`x-rbac-mode=enforce x-rbac-verdict=allow`；
  - viewer `POST /api/rubrics` → 403 `code=RBAC_DENIED`，`rubrics` 总数 95→95、目标行 0（上游未执行）；
  - operator `POST /api/rubrics` → 201，`x-rbac-verdict=allow`，目标行落库 1；
  - 无 RBAC 凭证 → 401 `RBAC_IDENTITY_INVALID`（缺凭证）；伪造凭证 → 401 `BAD_SIGNATURE`；
  - 撤销即拒：lawyer 对 `api:law-bench/post-api-rubrics` 初始 403 → 临时 allow 策略后 201 且落库 1 行 → `DELETE /api/rbac/policies/<id>` 返回 200 → 下一请求 403 且目标行 0。
- **facet-host 清单**：`rbac/services/facet-host.json` 从 shadow 切 enforce（`mode/rollout.stage=enforce`、`identity.require=true`）；`scripts/rbac-host-wire-gen.mjs` 生成器默认值同步为 enforce，重新生成后 663 动作（346 写 + 317 读，比旧清单多 6 动作，新增 `/api/voice/captures/:id/minutes` 等）；`test/rbac-host-wire.test.mjs` 断言更新，`node --test test/rbac-host-wire.test.mjs test/rbac-image-manifests.test.mjs` 7/7 pass；`node scripts/rbac-onboarding.mjs check --service facet-host` → `OK services=1 actions=663 errors=0 warnings=0`。
- **本地整套栈**：`scripts/rbac-local-stack.mjs` 纳入 law-bench（真实 app 上游 8248、rbac-proxy 3269，自动在本地副本库铸测试 key，可用 `LAW_BENCH_RBAC_DSN` 切换副本库），`test/rbac-local-stack.test.mjs` 端口契约更新到 3250–3269；`FD_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-local-stack.mjs up` → `LOCAL_STACK_VERIFY 20/20 passed`（law-bench 行：viewer GET 200 allow / viewer POST 403 / 无凭证 401），ERP 6/6、RESEARCH 9/9、ZHESI 6/6、ACP_CHAT 6/6，栈内业务角色回归全部通过；`node --test test/rbac-local-stack.test.mjs` 5/5 pass。
- **边界**：law-bench 本轮是「真实 app + 本地恢复副本库」（不写远端 law_bench 业务数据）；线上 law-bench 域名接入 rbac-proxy 与生产策略播种另行落生产，Facet 生产 `rbac_settings`/facet-host 663 策略补齐见下条记录。

### 6.30 生产 rbac_settings 显式落库 + facet-host/law-bench 策略补齐（2026-12-26，fix 车道）

- **生产状态基线**：`kubectl --context cheap -n fd-prod get deploy facet` 显示当前 `facet:facet-12e500f`、ready=1/1（前一轮并行发布滚动完成后核对），公网 `https://facet.finddatatech.cloud/api/health` 200。
- **rbac_settings 显式化**：使用 `facet-secrets` 的 `RBAC_ENTRY_ISSUER_TOKEN` 签发 admin 短票后：
  - `GET /api/rbac/settings` → 200：`defaultEffect=deny`、`fallbackDefaultEffect=deny`、`identity.configured=true`、`identity.require=true`；
  - `POST /api/rbac/settings {"defaultEffect":"deny"}` → 200 `{"ok":true,"defaultEffect":"deny","saved":{"effect":"deny"}}`；
  - 回读 `updated={"value":{"effect":"deny"},"updatedBy":"agent:rbac-settings-check","updatedAt":"2026-12-25T20:24:18.019Z"}`，确认不再依赖无行 fallback。
- **生产策略补齐（facet-host 663 动作差额）**：
  - `RBAC_ENTRY_ISSUER_TOKEN=… node scripts/rbac-policy-seed.mjs --base https://facet.finddatatech.cloud --services acp-chat,facet-host --dry-run` → `added=17 present=1739 failed=0`（新清单新增 6 动作的角色策略差额）；
  - 正式播种 → `added=17 present=1739 failed=0`；复跑 → `added=0 present=1756 failed=0`。
- **生产策略补齐（law-bench 687 条）**：`--services acp-chat,facet-host,law-bench --dry-run` → `added=687 present=1756 failed=0`；正式播种 → `added=687 present=1756 failed=0`；复跑 → `added=0 present=2443 failed=0`。生产 active policies 现为 acp-chat 113 + facet-host 1643 + law-bench 687 = 2443。
- **生产角色裁决实证（公网 `POST /api/rbac/authorize`）**：viewer 签短票读 `api:law-bench/get-api-rubrics` → `decision=true verdict=allow`（命中 `law-bench-viewer-get-api-rubrics`）；viewer 写 `api:law-bench/post-api-rubrics` → `decision=false verdict=deny`；operator 读同一资源 → allow（`law-bench-operator-get-api-rubrics`）；operator 写 → allow（命中 `law-bench-operator-post-api-rubrics`）。
- **回归**：`RBAC_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-onboarding.mjs check --service law-bench` → `actions=252 roles=5 scan=252/252 errors=0 warnings=0`；`check --service facet-host` → `actions=663 errors=0 warnings=0`；`node --test test/rbac-local-stack.test.mjs test/rbac-host-wire.test.mjs test/rbac-image-manifests.test.mjs` → 12/12 pass。
- **边界**：本轮未改动生产 Deployment 镜像（观察到的 `facet-12e500f` 是并行发布结果）；law-bench 生产域名尚未挂 rbac-proxy，生产侧仅完成策略与设置数据落库；law-bench 真实请求实证在本地副本库 + 本地整套栈完成（`LOCAL_STACK_VERIFY 20/20 passed`）。

### 6.31 生产 facet 镜像滚入 enforce 清单（2026-12-26，paas-release + fix 车道）

- **镜像与回灌硬门**：公开快照 `79eb307`（paas HEAD `41b6769b03`，包含 RBAC 提交 `4f2c1b52c2` 与 `9db02f6` 全部）由 `facet-image` run `51845347291` success，hkccr 铸不可变 tag `facet-79eb307`（digest `sha256:8b9a89e157404e06fd5111cde12b0a8e9e9c5462f5be66fff7acc8f2d63fd5c6`）；cheap9 relay 回灌后 ccr 可见，`skopeo inspect --raw` 在 hkccr/ccr 两侧均为 `sha256:f6e286c6b88847571db81d52eef0dcbe8cff89404a64b0c48ae930f163974405`（ccr digest `sha256:f6e286c6b88847571db81d52eef0dcbe8cff89404a64b0c48ae930f163974405`）。
- **部署仓滚动**：部署仓 `fd-infra-deploy` `all-services/prod/facet.yaml:127` 从 `facet:facet-9db02f6` bump 到 `facet:facet-79eb307`（commit `49b6e53`，github 与 gitee 同步）；ArgoCD `all-services-prod` 硬刷新同步 revision `49b6e535b8d1fe7b2d969a6a965accf8f6adf53b`。
- **生产就绪与镜像内清单**：新 Pod `facet-6486657d78-7s5vq` 1/1 Running、ready=1/1，image `ccr.ccs.tencentyun.com/law-bench/facet:facet-79eb307`，imageID `sha256:f6e286c6b88847571db81d52eef0dcbe8cff89404a64b0c48ae930f163974405`；Pod 内读取 `/app/rbac/services/{law-bench,facet-host}.json` → 两者 `mode=enforce`、`identity.require=true`，动作数分别 252 / 663；acp-chat Pod 内 `rbac-onboarding check` → `internal/enforce actions=40 roles=4 scan=40/40 routes`。
- **生产公网复检**：`GET https://facet.finddatatech.cloud/api/health` → 200 `{"ok":true,"service":"facet"}`；admin 短票 `GET /api/rbac/settings` → 200 `defaultEffect=deny fallback=deny identityRequire=true`；`GET /api/rbac/policies` → 200 active=2443 total=2443；`rbac-policy-seed --services acp-chat,facet-host,law-bench --dry-run` → `added=0 present=2443 failed=0`；`POST /api/rbac/authorize` → viewer 读 law-bench `get-api-rubrics` allow（`law-bench-viewer-get-api-rubrics`）、viewer 写 `post-api-rubrics` deny、operator 读 allow（`law-bench-operator-get-api-rubrics`）、operator 写 allow（`law-bench-operator-post-api-rubrics`）。
- **边界**：Pod 内 `rbac-onboarding check --service law-bench` 因镜像不带 `law-bench-internal` 源码仓而只报扫描跳过（清单本身已加载为 enforce/252，本地带 `RBAC_REPOS_ROOT` 的 check 为 252/252 0 错）；`facet-host` 为内部宿主无 scan 仓；law-bench 生产域名尚未挂 rbac-proxy，生产侧当前为策略/设置数据 + 主机清单 enforce 就绪，真实请求拦截实证在本地副本库 + 本地整套栈完成（6.29/6.30）。


### 6.32 知验台 RBAC 服务标识切 `zhiyantai`（2026-12-26，全链路重命名阶段 1）

- **清单与服务标识**：`rbac/services/law-bench.json` 重命名为 `rbac/services/zhiyantai.json`，`service=zhiyantai`、`title=知验台 API`、`identity.audience=zhiyantai`、`upstream.baseUrlEnv=ZHIYANTAI_API_URL`，仍为 `mode=enforce`、`identity.require=true`、252 动作/5 角色；`rbac/onboarding-sources.json` 与 `rbac/domains.json` 的 service 引用同步改为 `zhiyantai`（领域 id `law-workbench` 暂留，待产品目录阶段一起迁）。
- **本地栈**：`scripts/rbac-local-stack.mjs` 的知验台服务项改为 `zhiyantai`（端口 3269/上游 8248 不变，仓库路径仍指向 `law-bench-internal` 待仓库重命名阶段切换；DSN 支持 `ZHIYANTAI_RBAC_DSN` 优先并兼容旧 `LAW_BENCH_RBAC_DSN`，key 文件改为 `zhiyantai.key`）。
- **验证**：`RBAC_REPOS_ROOT=/Users/chengsishi/finddata node scripts/rbac-onboarding.mjs check --service zhiyantai` → `RBAC_ONBOARDING_CHECK OK services=1 actions=252 errors=0 warnings=0`、`zhiyantai [external/enforce] actions=252 roles=5 scan=252/252 routes`；`node --test test/rbac-local-stack.test.mjs test/rbac-image-manifests.test.mjs` → 8/8 pass（`test/rbac-host-wire.test.mjs` 因并行新增宿主路由未入清单而独立报红，与本改名无关）。
- **过渡**：生产旧 service id `law-bench` 的 687 条策略暂保留用于回滚；新 `zhiyantai` 687 条策略待含本提交的 facet 镜像滚动后补种；仓库/镜像/命名空间/公网域名在后续阶段迁移，`lawbench.finddatatech.cloud` 保留兼容入口。
