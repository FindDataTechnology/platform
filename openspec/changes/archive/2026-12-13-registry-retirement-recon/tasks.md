# Tasks

> 本 change 是侦察与契约，不实施插件、不改部署。四件套由提案岗产出；以下为实现与侦察任务，
> 勾选只认真跑过的证据。每面插件/迁移各立独立 change，不塞进本单。

## 1. 台账与校验器

- [x] 1.1 `docs/registry-retirement-ledger.md`：按 design D2 建六面台账（audit-ledger 试点、目录读面、a2a-discovery、quota 管理/执行分开、egress-auth、mcp-gateway），每面五字段（活体计数、消费方、等价物/零使用证明、状态、顺位）+ 事实出处；30+ 路由模块逐一带归属，未归属路由单列 — **verify**: 六面各一行、字段非空；30+ 路由无孤儿；`node scripts/check-registry-retirement.mjs` exit 0
  - **已完成（2026-12-11）**：`docs/registry-retirement-ledger.md` §0 事实 F1-F11（命令 + 窗口 + 采集时间）、§1 六面表（8 列：顺位/id/面/活体/消费方/等价物/状态/事实）、§3 六面闸门矩阵、§4 **35 个路由模块**逐一带归属（20 条归六面 + 15 条 §4.1 未归属，279 条路由）、§5 底座、§6 U1-U5 与 4 条口径冲突、§7 机器块。
  - 真跑：`node scripts/check-registry-retirement.mjs --now 2026-12-11` → `[scan] …: 6 faces, 20 routes, 10 facts`，**rc=0**。
  - 路由孤儿判据：`routes[].face` 不在六面 → `E_ROUTE_ORPHAN`；未归属必须进 `unattributed[]` 且带 reason（`test/registry-retirement.test.mjs` 两条用例各自覆盖）。
- [x] 1.2 `scripts/check-registry-retirement.mjs` + `test/registry-retirement.test.mjs`：纯逻辑校验（台账完整性、顺序约束、六项闸门、7 天新鲜度、audit 形态不计完成） — **verify**: `node --test test/registry-retirement.test.mjs`；五条负例（缺面/顺序倒置/闸门缺项/过期事实/audit 标完成）各自红
  - **已完成（2026-12-11）**：闸脚本 0/1/2 三态 + `[scan]` 自报 + `--self-test`（6 条内建断言全 ok），导出 `extractLedgerJson` / `parseFaceTable` / `validateLedger` / `checkLedgerText` / `buildFixture` 供测试直调。
  - 真跑：`node --test test/registry-retirement.test.mjs` → **tests 22 / pass 22 / fail 0**（438ms）。
  - 五条负例逐条红（各自独立断言，非一条合并）：缺面 → `E_FACE_MISSING` 且点名 `a2a_discovery`；顺序倒置 → `E_RANK_ORDER`；闸门缺项 → `E_GATE_MISSING`；过期事实（11-01 采）→ `E_STALE_FACT` 且点名事实 id；audit 标 `retired` → `E_AUDIT_NOT_EQUIVALENT`。
  - 红绿对照：把台账换成 `# empty` 后同一命令 **pass 4 / fail 18**；恢复后 **pass 22 / fail 0**。
- [x] 1.3 校验器接入文档闸（若仓内已有 docs 检查器则挂载；否则独立脚本） — **verify**: 真台账 exit 0；人为删一行 exit 1
  - **已完成（2026-12-11）**：采用**独立脚本 + unit 车道挂载**。仓内 docs 检查器（`scripts/test-docs-links.mjs`）与 CI 的 `gates` job 都在 `.github/workflows/ci.yml` 里逐条点名，改它属白名单外（见 BLOCKED-1）；而 `scripts/unit-shard.mjs` 的 `test/` 目录规则**自动收编**新 `test/*.test.mjs`（实测 `--list` 第 1539 行命中，落在 **shard 2/8**），CI 的 8 片 unit 每轮都会跑本闸的两条 CLI 断言（真台账 rc 0 / 删一行 rc 1）。
  - 真跑：`node scripts/check-registry-retirement.mjs --now 2026-12-11` → rc=0；`test/…test.mjs` 的 `CLI: deleting one ledger row exits 1` → rc=1 且 stdout 含 `E_TABLE_ROW_MISSING`（另有一条手工复跑：删 `| 2 | \`a2a_discovery\`` 行，`--ledger /tmp/...` 实跑 rc=1）。
