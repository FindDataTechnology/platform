# fd-mcp-registry 退役台账（六面）

> 契约：`openspec/changes/registry-retirement-recon/specs/registry-retirement/spec.md`（capability `registry-retirement`）。
> 设计：同 change 的 `design.md` D1-D7。本文件是 D2 那张表的**单一事实源**：人读上面六节，机读第 7 节的机器块。
> 机检：`node scripts/check-registry-retirement.mjs`（rc 0/1/2，`[scan]` 自报扫描数）。改台账必须两处同步——只改一处即红。
> 纪律（D1）：**事实与判读分离**。事实必须带取证命令、观测窗口、采集时间；每满 7 天未重测即由闸判红（`E_STALE_FACT`），不是提醒。
> 本文件由 `registry-retirement-recon` 建立（2026-12-11）；原始命令与真实输出见
> `openspec/changes/registry-retirement-recon/notes/evidence-commands-2026-12-11.md`。

## 0. 事实（带取证信息，判读另起）

| id | 事实 | 取证命令 | 观测窗口 | 采集时间 |
|---|---|---|---|---|
| F1 | 存活面四 pod Running（registry / auth-server / mcpgw / mongodb）；公网 `/health` 200 | `kubectl --context cheap -n mcp-registry get pods -o wide`；`curl -s -o /dev/null -w '%{http_code}' https://mcp.finddatatech.cloud/health` | 即时 | 2026-12-11T23:20+08 |
| F2 | mcpgw 24h `POST /mcp` = **3252**（notes 同口径 3306）；registry 容器日志保留窗仅 ~1 分钟，**不能**用于 24h 计数 | `kubectl -n mcp-registry logs deploy/mcpgw --since=24h --timestamps \| grep -c '"POST /mcp '` | 2026-12-10T23:23:39→2026-12-11T23:23:21 +08（24.0h） | 2026-12-11T23:23+08 |
| F3 | fd-prod 直引 `mcp.finddatatech.cloud` 的对象：**14 Deployment + 2 CronJob + 11 ConfigMap = 27**；去重 URL 路径 26 条（含 3 个 `fd-wire-cell-*/mcp`、`api/jwks?aud=erp-vertical-api`、`fd-find-data-business-mcp`、`api` 总面）；全集群 Deployment 15 个（另一个在 mcp-registry ns 自身） | `kubectl -n fd-prod get deploy,statefulset,daemonset,cronjob,configmap -o json \| jq -r '.items[] \| select((. \| tostring) \| test("mcp.finddatatech.cloud")) \| "\(.kind)/\(.metadata.name)"'` | 即时快照 | 2026-12-11T23:25+08 |
| F4 | registry 源码 `registry/` 下含 `APIRouter` 的模块 **35 个**（`registry/api/` 32 + `audit/auth/health` 3），合计 **279** 条路由；`agent_routes` 108KB / `egress_auth_routes` 71KB / `federation_routes` 53KB / `config_routes` 56KB（fd-1.2.2 `ad118d4` 尺寸） | `git -C <fd-mcp-registry> ls-tree -l ad118d4 registry/api/`；`git grep -l APIRouter ad118d4 -- registry/`；`git show ad118d4:registry/main.py \| grep include_router` | 镜像 `sha-ad118d4`（fd-1.2.2） | 2026-12-11T23:15+08 |
| F6 | audit-ledger 插件主体是 facet 插件宿主的装/卸/启停事件，**不是** registry `registry/audit/` 的 MCP 调用审计 | `sed -n '1,20p' packs/audit-ledger/facet-plugin/index.mjs` | 静态 | 2026-12-11T23:10+08 |
| F7 | 目录读面本地等价物已落：mcp-local + market-catalog；远程条目对拍 3/3 条、18 键 × 3 = 54/54 格 0 差异 | `sed -n '35,36p' openspec/changes/archive/2026-12-11-decouple-local-from-registry/tasks.md` | 静态（归档补证） | 2026-12-11T23:10+08 |
| F8 | quota 执行面在 auth-server `/validate` inline（`auth_server/preflight_quota.py` 在 `/mcp-proxy` 转发前做余额预检）；`/validate` 在 `auth_server/server.py:3777` | `git -C <fd-mcp-registry> show ad118d4:auth_server/preflight_quota.py \| sed -n '1,30p'`；`sed -n '145,160p' docs/registry-maintenance.md` | 静态 | 2026-12-11T23:12+08 |
| F9 | 生产 registry = cheap-8 k8s 栈（mcp-registry ns）；cheap-1 compose 栈无公网流量，「退役另案」 | `grep -n 'cheap-1 compose 栈\*\*无公网流量' docs/registry-maintenance.md` | 静态 | 2026-12-11T23:12+08 |
| F10 | registry 进程内计数器（`:9464/metrics`，进程起于 2026-12-10T18:55+08，窗口 28.4h）：`/internal/egress-token` POST **16278**、`/agents` GET 17450、`/virtual-servers/{vs_path}` GET 11457、`/skills` GET 679、`/health` GET 13626 | `kubectl -n mcp-registry exec deploy/registry -- curl -s http://127.0.0.1:9464/metrics \| grep '^http_server_duration_milliseconds_count'` | 2026-12-10T18:55→2026-12-11T23:25 +08（28.4h，**非 24h**） | 2026-12-11T23:25+08 |
| F11 | auth-server 执行面开关：`FD_WIRE_QUOTA_GATE=true`；`FD_WIRE_QUOTA_SERVERS=fd-wire-cell-drillcust001,fd-wire-cell-pgauto001`（2 个 cell，维护文档 §9.2 记的 3 个名单已缩）；`FD_WIRE_QUOTA_URL=https://wire.finddatatech.cloud` | `kubectl -n mcp-registry get secret mcp-registry-env-auth -o jsonpath='{.data.FD_WIRE_QUOTA_GATE}' \| base64 -d` | 即时快照 | 2026-12-11T23:28+08 |

