# agent-rbac-external-proxy Specification

## Purpose

锁定 agent-rbac 故事 `us-rbac-external-proxy` 的验收口径：外部业务系统（ERP 等）不改代码，在前面挂 `scripts/rbac-proxy.mjs` 接入代理，按 `rbac/services/<service>.json` 同一份清单先送 Facet `POST /api/rbac/authorize` 统一裁决并落决策日志；支持 shadow 观察后切 enforce，裁决点故障 fail-closed 不裸奔。作为该故事的规格与执行证据口径。

## Requirements

### Requirement: 授权读经接入代理先送 Facet 验签裁决，放行后转发且不泄露入口凭证

`scripts/rbac-proxy.mjs` SHALL 按 `rbac/services/<service>.json` 清单匹配路由，对清单内请求先 `POST <facet>/api/rbac/authorize`：入口 `x-rbac-identity` 凭证 MUST 原样送 Facet 验签，authorize body MUST 带凭证主体、资源 `api:<service>/<action>`、动作、通道 `business-api:<service>` 与 query/路径/body 合并的 `args`；裁决放行（或 shadow 档）才转发上游。转发 MUST 剥离入口 RBAC 与裸身份头并注入本次裁决的 `x-rbac-*` 头，同时 MUST 落一条决策日志。

#### Scenario: A1 授权读经代理先裁决后转发
- **GIVEN** `rbac/services/erp.json`、桩上游 HTTP 服务与有效签名 service 凭证（主体 `service:erp-proxy`，受众 `erp`），策略允许 `read` 于 `api:erp/orders-list`
- **WHEN** 经 `scripts/rbac-proxy.mjs`（enforce 档）请求 `GET /erp/supply-chain/v1/ue/orders?page=2`，携带 `x-rbac-identity` 及伪造的入口身份头
- **THEN** 时序为 `authorize` 先于 `upstream`；authorize 收到原样凭证与 `principal={kind:"service",id:"erp-proxy"}`、`action=read`、`resource=api:erp/orders-list`、`channel=business-api:erp`、`args.page="2"`；上游恰好收到 1 次请求，带 `x-rbac-verdict=allow`、`x-rbac-principal=service:erp-proxy`、`x-rbac-mode=enforce`、`x-rbac-resource=api:erp/orders-list`，且收不到 `x-rbac-identity`、`authorization` 与裸 `x-facet-*` 入口身份头；决策日志 1 条 allow

### Requirement: enforce 档按条件策略拒绝写动作且不触达上游，body 字段进入 args

清单内写动作在 enforce 档且裁决拒绝时，代理 MUST 返回 `403` 且响应体 `code=RBAC_DENIED`（带 `resource` / `action` / `verdict` / `principal`），MUST NOT 转发上游；请求 JSON body 字段 MUST 合并进 authorize 的 `args` 与条件上下文 `context.args` 供条件策略求值，满足条件时 MUST 放行并按原 body 转发上游。

#### Scenario: A2 enforce 写 orders-create 403 且条件由 body 求值
- **GIVEN** 同一只读 service 凭证；策略 `erp-proxy-create-small` 对 `api:erp/orders-create` 的 `create` 放行并带条件 `args.amount <= 1000`
- **WHEN** 在 enforce 档经代理 `POST /erp/supply-chain/v1/ue/orders`，body 为 `{"amount":5000,"sku":"A1"}`，随后同一凭证同一策略 body 为 `{"amount":500,"sku":"A2"}`
- **THEN** 第一次请求返回 `403 RBAC_DENIED`（`resource=api:erp/orders-create`、`action=create`），上游请求数为 0，authorize `args.amount=5000`、`args.sku="A1"`、`context.args.amount=5000`，决策日志 1 条 `decision=false`；第二次请求返回 200 并转发上游 1 次（上游收到 `x-rbac-verdict=allow` 与原 body `amount=500`），决策日志命中 `erp-proxy-create-small`

### Requirement: shadow 档只记不拦，裁决点故障 fail-closed，清单外写拒绝，/health 直通

shadow 档裁决拒绝时代理 MUST 仍转发上游，同时在入口响应与上游请求头带 `x-rbac-mode=shadow` 与字面量 `x-rbac-verdict=deny`。Facet 不可达、超时、非 2xx 或响应缺少布尔 `decision` 时 MUST 返回 `503 RBAC_UNAVAILABLE` 且 MUST NOT 转发上游。清单外写请求（`guard.unmatched=deny` 默认）MUST 返回 `403 RBAC_ROUTE_UNMAPPED`、不转发、不调用裁决点。`GET /health` 与 `/healthz` MUST 直通返回 `200 {ok:true,...}` 健康响应，不转发上游也不访问裁决点。