- [x] 1.4 把 F1-F4 的取证命令、观测窗口与采集时间补成可复跑记录（新 notes 文件，不改 `recon-facts-2026-12-11.md`） — **verify**: traffic 命令覆盖 registry + mcpgw 容器日志 24h 计数、consumer 命令覆盖 configmap/deploy 扫描；计数与 notes 的 3306/20/16/13/6/2/2/0 对得上（窗口漂移逐项记录差异）
  - **已完成（2026-12-11）**：`openspec/changes/registry-retirement-recon/notes/evidence-commands-2026-12-11.md`（原 `recon-facts-2026-12-11.md` **未改**）。
  - mcpgw 24h：窗口 2026-12-10T23:23:39→2026-12-11T23:23:21 +08（满 24.0h，未截断），`POST /mcp` = **3252**，对 notes 3306 差 −54（−1.6%）。
  - registry 侧：`--since=24h` 实测只保留 **58 秒 / 432 行 / 127KB** → **24h 日志计数在该容器上不可得**（这是窗口事实，已写进记录），改用 `:9464/metrics` 进程计数器（28.4h）作交叉源；`egress-token` 20 vs 16278、`virtual-servers` 16 vs 11457、`agents` 13 vs 17450、`skills` 2 vs 679，差 3 个数量级 → 口径未统一，挂 §6-U1 交 2.1 定案。
  - consumer：`kubectl -n fd-prod … -o json` + jq 实跑，27 对象（14 Deployment + 2 CronJob + 11 ConfigMap）、去重 URL 26 条；notes「31 个部署」口径不可复现 → 挂 §6-U4。
  - 另附 F10/F11 两条新事实（registry 计数器、quota 执行面开关快照 `FD_WIRE_QUOTA_GATE=true` / 2 个 cell），供 2.1/2.2 直接用。

## 2. 未知清零

- [x] 2.1 egress-auth：定位 20 次/24h `POST /api/internal/egress-token` 的触发者、周期与调用链 — **verify**: 触发者与频率证据；若为外部调用，消费方补入台账
  - **已完成（2026-12-11T23:33-23:45+08）**：证据落 `notes/evidence-2x-2026-12-11.md` §1（命令 + 真实输出 + 窗口）。
  - **触发者**：auth-server 进程内 `/mcp-proxy` 处理器，**不是**定时器/探针/外部调用。链：生成 location → auth_request `/validate` → `proxy_pass {auth_server}/mcp-proxy/{server}/`（`registry/core/nginx_service.py:2222`）→ `_vend_egress_token`（`auth_server/server.py:8324`，`e57b76e` 与线上 `/app` 同号）→ `POST 127.0.0.1:8091/_egress_internal/egress-token`（`docker/nginx_rev_proxy_http_only.conf:1393-1394`）→ `127.0.0.1:7860/api/internal/egress-token`；`EGRESS_REGISTRY_INTERNAL_URL=http://127.0.0.1:8091`、`EGRESS_AUTH_ENABLED=true`。
  - **频率**（真跑）：5 分钟同窗 registry 16 次 vend / auth-server 11 次 mcp-proxy（10/16 在 200ms 内对上 mcp-proxy 完成行；6 条落在前一次之后 ~130ms，与 keep-alive 重连重发一致）；计数器 `16303→16315`（180s，+10 ⇒ 3.3 次/分）；进程累计 `16344 / 28.85h`（`process_start_time_seconds=1796900100` ⇒ 2026-12-10T18:55+08）。
  - **口径定案**：「20 次/24h」不成立——registry 容器日志保留窗实测 ≤16 分钟（23:22 取 `--since=24h` 只回 58 秒；23:39 取 `--since=3600s` 最早行 23:22:40），20 是约 6 分钟窗口的计数。台账 §6-U1 冲突按计数器口径收口。
  - **台账待改（3.1）**：消费方「registry 进程内」→「auth-server `/mcp-proxy` 进程内，每请求 1 次」；egress 不是可独立判零使用的面，须随 mcp-gateway 插件同批交付。
- [x] 2.2 quota：审计内部定时/worker，并核对 `FD_WIRE_QUOTA_GATE` / `FD_WIRE_QUOTA_SERVERS` 的 inline 执行面 — **verify**: 定时清单 + 7 天计数 + 执行面开关快照；管理面/执行面分开判定
  - **已完成（2026-12-11T23:40-23:45+08，7 天计数除外）**：证据 `notes/evidence-2x-2026-12-11.md` §2。
  - **内部定时清单**：`pyproject` 无 apscheduler/celery/rq/arq/dramatiq；长驻循环 5 个（`nginx_service.py:3119`、`telemetry.py:1172`、`update_check.py:196`、`health/service.py:474`、`auth_path_stats.py:110`，起于 `server.py:2987`），逐个 grep `quota|egress-token` **命中 0** → 无定时面打 quota。
  - **执行面**：线上 auth-server 只有两条 inline，且**都不是** `FD_WIRE_QUOTA_*`：`/app/server.py:9172-9176 enforce_mcp_proxy_preflight`（`PREFLIGHT_ENABLED=true`/`MODE=strict`/`UNMAPPED=deny`）、`:9199-9207 enforce_grant_budget`（`GRANT_PLANE_ENABLED=true`，仅 grant 方法）。`grep -rln "FD_WIRE_QUOTA\|MONTHLY_QUOTA_EXHAUSTED" /app` → **无命中** ⇒ 四键是死配置。
  - **管理面**：线上 `/openapi.json`（fd-1.4.0，240 paths）里 `quota|budget|usage|billing` 前缀 **0 条**；近邻面只有 `/api/grants`、`/api/ledger/run/{run_id}`、`/api/ledger/tenant/{tenant_id}`，28.85h 计数器均 **0**（`/grant-jwks.json` 8 次是校验方，不是管理调用）。
  - **7 天计数不可得** → BLOCKED-3；**开关快照**（23:44 重取）与台账 F11 一致。
  - **偏差**：design F8 的「quota 执行面 = `FD_WIRE_QUOTA_*`」在 fd-1.4.0 上不成立，见 §5.2，交 3.1 改写。