判读（引用事实，不冒充事实）：

- **P1** mcp-gateway 是唯一「大流量 + 多消费方」面：3306→3252 次/24h（F2）、27 个 fd-prod 对象直引（F3）→ 最后退役（D3）。
- **P2** 目录读面有落地等价物且对拍通过（F7），但有活体（33 次/24h，F2 口径）与未扫清的消费方 → 顺位最前，且必须先切消费方。
- **P3** a2a-discovery 62 行日志全是「0 peer / 0 location block」→ 零使用方向，但需配置与入向复核（U3），不能只凭 24h。
- **P4** quota 的「24h 零」不能当死面：执行面 inline 且**当前开着**（F8+F11），管理面零使用另证。
- **P5** egress-auth 的两个口径差 3 个数量级（F2 的 20 vs F10 的 16278/28.4h）→ 触发者未定位前（U1）不得判零使用，也不得据 20 写插件需求。

## 1. 六面台账

| 顺位 | id | 面 | 活体计数（窗口） | 消费方 | 等价物 / 零使用证明 | 状态 | 事实 |
|---|---|---|---|---|---|---|---|
| 试点 | `audit_ledger` | audit-ledger（形态试点） | 0（无 registry HTTP 面；插件记宿主事件） | 1：facet 插件宿主 | 形已落、**等价待核**：插件只覆盖 facet 宿主装/卸/启停，registry `registry/audit/` 调用审计未覆盖 | pilot | F6 |
| 1 | `catalog_read` | 目录读面（agents/skills/virtual-servers/packs intro） | 33/24h（agents 13 + skills 2 + virtual-servers 16 + packs intro 2，F2 口径） | 3：facet `registry-bridge`（REGISTRY_URL）、agent-runner-serving、其余待扫（U4） | 插件：mcp-local + market-catalog；远程条目 54/54 字段对拍（F7） | pending | F2,F3,F7 |
| 2 | `a2a_discovery` | a2a-discovery（federation/ANS/well-known/ARD） | 62 行/24h 空转日志（0 peer / 0 location block） | 0：无外部 peer（入向引用待复核 U3） | 负等价（零使用）：0 peer + 0 location block；三证待补（7 天窗 + 配置快照） | pending | F2 |
| 3 | `quota_mgmt` | quota 管理面（执行面分列） | 0/24h（quota/budget/usage/billing） | 0：registry 侧无管理 API 调用；业务配额在 auth-server `/validate` + 计费面 | 待定：管理面可零使用移除；**执行面不得随宿主消失**（inline 且开着，F8+F11） | pending | F2,F8,F11 |
| 4 | `egress_auth` | egress-auth（egress-token / PAT 注入） | 20/24h（F2 口径）vs 16278/28.4h（F10 计数器）——**两口径冲突未定案** | 1：registry 进程内（调用方未定位 U1） | 待定：触发者定位后决定插件或零使用；已可排除「零使用」 | blocked | F2,F10 |
| 5 | `mcp_gateway` | mcp-gateway（`POST /mcp` + server 注册 + 代理配置 + 会话） | 3252/24h（mcpgw 容器日志，F2） | 27：14 Deployment + 2 CronJob + 11 ConfigMap（F3） | 插件：**须新建**，含 MCP 调用审计与 `/validate` 依赖收口；消费方未迁移 | active | F2,F3,F4 |

字段口径：

- **活体计数**一律给窗口。24h 窗口指 notes 的 2026-12-11 观测窗（F2）；F10 是进程计数器（28.4h），**不等于 24h**，只用于交叉校验。
- **消费方**按「对象」计（Deployment/CronJob/ConfigMap 各算一个，同对象内多处引用算一个）。notes 的「31 个部署」是另一口径（按 URL/cell/jwks 分类计点），本台账以可复跑的对象扫描为准，差异见 §6-U4。
- **等价物/零使用**只认三形态（D5）：插件（已验收）、负等价（零使用三证）、形已落待核。`form_only` 不算完成面。