#### Scenario: A3 shadow 转发、Facet 故障 503、清单外写 403、/health 直通
- **GIVEN** shadow 档代理、Facet 端口已关闭的代理、Facet 返回 `200 {ok:true}`（无布尔 decision）的代理与 enforce 档代理，同一有效签名凭证
- **WHEN** 依次经代理调用 shadow 写 `orders-create`（`amount=5000`）、向不可达/非法 Facet 代理发授权读、向 enforce 代理发清单外 `POST /erp/supply-chain/v1/not-in-manifest`、向 enforce 代理发 `GET /health`
- **THEN** shadow 返回 200 且入口与上游头均为 `x-rbac-mode=shadow`、`x-rbac-verdict=deny`（上游转发 1 次）；Facet 不可达与返回非法均返回 `503 RBAC_UNAVAILABLE` 且上游请求数不增；清单外写返回 `403 RBAC_ROUTE_UNMAPPED` 且不转发、不调用裁决点；`/health` 返回 200 `ok=true` 且不转发、不调用裁决点

### Requirement: /api/rbac/authorize 按签名凭证主体裁决并落日志，忽略伪造 principal

`POST /api/rbac/authorize` 对签名 service 凭证 MUST 按凭证验签得到的主体裁决，MUST NOT 采用请求体 `body.principal`（即使 body 携带伪造的人类/Agent 主体）；每次成功认证的调用 MUST 落一条决策日志（含主体、资源、动作、通道与裁决）。无凭证 MUST 返回 401，坏凭证 MUST 返回 `401 RBAC_IDENTITY_INVALID`，两者均 MUST 在有界时间内返回且 MUST NOT 落决策日志。

#### Scenario: A4 凭证主体优先于 body.principal，无/坏凭证 401 不挂起
- **GIVEN** 真实 `registerRbacRoutes` 的 `POST /api/rbac/authorize`、签名 service 凭证（主体 `service:erp-proxy`，受众 `facet`）与允许 `api:erp/orders-list` 的 `read` 策略
- **WHEN** 带签名凭证调用 authorize，body 携带伪造的 `principal:{kind:"agent",id:"spoofed-boss"}`；随后分别不带凭证、带 `rbac1.bad.signature` 调用同一端点
- **THEN** 伪造请求返回 200 且 `decision=true`、响应 `principal={kind:"service",id:"erp-proxy"}`，决策日志 1 条 `principalKind=service`、`principalId=erp-proxy`、`resource=api:erp/orders-list`；无凭证与坏凭证分别在 3 秒超时保护内返回 401（坏凭证 `code=RBAC_IDENTITY_INVALID`）且决策日志仍为 1 条

### Requirement: 故事场景判据可复跑（自包含端到端测试 + 真 CLI 子进程探针）

`test/rbac-external-proxy-story.test.mjs` SHALL 以 `node --test` 在进程内真起 `registerRbacRoutes`、`startProxy` 与桩上游 HTTP 服务覆盖 A1–A4；`scripts/test-rbac-external-proxy.mjs` SHALL 真起子进程 `node scripts/rbac-proxy.mjs`（CLI 参数解析、`RBAC_IDENTITY_SECRET` 环境、端口监听、SIGTERM 退出）配合真 Facet 路由、桩上游与真签名凭证逐场景复跑，接受 `--story us-rbac-external-proxy --scenario A1|A2|A3|A4` 或 `--all`，输出 `PASS us-rbac-external-proxy <scenario>` 与末行 `RBAC_EXTERNAL_PROXY pass`；未知参数/场景 MUST 退出 2，任一断言失败 MUST 具名报红非零退出，缺依赖失败 MUST NOT 放绿。

#### Scenario: 四条场景两条判据均可复跑
- **WHEN** 运行 `node --test test/rbac-external-proxy-story.test.mjs`，以及 `node scripts/test-rbac-external-proxy.mjs --all`（或逐场景 `--story us-rbac-external-proxy --scenario A1|A2|A3|A4`）
- **THEN** 端到端测试 4/4 pass；探针输出 `PASS us-rbac-external-proxy A1|A2|A3|A4` 且末行 `RBAC_EXTERNAL_PROXY pass`，exit 0；任一断言失败或参数非法时非零退出并具名输出