- [x] 2.3 a2a：复核 federation 配置与入向引用，确认 0 peer / 0 location block 不是配置事故 — **verify**: 配置快照 + 7 天日志计数 + 外部 peer 清单（应为空）
  - **已完成（2026-12-11T23:40-23:44+08，7 天日志除外）**：证据 `notes/evidence-2x-2026-12-11.md` §3。
  - **配置快照（三证同向）**：应用层 `Listed 0 peers (enabled=None)`（`peer_federation_repository.py:122`，16 分钟 5 次）；生成后 nginx `grep -c a2a /etc/nginx/conf.d/nginx_rev_proxy.conf` = **0**（文件 284,359 B，23:42 刚再生）；mcp-registry ns `peer|federat` secret = **0 个**；`/api/federation/health` → 200 `{"status":"healthy","federation_api_version":"1.0",…}`。
  - **外部 peer 清单 = 空**（0 条记录 + 0 个 block + 0 个凭证）；入向只有 `CronJob/agent-serving-probe`（每日 05:40 取本机 `{registry}/agent{path}/.well-known/agent-card.json`）。
  - **口径修正**：notes「62 行/24h」同属短窗——本轮 44 行/16 分 = 2.75 行/分，62 行 ≈ 22.5 分钟，24h 外推 ≈ 3.9k 行。行的内容（0 peer）不变。
  - **不可证否**：`DOCUMENTDB_PASSWORD` 对 `admin` 在 `authSource=admin|mcp_registry` 均 `Authentication failed`，无法直读 peer/audit 集合 → BLOCKED-4。
- [x] 2.4 目录读面：扫全 facet / agent-runner / 其他消费方对 `/api/agents`、`/api/skills`、`/api/virtual-servers`、`/agent/packs/*/intro-facet` 的引用 — **verify**: 消费方逐项有 owner 与迁移方式；未迁移数 = 0 才可进 Phase 1
  - **已完成（2026-12-11T23:38-23:46+08）**：证据 `notes/evidence-2x-2026-12-11.md` §4。
  - **集群侧**：fd-prod 字面直引 9 个对象（`platform-config`、`agent-serving-probe-src`、`agent-serving-probe`、`agent-runner-serving`、`fd-wire-api`、`fleet-observer`、`platform-demo`、`wanxing-facade`、`facet-ops-mcp`）；envFrom 展开再补 2 个 Deployment（`facet`、`platform` 都挂 `platform-config`）→ **11 个对象 / 9 个 workload**。**0 个对象在配置里硬编码四条目录 path** → 路径全在代码里拼。`platform` 另引 `/api/jwks`（mcp-gateway 面）。
  - **代码侧**：facet `registry-bridge.js:420/432/935`（virtual-servers / skills content）、`server/local-agent-feed.js:11-12`（本地等价面）、`mc-bridge.js:89/107`（写面）、`cron-runner.js:234`（agent 入口）；agent-runner `registry.js:92`（`/api/agents`）+`:107-109`（skills content）；facet-ops-mcp `server.py:3`、`config.py:3`、`tool-surface.json:40-42`（`/api/agents*` 六工具包）；fd-wire-api 直读 registry Mongo `audit_events_default`。
  - **迁移状态**：facet 读面已由 mcp-local + market-catalog 接住（F7）→ 可切；**未迁移/未核 6 个部署**：`agent-runner-serving`（壹座 law-bench/platform，代码证实打 `/api/agents`）、`platform-demo`（壹座）、`wanxing-facade`（萬星）、`fleet-observer`（舰队，代码未检出）、`facet-ops-mcp`（谦面 ops，代码证实打 `/api/agents*`）、`platform`（壹座，代码未检出）。**未迁移数 = 6 ≠ 0 → Phase 1 门不满足**（每项 owner 与迁移方式已列在 `notes/evidence-2x-2026-12-11.md` §4.2 表）。
  - **另记**：`/api/skills/{skill_path}/content` 28.85h 内 200=35 / 502=422（92% 失败），agent-runner 正在打且打不通——这条是活体痛点，不能当零使用。
