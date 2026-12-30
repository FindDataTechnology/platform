# law-workbench-solution-observability Specification

## Purpose
锁定法律领域解决方案 `us-lw-solution-observability` 的观测与证据口径：`/solution` 管理看板与 `GET /api/solution/legal/metrics` 以同一把 `X-API-Key` 同源同口径输出服务健康、工作台运行、法律域质量指标、检索评测快照与可复跑验证清单；未实探或上游不可用时显式标 `unknown` / `blocked` / `warn` 并说明原因、不折算为通过；`scripts/verify_legal_solution.py` 经真实 HTTP 复跑同一份检查并输出 `legal-solution-verification/v1` 证据 JSON。

## Requirements

### Requirement: /solution 管理看板与 legal-solution-metrics/v1 JSON 同源同口径
已登录且具备 `content:read` 权限的调用者 SHALL 能通过同一把 `X-API-Key` 访问 `GET /solution` 与 `GET /api/solution/legal/metrics`：页面 MUST 返回 200 并展示核心指标、服务健康、法律域质量指标、检索评测快照与验证清单；JSON MUST 返回 `schema=legal-solution-metrics/v1`，且包含 `schema` / `as_of` / `overall` / `health` / `kpis` / `workbench` / `pipeline` / `domain_quality` / `retrieval` / `verification`。匿名请求 MUST 401，缺少 `content:read` 的凭据 MUST 403。

#### Scenario: 已登录并具备 content:read 访问 /solution 与 /api/solution/legal/metrics
- **GIVEN** 已登录并具备 `content:read` 权限（使用同一把 `X-API-Key`）
- **WHEN** `GET /solution` 与 `GET /api/solution/legal/metrics`
- **THEN** 页面返回 200 且包含核心指标、服务健康探针、法律域质量指标、检索评测快照与验证体系（可复跑清单 `scripts/verify_legal_solution.py`）五个区块及全部指标值；JSON 返回 `schema=legal-solution-metrics/v1`，包含上述 10 个必填字段，`health` 为 5 个核心服务 + 1 个依赖探针、`domain_quality.metrics` 按 8 项固定顺序给出且法律域 `crosswalk` 标为 `na`（不适用并写明口径）、`verification.checks` 按 6 项固定顺序给出

### Requirement: 未实探或上游不可用时显式标 unknown / blocked / warn 并说明原因，不折算为通过
当某项未实探、上游不可用或快照过期时，指标 JSON 与看板页面 MUST 显式给出 `unknown` / `blocked` / `warn` 状态并说明原因，MUST NOT 把该项折算为 `pass` / `ok` / `healthy`：judge 未实探 MUST 标 `unknown` 且展示「未实探」并写入原因（法律域质量达标 KPI 计入未通过分母而非全过）；统一模型网关 503 MUST 使 `llm_upstream` 验证项标 `blocked` 并说明真实 LLM 端到端验证暂不可跑；评测快照超过 30 天 MUST 标 `warn` / `stale=true` 并写明快照日期与「不是当前发布版本的实时复跑」；CronJob 不可读与工作台空样本 MUST 标 `unknown` / `warn` 并说明原因；`overall.status` 不得为 `healthy`。

#### Scenario: judge 未实探、统一模型网关 503、评测快照超过 30 天时查看看板与验证清单
- **GIVEN** judge 未实探、统一模型网关健康检查返回 HTTP 503、检索评测快照生成于 50 天前，且 CronJob 不可读、工作台尚无真实事项/运行
- **WHEN** 查看看板与验证清单
- **THEN** JSON 与页面均显式标出 judge `unknown`/未实探（KPI 6/7）、`llm_upstream` `blocked`（HTTP 503）、`retrieval`/`retrieval_eval` `warn`（快照已过期）、`cronjobs_health` 与 `workbench_usage` `warn` 并逐项说明原因，`overall.status=attention` 且计数为 pass=2 / warn=3 / blocked=1

### Requirement: scripts/verify_legal_solution.py 可复跑同一份检查并输出证据 JSON
`scripts/verify_legal_solution.py` SHALL 以同一把 API key 请求 `GET /api/solution/legal/metrics` 与 `GET /solution`，校验 schema/必填字段/页面区块并复跑指标内 `verification.checks` 与 `ui_page` 检查，输出 `schema=legal-solution-verification/v1` 的完整证据 JSON（含 `api_http_status` / `page_http_status` / `overall` / `counts` / `errors` / `checks` / 内嵌 `metrics`）；全部通过时退出 0，存在 warn/fail/blocked 且契约无误时退出 2，契约/鉴权/接口不可达时退出 3。证据 `checks` 中 6 个指标检查项的 id 与状态 MUST 与接口当前返回的 `verification.checks` 一致，并追加 `ui_page` 检查。

#### Scenario: 复跑验证脚本并输出证据 JSON
- **GIVEN** 同一份 `GET /api/solution/legal/metrics` 与 `GET /solution` 服务可经真实 HTTP 访问
- **WHEN** 以同一把 API key 运行 `python scripts/verify_legal_solution.py --base-url <local> --api-key <key> --out <file> --json`
- **THEN** `--out` 写出的证据 JSON 与 stdout 一致，包含 `schema=legal-solution-verification/v1`、接口/页面 HTTP 200、`errors=[]`，`checks` 为 6 个指标检查项加 `ui_page`（状态与指标 JSON 的验证清单一致）；全绿场景 `overall=healthy`（7 pass）退出 0，降级场景 `overall=attention`（pass=3/warn=3/blocked=1）退出 2 且内嵌 metrics 保留 judge `unknown` 等原始状态

### Requirement: 故事场景判据以兄弟仓真实实现执行为证据
`scripts/test-law-workbench-solution-observability.mjs` SHALL 通过 `scripts/law-workbench-solution-observability-probe.py` 加载兄弟仓 `law-bench-internal` 的真实 `src/solution/legal.py`、`packs/legal/web/solution.py`（`src/web/routes/solution.py` 兼容别名）、`src/web/templates/solution_legal.html` 与 `scripts/verify_legal_solution.py`，以最小 FastAPI 应用 + 内存假 DB + 固定离线观测经 TestClient 连真实 `X-API-Key` 鉴权通道执行两场景判据，并启动本机 uvicorn 让验证脚本走真实 HTTP 复跑；兄弟仓或运行依赖缺失时 MUST 报红（非零退出），不得放绿或改用静态文案断言。

#### Scenario: 两条场景判据可复跑
- **WHEN** 运行 `node scripts/test-law-workbench-solution-observability.mjs --story us-lw-solution-observability --scenario acc-lw-obs-1` 与 `--scenario acc-lw-obs-2`
- **THEN** 两条命令均退出 0 并输出 `pass us-lw-solution-observability.acc-lw-obs-N`；任一断言不成立或兄弟仓不可用时带具名 fail 非零退出