## 2. 顺序与判定（D3/D4）

1. 目录读面先行（等价物成熟度最高，F7）；
2. a2a-discovery 第二（零使用方向，先复核配置再判）；
3. quota 管理面第三（零调用面，适合先做零使用判定；**执行面单列**，不随管理面走）；
4. egress-auth 第四（触发者未定位 → 挂起，不进插件实现）；
5. mcp-gateway 最后（流量与消费方最大，且 MCP 调用审计必须随它交付）。

判据优先级：**等价物成熟度 → 真实使用证据 → 消费方规模**。24h 零调用不构成零使用（D4），缺任一证即停在 `pending`。

## 3. 六项退役闸门（D6）

| 面 | ① 等价物/零使用 | ② 消费方清零 | ③ 7 天零流量 | ④ 导出+恢复演练 | ⑤ 回滚锚 | ⑥ 能力面探针 |
|---|---|---|---|---|---|---|
| audit_ledger | ✗（形试点） | ✗ | — | — | — | — |
| catalog_read | ✓（54/54） | ✗（3 处待迁） | ✗ | ✗ | ✗ | ✗ |
| a2a_discovery | ✗（三证未齐） | ✗（入向未复核） | ✗ | ✗ | ✗ | ✗ |
| quota_mgmt | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| egress_auth | ✗ | ✗ | ✗ | ✗ | ✗ | ✗ |
| mcp_gateway | ✗（插件未建） | ✗（27） | ✗ | ✗ | ✗ | ✗ |

任何一面置 `retired` / `zero_use_removal` 而六项不齐，闸即红（`E_GATE_MISSING` / `E_ZERO_USE_THIN`）。

## 4. 路由归属（35 个模块 / 279 条路由，源码 `ad118d4`）

`registry/api/` 32 个路由模块 + `registry/audit|auth|health/routes.py` 3 个。归属 = 该模块服务于哪一面；不属于六面的列在 §4.1，不得沉默。

| 模块 | 路由数 | 挂载前缀（main.py） | 归属 |
|---|---|---|---|
| `registry/api/agent_routes.py` | 18 | `/api/agents` | `catalog_read`（目录读面主体） |
| `registry/api/skill_routes.py` | 20 | `/api/skills` | `catalog_read` |
| `registry/api/virtual_server_routes.py` | 10 | `/api/virtual-servers` | `catalog_read` |
| `registry/api/search_routes.py` | 2 | `/api/search` | `catalog_read`（目录语义检索） |
| `registry/api/embeddings_admin_routes.py` | 4 | `/api/admin/embeddings` | `catalog_read`（检索索引管理） |
| `registry/api/federation_routes.py` | 16 | `/api`（federation） | `a2a_discovery` |
| `registry/api/federation_export_routes.py` | 4 | `/api/federation` | `a2a_discovery` |
| `registry/api/peer_management_routes.py` | 15 | 自带 `/api/federation/peers` | `a2a_discovery` |
| `registry/api/ans_routes.py` | 9 | `/api`（ANS link/status/sync） | `a2a_discovery`（Agent Name Service） |
| `registry/api/wellknown_routes.py` | 6 | `/.well-known` + `/ai-catalog.json` + CIMD | `a2a_discovery` |
| `registry/api/registry_routes.py` | 8 | `/api/registry`（card/banner） | `a2a_discovery`（注册卡 = 发现面） |
| `registry/api/ard_routes.py` | 2 | `/api/ard` | `a2a_discovery`（ARD 适配） |
| `registry/api/public_record_routes.py` | 3 | `/api`（public records） | `a2a_discovery`（匿名目录解引用） |
| `registry/api/rate_limit_routes.py` | 13 | `/api/rate-limits` | `quota_mgmt`（registry 侧配额/限流控制面） |
| `registry/api/egress_auth_routes.py` | 13 | `/api`（含 `/api/internal/egress-token`） | `egress_auth` |
| `registry/api/egress_oauth_facade_routes.py` | 1 | 自带（egress consent 门面） | `egress_auth` |
| `registry/api/server_routes.py` | 55 | `/api/servers`（注册/健康/代理配置） | `mcp_gateway` |
| `registry/api/internal_routes.py` | 5 | `/api/internal/sessions/*` | `mcp_gateway`（代理会话存储） |
| `registry/audit/routes.py` | 6 | `/api/audit` | `audit_ledger`（registry 调用审计主体） |
| `registry/api/export_routes.py` | 4 | `/api/export`（`/audit-event` 投递） | `audit_ledger`（审计事件入口） |
| `registry/api/management_routes.py` | 10 | `/api/management`（IAM users/groups） | §4.1 |
| `registry/api/config_routes.py` | 3 | `/api/config` | §4.1 |
| `registry/api/system_routes.py` | 4 | `/api`（version/stats） | §4.1 |
| `registry/api/log_routes.py` | 3 | `/api/admin/logs` | §4.1 |
| `registry/api/m2m_management_routes.py` | 5 | `/api` | §4.1 |
| `registry/api/okta_m2m_routes.py` | 4 | `/api` | §4.1 |
| `registry/api/auth0_m2m_routes.py` | 4 | `/api` | §4.1 |
| `registry/api/iam_user_groups_routes.py` | 6 | `/api/iam/user-groups` | §4.1 |
| `registry/api/patch_key_routes.py` | 3 | `/api/patch-keys` | §4.1（控制台长寿命键铸造） |
| `registry/api/custom_entity_routes.py` | 8 | `/api/custom` | §4.1 |
| `registry/api/custom_type_routes.py` | 5 | `/api/custom-types` | §4.1 |
| `registry/api/proxied_entities_routes.py` | 1 | `/api/iam/proxied-entities` | §4.1 |
| `registry/api/registry_management_routes.py` | 3 | `/api/registry-management` | §4.1 |
| `registry/auth/routes.py` | 8 | `/api/auth` | §4.1（登录/会话） |
| `registry/health/routes.py` | 2 | `/api/health` | §4.1（探针，计数时排除） |