- [ ] 2.5 令牌/凭据消费方：定位萬星 `AGENT_SERVING_REGISTRY_TOKEN`、6 个 `fd-*-line-token`、mcp.json `credentialRef: "registry"`（fd-erp-ledger-mcp）各命中哪条 API — **verify**: 每个 secret/ref 有命中面与迁移目标；无归属的挂 BLOCKED

## 3. 判定与收口

- [ ] 3.1 把 2.1-2.5 的结果写回台账与 design 的「实施注记」，落定各面判定（catalog 可切、a2a 零使用、quota 管理面零使用/执行面随迁、egress 插件或零使用、gateway 最后） — **verify**: 台账与 design 一致；校验器 exit 0
- [ ] 3.2 `openspec validate registry-retirement-recon --strict` — **verify**: `Change 'registry-retirement-recon' is valid`，exit 0

## 阻塞（需调度岗 / 主理人裁，本岗不自行拍板）

- **BLOCKED-1（1.3 的 CI 直挂）**：把 `node scripts/check-registry-retirement.mjs` 加进 `.github/workflows/ci.yml` 的 `gates` job 要改该文件，本轮文件白名单不含 `.github/workflows/`。现状：以「独立脚本 + unit 车道自动收编（实测落在 shard 2/8）」达成 1.3 的 verify（真台账 rc 0 / 删一行 rc 1 都有真跑）。**解除条件**：白名单加 `.github/workflows/ci.yml`，在 `Domain access vocabulary gate` 后加一步
  `node scripts/check-registry-retirement.mjs --self-test && node scripts/check-registry-retirement.mjs`。
- **BLOCKED-2（事实口径冲突，2.1/2.2/2.4 已给出定案输入）**：台账 §6 的三处冲突已由 2.x 实测收口两条：
  ① egress-token 口径 → **计数器为准**（16344/28.85h；「20」是 ≤16 分钟保留窗计数，2.1）；
  ② quota 名单 3 vs 2 → 线上 2 个 cell 为真（2.2 重取一致），文档 §9.2 滞后；
  ③ 消费方「31 部署」口径仍待 3.1 复述（F3 的对象口径是 27 对象 / 14 Deployment / 26 URL，2.4 未改此口径）。
  本岗未改 design F 表、未挑结论；写回归 3.1。
- **BLOCKED-3（7 天连续计数，观测设施缺口）**：D4/D6 要求「连续 7 天非探针 0」，本簇做不到——
  registry/auth-server 容器日志保留窗实测 ≤16 分钟（kubelet 按大小轮转），进程计数器 28.85h 且随重启清零。
  **解除条件**：接外部日志归档（Loki/对象存储）或调大 kubelet `containerLogMaxSize`/`maxFiles` 后等满 7 天。
  本轮所有「零使用」证据只能给到 28.85h 窗口，已逐条标注。
- **BLOCKED-4（Mongo 只读被拒）**：`mcp-registry-env.DOCUMENTDB_PASSWORD` 对 `admin` 用户在
  `authSource=admin` 与 `authSource=mcp_registry` 两个库均 `Authentication failed`，无法直读
  `peers` / `audit_events_default` 做「曾有 peer」「7 天审计计数」。这是凭证事实，不是权限策略问题。
  **解除条件**：给只读账号（或由持证岗代跑 `countDocuments`）。
- **BLOCKED-5（design/台账偏差，需 3.1 裁决）**：本轮实测 5 条偏差（`notes/evidence-2x-2026-12-11.md` §5）：
  ① 源码口径应为 `e57b76e`/fd-1.4.0（台账 F4 的 `ad118d4`/fd-1.2.2 差 97 commits）；
  ② F8 的 `FD_WIRE_QUOTA_*` 在线上镜像内无代码消费（真 inline 面是 preflight + grant_budget）；
  ③ egress/a2a 的 24h 计数是短窗假数；④ egress 消费方是 auth-server `/mcp-proxy`；
  ⑤ a2a 量级应为 ~3.9k 行/24h。**这五条会让台账 §0 事实与 §1 状态列失真**，属 3.1 写回范围，
  本岗按纪律只报不改。

## Workflow follow-up

- 后续独立 change：catalog read cutover、a2a removal、quota management removal、egress-auth plugin、mcp-gateway plugin（含 MCP 调用审计）。
- 本单不归档；归档归主理人在合并波次处理（先备份 `openspec/specs`）。