合计：32 个 `_routes.py` 模块 263 条 + 3 个 subpackage 模块 16 条 = **279 条**。

### 4.1 未归属路由（不属六面，随宿主整体处置）

这些是控制台/身份/运维面，ADR-0007 D4 的五项与 D2 的六面都没有它们；它们不单独退役，但**必须显式列出**，否则 mcp-gateway 退役时会被无声带走。

| 模块 | 理由 | 处置 |
|---|---|---|
| `management_routes.py` / `iam_user_groups_routes.py` / `m2m_management_routes.py` / `okta_m2m_routes.py` / `auth0_m2m_routes.py` | 身份与 M2M 管理面，宿主是 auth-server/mongodb 而非某一能力面 | 随底座（Phase 6）整体处置 |
| `registry/auth/routes.py` | 控制台登录/会话 | 随底座（Phase 6） |
| `config_routes.py` / `system_routes.py` / `log_routes.py` / `registry_management_routes.py` | 部署配置、版本统计、应用日志、注册处管理 | 随宿主整体退役；`log_routes` 的日志面另案（observability） |
| `patch_key_routes.py` | 控制台 patch-key 铸造（wgk- 键）；U5 的凭据面 | 随底座；先做凭据消费方定位（U5） |
| `custom_entity_routes.py` / `custom_type_routes.py` / `proxied_entities_routes.py` | 自定义实体类型与代理实体目录（控制台扩展） | 随宿主整体退役 |
| `health/routes.py` | 探针面，按定义不计入活体 | 不参与退役判定 |

## 5. 底座拆除前置（D7）

`base_teardown.decision = hold`。auth-server / mongodb / 九件套只在**六面全部 `retired` 或迁移**后才允许拆；拆除前必须有 mongodb 导出文件 + sha256 + 一次 restore 演练记录 + 回滚锚（镜像 tag 与 GitOps/compose 版本）。

- 现在：3 面 `pending`（catalog / a2a / quota）+ 1 面 `blocked`（egress）+ 1 面 `active`（mcp-gateway）+ 1 面 `pilot`（audit，不计完成面）→ **不得拆**。
- auth-server 承载 `/validate`、egress PAT 注入与 quota 执行（F8+F11）：拆它之前，quota 执行面必须有插件等价物接住或零使用证明。
- cheap-1 compose 栈（F9）可独立先行，但**先导出再处置**（其 Mongo 可能是旧数据唯一副本）。

## 6. 待清零未知与已知冲突

| id | 未知 | 影响 | 归属任务 |
|---|---|---|---|
| U1 | `POST /api/internal/egress-token` 的触发者（内部定时 / 启动探针 / 外部调用） | egress-auth 判插件还是零使用 | 2.1 |
| U2 | quota 管理 API 有无内部定时；`FD_WIRE_QUOTA_GATE`/`_SERVERS` 在哪些 wire server 上开 | 管理面零使用、执行面归属 | 2.2 |
| U3 | a2a 是否曾有外部 peer 配置 | 零使用移除是否成立 | 2.3 |
| U4 | 目录读面的全部消费方（facet / agent-runner / 其他） | Phase 1 迁移清单 | 2.4 |
| U5 | 萬星 `AGENT_SERVING_REGISTRY_TOKEN`、`fd-*-line-token`、`mcp.json credentialRef: "registry"` 各命中哪条 API | auth-server/gateway 迁移面 | 2.5 |

**已知口径冲突（不掩盖，交对应任务定案）**：

1. **egress-token 计数**：12-11 notes 的 24h 访问日志口径 = 20 次；同一天进程计数器（F10）= 16278/28.4h（≈13.7k/24h）。两者差 3 个数量级，判据未统一 → 由 2.1 用「谁在调 + 频率」定案；在此之前台账两个数都记，不取其一。
2. **消费方规模**：notes 记「31 个 fd-prod 部署」；本台账复跑对象扫描 = 14 Deployment / 27 对象 / 26 条去重 URL 路径（F3）。「31」既非对象数也非 URL 数，口径待 2.4 复述。
3. **quota 名单**：维护文档 §9.2 记 3 个 server（含 `fd-find-data-business-mcp`），线上 `FD_WIRE_QUOTA_SERVERS` 只有 2 个 cell（F11）——文档滞后于线上，2.2 里一并修正。
4. **credentialRef**：`mcp.json` 的 `credentialRef: "registry"`（notes 记 fd-erp-ledger-mcp）在本仓不可见（本仓只有 `mcp.example.json` 与测试夹具）→ 属部署侧，U5 定位。

## 7. 机器块

人读表格与下面这块必须一致：删任一侧的一行，`node scripts/check-registry-retirement.mjs` 即 rc 1。

```json registry-retirement-ledger
{
  "schema": "registry-retirement-ledger/v1",
  "collected_at": "2026-12-11",
  "registry_source": {
    "repo": "FindDataTechnology/fd-mcp-registry",
    "commit": "ad118d4",
    "image_tag": "sha-ad118d4",
    "build_version": "fd-1.2.2",
    "modules_with_router": 35,
    "routes_total": 279
  },
  "facts": [
    {
      "id": "F1",
      "claim": "四 pod Running（registry/auth-server/mcpgw/mongodb）；公网 /health 200",
      "command": "kubectl --context cheap -n mcp-registry get pods -o wide; curl -s -o /dev/null -w '%{http_code}' https://mcp.finddatatech.cloud/health",
      "window": "即时",
      "collected_at": "2026-12-11",
      "source": "notes/evidence-commands-2026-12-11.md#f1"
    },
    {
      "id": "F2",
      "claim": "mcpgw 24h POST /mcp = 3252（notes 3306）；registry 容器日志保留窗 ~1 分钟，不可用于 24h",
      "command": "kubectl -n mcp-registry logs deploy/mcpgw --since=24h --timestamps | grep -c '\"POST /mcp '",
      "window": "2026-12-10T23:23:39+08 → 2026-12-11T23:23:21+08",
      "collected_at": "2026-12-11",
      "source": "notes/evidence-commands-2026-12-11.md#f2"
    },
    {
      "id": "F3",
      "claim": "fd-prod 直引 mcp.finddatatech.cloud：14 Deployment + 2 CronJob + 11 ConfigMap = 27 对象；去重 URL 路径 26 条",
      "command": "kubectl -n fd-prod get deploy,statefulset,daemonset,cronjob,configmap -o json | jq -r '.items[] | select((. | tostring) | test(\"mcp.finddatatech.cloud\")) | \"\\(.kind)/\\(.metadata.name)\"'",
      "window": "即时快照",
      "collected_at": "2026-12-11",
      "source": "notes/evidence-commands-2026-12-11.md#f3"
    },
    {
      "id": "F4",
      "claim": "registry 源码 35 个含 APIRouter 的模块，279 条路由（ad118d4）",
      "command": "git -C fd-mcp-registry grep -l APIRouter ad118d4 -- registry/; git show ad118d4:registry/main.py | grep include_router",
      "window": "镜像 sha-ad118d4",
      "collected_at": "2026-12-11",
      "source": "notes/evidence-commands-2026-12-11.md#f4"
    },
    {
      "id": "F6",
      "claim": "audit-ledger 主体是 facet 插件宿主装/卸/启停事件，不是 registry MCP 调用审计",
      "command": "sed -n '1,20p' packs/audit-ledger/facet-plugin/index.mjs",
      "window": "静态",
      "collected_at": "2026-12-11",
      "source": "packs/audit-ledger/facet-plugin/index.mjs:1-20"
    },
    {
      "id": "F7",
      "claim": "目录读面等价物已落；远程条目 54/54 字段对拍 0 差异",
      "command": "sed -n '35,36p' openspec/changes/archive/2026-12-11-decouple-local-from-registry/tasks.md",
      "window": "静态（归档补证）",
      "collected_at": "2026-12-11",
      "source": "notes/registry-parity-2026-12-11.md"
    },
    {
      "id": "F8",
      "claim": "quota 执行面在 auth-server /validate inline（preflight_quota 在 /mcp-proxy 转发前）",
      "command": "git -C fd-mcp-registry show ad118d4:auth_server/preflight_quota.py | sed -n '1,30p'",
      "window": "静态",
      "collected_at": "2026-12-11",
      "source": "docs/registry-maintenance.md:145-160"
    },
    {
      "id": "F9",
      "claim": "生产 registry 是 cheap-8 k8s 栈；cheap-1 compose 无公网流量，退役另案",
      "command": "grep -n 'cheap-1 compose 栈' docs/registry-maintenance.md",
      "window": "静态",
      "collected_at": "2026-12-11",
      "source": "docs/registry-maintenance.md#15.36"
    },
    {
      "id": "F10",
      "claim": "registry 进程计数器 28.4h：/internal/egress-token 16278、/agents 17450、/virtual-servers/{vs_path} 11457、/skills 679",
      "command": "kubectl -n mcp-registry exec deploy/registry -- curl -s http://127.0.0.1:9464/metrics | grep '^http_server_duration_milliseconds_count'",
      "window": "2026-12-10T18:55+08 → 2026-12-11T23:25+08（28.4h，非 24h）",
      "collected_at": "2026-12-11",
      "source": "notes/evidence-commands-2026-12-11.md#f10"
    },
    {
      "id": "F11",
      "claim": "FD_WIRE_QUOTA_GATE=true；FD_WIRE_QUOTA_SERVERS=fd-wire-cell-drillcust001,fd-wire-cell-pgauto001；FD_WIRE_QUOTA_URL=https://wire.finddatatech.cloud",
      "command": "kubectl -n mcp-registry get secret mcp-registry-env-auth -o jsonpath='{.data.FD_WIRE_QUOTA_GATE}' | base64 -d",
      "window": "即时快照",
      "collected_at": "2026-12-11",
      "source": "notes/evidence-commands-2026-12-11.md#f11"
    }
  ],
  "faces": [
    {
      "id": "audit_ledger",
      "name": "audit-ledger（形态试点）",
      "rank": 0,
      "status": "pilot",
      "live_count": {
        "value": 0,
        "window": "无 registry HTTP 面（插件记宿主事件）",
        "command": "n/a — 见 F6"
      },
      "consumers": {
        "count": 1,
        "locations": ["facet 插件宿主（packs/audit-ledger/facet-plugin）"]
      },
      "equivalence": {
        "form": "form_only",
        "detail": "插件形已落，但只覆盖 facet 宿主装/卸/启停；registry registry/audit/ 的 MCP 调用审计未覆盖 → 不计已完成面（F6）"
      },
      "facts": ["F6"],
      "gates": {
        "equivalence": false,
        "consumers_cleared": false,
        "seven_day_zero": false,
        "data_export": false,
        "rollback": false,
        "capability_probe": false
      }
    },
    {
      "id": "catalog_read",
      "name": "目录读面（agents/skills/virtual-servers/packs intro）",
      "rank": 1,
      "status": "pending",
      "live_count": {
        "value": 33,
        "window": "24h（agents 13 + skills 2 + virtual-servers 16 + packs intro 2）",
        "command": "kubectl -n mcp-registry logs deploy/registry --since=24h | grep -cE '\"(GET|POST) /api/(agents|skills|virtual-servers)|/agent/packs/'"
      },
      "consumers": {
        "count": 3,
        "locations": [
          "facet registry-bridge（REGISTRY_URL=https://mcp.finddatatech.cloud）",
          "agent-runner-serving（REGISTRY_URL）",
          "其余消费方待扫（U4）"
        ]
      },
      "equivalence": {
        "form": "plugin",
        "detail": "mcp-local + market-catalog 已落；远程条目 3/3、18 键 × 3 = 54/54 字段对拍 0 差异（F7）。cutover 前需全量目录对拍"
      },
      "facts": ["F2", "F3", "F7"],
      "gates": {
        "equivalence": true,
        "consumers_cleared": false,
        "seven_day_zero": false,
        "data_export": false,
        "rollback": false,
        "capability_probe": false
      }
    },
    {
      "id": "a2a_discovery",
      "name": "a2a-discovery（federation / ANS / well-known / ARD）",
      "rank": 2,
      "status": "pending",
      "live_count": {
        "value": 62,
        "window": "24h（federation 日志行：Generated 0 A2A agent location blocks / Listed 0 peers）",
        "command": "kubectl -n mcp-registry logs deploy/registry --since=24h | grep -c 'A2A agent location blocks'"
      },
      "consumers": {
        "count": 0,
        "locations": ["无外部 peer；入向引用与配置快照待复核（U3）"]
      },
      "equivalence": {
        "form": "negative",
        "detail": "零使用方向：0 peer / 0 location block；三证（内部定时审计、7 天零、消费方 0）未齐 → 停在 pending"
      },
      "facts": ["F2"],
      "gates": {
        "equivalence": false,
        "consumers_cleared": false,
        "seven_day_zero": false,
        "data_export": false,
        "rollback": false,
        "capability_probe": false
      }
    },
    {
      "id": "quota_mgmt",
      "name": "quota 管理面（执行面分列）",
      "rank": 3,
      "status": "pending",
      "live_count": {
        "value": 0,
        "window": "24h（quota/budget/usage/billing 路由；是否内部定时未知）",
        "command": "kubectl -n mcp-registry logs deploy/registry --since=24h | grep -cE 'quota|budget|usage|billing'"
      },
      "consumers": {
        "count": 0,
        "locations": ["registry 侧无管理 API 调用；业务配额在 auth-server /validate 与 wire 计费面"]
      },
      "equivalence": {
        "form": "pending",
        "detail": "管理面零使用待三证；执行面 inline 在 auth-server /validate 且当前开启（F8+F11），不得随宿主消失"
      },
      "facts": ["F2", "F8", "F11"],
      "execution_face": {
        "name": "auth-server /validate quota gate（auth_server/preflight_quota.py）",
        "host": "auth-server",
        "live_count": "FD_WIRE_QUOTA_GATE=true；FD_WIRE_QUOTA_SERVERS 2 个 cell（F11）",
        "migrated": false,
        "zero_use_proven": false
      },
      "gates": {
        "equivalence": false,
        "consumers_cleared": false,
        "seven_day_zero": false,
        "data_export": false,
        "rollback": false,
        "capability_probe": false
      }
    },
    {
      "id": "egress_auth",
      "name": "egress-auth（egress-token / PAT 注入）",
      "rank": 4,
      "status": "blocked",
      "live_count": {
        "value": 20,
        "window": "24h（notes 访问日志口径）；同日进程计数器 16278/28.4h（F10）——两口径冲突未定案",
        "command": "kubectl -n mcp-registry exec deploy/registry -- curl -s http://127.0.0.1:9464/metrics | grep 'internal/egress-token'"
      },
      "consumers": {
        "count": 1,
        "locations": ["registry 进程内（egress PAT 注入）；调用方未定位（U1）"]
      },
      "equivalence": {
        "form": "pending",
        "detail": "触发者定位后决定插件或零使用；计数器有量 → 已可排除「零使用」。20 vs 16278 的差必须由 2.1 定案，不得据 20 写插件需求"
      },
      "facts": ["F2", "F10"],
      "gates": {
        "equivalence": false,
        "consumers_cleared": false,
        "seven_day_zero": false,
        "data_export": false,
        "rollback": false,
        "capability_probe": false
      }
    },
    {
      "id": "mcp_gateway",
      "name": "mcp-gateway（POST /mcp + server 注册 + 代理 + 会话）",
      "rank": 5,
      "status": "active",
      "live_count": {
        "value": 3252,
        "window": "24h（mcpgw 容器日志 2026-12-10T23:23:39 → 2026-12-11T23:23:21 +08；notes 3306）",
        "command": "kubectl -n mcp-registry logs deploy/mcpgw --since=24h | grep -c '\"POST /mcp '"
      },
      "consumers": {
        "count": 27,
        "locations": [
          "Deployment/agent-runner-serving",
          "Deployment/facet-ops-mcp",
          "Deployment/fd-erp-ledger-mcp",
          "Deployment/fd-erp-ledger-mcp-shop-example",
          "Deployment/fd-info",
          "Deployment/fd-juchuang-api",
          "Deployment/fd-legal-search-mcp",
          "Deployment/fd-lex-api",
          "Deployment/fd-sentiment",
          "Deployment/fd-wire-api",
          "Deployment/fd-zhengxin-reference",
          "Deployment/fd-zhesi-reference",
          "Deployment/platform",
          "Deployment/platform-demo",
          "CronJob/capability-catalog-views-reader",
          "CronJob/registry-credential-renewal",
          "ConfigMap/agent-serving-probe-src",
          "ConfigMap/capability-catalog-views-probe-src",
          "ConfigMap/chain-probes-gate-src",
          "ConfigMap/domain-demo-readiness-src",
          "ConfigMap/edge-probe-src",
          "ConfigMap/edge-probe-state",
          "ConfigMap/fd-caas-content-chain-probe-src",
          "ConfigMap/infra-telemetry-ledger",
          "ConfigMap/line-manifests",
          "ConfigMap/platform-config",
          "ConfigMap/platform-mcp-config"
        ]
      },
      "equivalence": {
        "form": "plugin",
        "detail": "须新建 gateway 插件，验收含 MCP 调用审计与 /validate 依赖收口；27 个消费方未迁移，协议兼容迁移保留旧 URL 一个观察窗"
      },
      "facts": ["F2", "F3", "F4"],
      "gates": {
        "equivalence": false,
        "consumers_cleared": false,
        "seven_day_zero": false,
        "data_export": false,
        "rollback": false,
        "capability_probe": false
      }
    }
  ],
  "routes": [
    { "module": "registry/api/agent_routes.py", "routes": 18, "prefix": "/api/agents", "face": "catalog_read" },
    { "module": "registry/api/skill_routes.py", "routes": 20, "prefix": "/api/skills", "face": "catalog_read" },
    { "module": "registry/api/virtual_server_routes.py", "routes": 10, "prefix": "/api/virtual-servers", "face": "catalog_read" },
    { "module": "registry/api/search_routes.py", "routes": 2, "prefix": "/api/search", "face": "catalog_read" },
    { "module": "registry/api/embeddings_admin_routes.py", "routes": 4, "prefix": "/api/admin/embeddings", "face": "catalog_read" },
    { "module": "registry/api/federation_routes.py", "routes": 16, "prefix": "/api (federation)", "face": "a2a_discovery" },
    { "module": "registry/api/federation_export_routes.py", "routes": 4, "prefix": "/api/federation", "face": "a2a_discovery" },
    { "module": "registry/api/peer_management_routes.py", "routes": 15, "prefix": "/api/federation/peers", "face": "a2a_discovery" },
    { "module": "registry/api/ans_routes.py", "routes": 9, "prefix": "/api (ANS)", "face": "a2a_discovery" },
    { "module": "registry/api/wellknown_routes.py", "routes": 6, "prefix": "/.well-known + /ai-catalog.json", "face": "a2a_discovery" },
    { "module": "registry/api/registry_routes.py", "routes": 8, "prefix": "/api/registry", "face": "a2a_discovery" },
    { "module": "registry/api/ard_routes.py", "routes": 2, "prefix": "/api/ard", "face": "a2a_discovery" },
    { "module": "registry/api/public_record_routes.py", "routes": 3, "prefix": "/api (public records)", "face": "a2a_discovery" },
    { "module": "registry/api/rate_limit_routes.py", "routes": 13, "prefix": "/api/rate-limits", "face": "quota_mgmt" },
    { "module": "registry/api/egress_auth_routes.py", "routes": 13, "prefix": "/api (egress-token)", "face": "egress_auth" },
    { "module": "registry/api/egress_oauth_facade_routes.py", "routes": 1, "prefix": "(egress consent)", "face": "egress_auth" },
    { "module": "registry/api/server_routes.py", "routes": 55, "prefix": "/api/servers", "face": "mcp_gateway" },
    { "module": "registry/api/internal_routes.py", "routes": 5, "prefix": "/api/internal/sessions", "face": "mcp_gateway" },
    { "module": "registry/audit/routes.py", "routes": 6, "prefix": "/api/audit", "face": "audit_ledger" },
    { "module": "registry/api/export_routes.py", "routes": 4, "prefix": "/api/export", "face": "audit_ledger" }
  ],
  "unattributed": [
    { "module": "registry/api/management_routes.py", "routes": 10, "reason": "IAM users/groups 管理面，宿主是 auth-server/mongodb", "disposition": "随底座 Phase 6" },
    { "module": "registry/api/config_routes.py", "routes": 3, "reason": "部署配置面", "disposition": "随宿主整体退役" },
    { "module": "registry/api/system_routes.py", "routes": 4, "reason": "版本/统计", "disposition": "随宿主整体退役" },
    { "module": "registry/api/log_routes.py", "routes": 3, "reason": "应用日志查询", "disposition": "observability 另案" },
    { "module": "registry/api/m2m_management_routes.py", "routes": 5, "reason": "M2M 客户端管理", "disposition": "随底座 Phase 6" },
    { "module": "registry/api/okta_m2m_routes.py", "routes": 4, "reason": "Okta M2M 管理", "disposition": "随底座 Phase 6" },
    { "module": "registry/api/auth0_m2m_routes.py", "routes": 4, "reason": "Auth0 M2M 管理", "disposition": "随底座 Phase 6" },
    { "module": "registry/api/iam_user_groups_routes.py", "routes": 6, "reason": "用户-组回退注册", "disposition": "随底座 Phase 6" },
    { "module": "registry/api/patch_key_routes.py", "routes": 3, "reason": "控制台 patch-key 铸造（U5 凭据面）", "disposition": "随底座；先做凭据定位" },
    { "module": "registry/api/custom_entity_routes.py", "routes": 8, "reason": "自定义实体目录", "disposition": "随宿主整体退役" },
    { "module": "registry/api/custom_type_routes.py", "routes": 5, "reason": "自定义类型", "disposition": "随宿主整体退役" },
    { "module": "registry/api/proxied_entities_routes.py", "routes": 1, "reason": "代理实体只读列表", "disposition": "随宿主整体退役" },
    { "module": "registry/api/registry_management_routes.py", "routes": 3, "reason": "注册处管理", "disposition": "随宿主整体退役" },
    { "module": "registry/auth/routes.py", "routes": 8, "reason": "控制台登录/会话", "disposition": "随底座 Phase 6" },
    { "module": "registry/health/routes.py", "routes": 2, "reason": "探针面，按定义不计活体", "disposition": "不参与退役判定" }
  ],
  "base_teardown": {
    "decision": "hold",
    "reason": "3 面 pending（catalog/a2a/quota）+ 1 面 blocked（egress）+ 1 面 active（mcp-gateway）+ audit 试点；auth-server 承载 /validate、egress PAT 注入与 quota 执行（F8+F11）",
    "evidence": {}
  }
}
```
