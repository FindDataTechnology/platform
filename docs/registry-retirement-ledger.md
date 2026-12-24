# fd-mcp-registry 退役台账（六面）

> 契约：`openspec/changes/archive/2026-12-13-registry-retirement-recon/specs/registry-retirement/spec.md`（capability `registry-retirement`）。
> 设计：同 change 的 `design.md` D1-D7。本文件是 D2 那张表的**单一事实源**：人读上面六节，机读第 7 节的机器块。
> 机检：`node scripts/check-registry-retirement.mjs`（rc 0/1/2，`[scan]` 自报扫描数）。改台账必须两处同步——只改一处即红。
> 纪律（D1）：**事实与判读分离**。事实必须带取证命令、观测窗口、采集时间；每满 7 天未重测即由闸判红（`E_STALE_FACT`），不是提醒。
>
> **2026-12-24 收口（schema v2）**：用户裁决「旧 registry 栈现在就下线、全部处理」——不等 D6 的逐面 7 天观察窗，
> 整栈由 `fd-mcp-gateway` 同 URL 接住后下线（六面随宿主一并 `decommissioned`，见 §8）。
> 事实复测于 2026-12-24；2026-12-11 初版事实（F1–F11）移入 §9 历史快照，不参与判读。
> 收口证据：`docs/registry-retirement-evidence-2026-12-24.md`。
> 收口 change：`openspec/changes/registry-retirement-closeout/`（D8–D13 补整栈 decommission 语义；v2 机检 `scripts/check-registry-retirement.mjs`）。

## 0. 事实（2026-12-24 复测）

| id | 事实 | 取证命令 | 观测窗口 | 采集时间 |
|---|---|---|---|---|
| F1 | 新网关 `fd-prod/fd-mcp-gateway` 1/1 Running（cheap-6，镜像 `sha-1687343`）；`:31930/health` = `{"ok":true,"servers":36,"skills":110,"contracts":0,"bundles":9,"version":"0.1.0"}` | `kubectl --context cheap -n fd-prod get pods -l app.kubernetes.io/name=fd-mcp-gateway -o wide`；`curl -s http://100.64.0.13:31930/health` | 即时（旧栈 0 副本之后） | 2026-12-24 |
| F2 | 公网切流探针 6/6 = 200：`/healthz`、`/api/agents?limit=1`、`/api/servers?limit=1`、`/api/virtual-servers`、`/api/skills?limit=1`、`/fd-info/.well-known/line-manifest.json`；`POST /virtual/lex-legal/mcp` tools/list 200 带 tools | `curl -s -o /dev/null -w '%{http_code}' -H "Authorization: Bearer $T" https://mcp.finddatatech.cloud<path>`（逐条，$T=wanxing-fleet.registry_token） | 即时 | 2026-12-24 |
| F3 | 旧栈下线：mcp-registry 四部署（registry/auth-server/mcpgw/mongodb）`replicas=0`，ns 内 pods=0；`mongodb-backup` CronJob `suspend=true`；Argo app `mcp-registry` Synced rev `9b150456` | `kubectl --context cheap -n mcp-registry get deploy,pods,cronjob`；`kubectl --context cheap -n argocd get app mcp-registry` | 即时 | 2026-12-24 |
| F4 | fd-prod 对象扫描旧栈端点（`100.64.0.13:18080` / `mcp-registry.svc` / `namespace: mcp-registry`）：活引用 **0**；命中 2 条均为 ConfigMap 内脚本文本（`chain-probes-gate-src`、`line-token-tracks-reader-src`） | `kubectl --context cheap -n fd-prod get deploy,sts,ds,cronjob,configmap,secret -o json` 全文匹配 | 即时快照 | 2026-12-24 |
| F5 | 旧 mongo 导出 `mcp_registry-2026-12-24.archive.gz`（96 MB，gzip），sha256 `b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6`，30 集合（dump 报 application_logs 1,862,030 文档） | `kubectl exec <mongodb pod> -- mongodump --uri=... --archive --gzip > ...archive.gz`；`shasum -a 256` | 即时（下线前） | 2026-12-24 |
| F6 | restore 演练：灌入 `mcp_registry_restore_drill` 得 `2,312,451 document(s) restored successfully. 0 failed`，30/30 集合；演练后 drop | `kubectl exec -i <mongodb pod> -- mongorestore --gzip --archive --nsFrom 'mcp_registry.*' --nsTo 'mcp_registry_restore_drill.*'` | 即时 | 2026-12-24 |
| F7 | `line-token-tracks-reader` 迁移后验证 job：读 `fd-prod/line-token-keys` ✓、`✗` 项 0、4/8 线三层全过（fd-info、fd-sentiment、fd-wire-api、fd-zhengxin-reference），4 条「判不出」为 kubelet exec proxy error | `kubectl --context cheap -n fd-prod logs job/lt-migrate-test3 --all-containers` | 即时 | 2026-12-24 |
| F8 | 回滚锚齐：旧镜像 tag（registry `sha-e57b76e`、auth-server `sha-aa13bde`、mcpgw `1.32.0`、mongo `8.2`）、gitops 下线 commit `9b150456`、边缘备份 `cheap1:/etc/caddy/edge/mcp-gateway.caddy.bak-cut-*`、F5 dump | 见 `docs/registry-retirement-evidence-2026-12-24.md#f8` | 即时 | 2026-12-24 |
| F9 | 27 个 fd-prod 对象（14 Deployment + 2 CronJob + 10 ConfigMap + Secret）引用 `https://mcp.finddatatech.cloud`，边缘全路径 → 新网关；`wanxing-fleet.registry_url` = `https://mcp.finddatatech.cloud` | `kubectl --context cheap -n fd-prod get deploy,sts,cronjob,configmap,secret -o json` 里搜 `mcp.finddatatech.cloud` | 即时快照 | 2026-12-24 |

判读（引用事实，不冒充事实）：

- **P6** 整栈替代而非逐面替换：`fd-mcp-gateway` 同 URL 接住目录读面与 mcp-gateway（F1/F2/F9），旧栈 0 副本后旧端点活引用 0（F4）→ 用户 2026-12-24 裁决按「整栈下线」收口，不等逐面 7 天观察窗。
- **P7** 两笔未结悬案随宿主一起关闭、不假装已解决：`quota_mgmt` 的执行面（auth-server `/validate` inline quota gate，F11 旧证）**未迁移**、`egress_auth` 的两口径冲突（20 vs 16278）未定案 → 在 §6 记为已知缺口/悬案。
- **P8** 数据可恢复性已闭环：F5+F6（导出 + sha256 + 恢复演练 0 失败），符合 D7 对拆底座的前置要求。

## 1. 六面台账

> 状态词表：`pilot` / `active` / `pending` / `blocked` / `zero_use_removal` / `retired` / `decommissioned`（v2 新增：随宿主整栈下线）。

| 顺位 | id | 面 | 活体计数（窗口） | 消费方 | 等价物 / 零使用证明 | 状态 | 事实 |
|---|---|---|---|---|---|---|---|
| 试点 | `audit_ledger` | audit-ledger（形态试点） | 0（随宿主下线；旧 audit_events 448,619 条在 dump 中） | 0：facet 插件宿主不在旧栈内 | 形只到 facet 宿主装/卸/启停，不是 registry 调用审计（**无等价物**，随宿主下线） | decommissioned | F3,F5 |
| 1 | `catalog_read` | 目录读面（agents/skills/virtual-servers/line-manifest） | 33/24h（2026-12-11 初测）；2026-12-24 起旧栈 0 流量 | 0：旧端点活引用 0（F4）；27 对象指向 `mcp.finddatatech.cloud`（F9） | 等价物：`fd-mcp-gateway` 兼容 API 同 URL 接住（F1/F2）+ mcp-local/market-catalog | decommissioned | F1,F2,F4,F9 |
| 2 | `a2a_discovery` | a2a-discovery（federation/ANS/well-known/ARD） | 0（2026-12-11 窗内 62 行空转：0 peer / 0 location block） | 0：无外部 peer（U3 复核未走完） | 零使用方向 + 随宿主下线；**未建替代**，三证未齐即随整栈关闭 | decommissioned | F3 |
| 3 | `quota_mgmt` | quota 管理面（执行面分列） | 0/24h（管理面，2026-12-11 初测） | 0：registry 侧无管理 API 调用 | 管理面 0 调用随宿主下线；**执行面未迁移**（见 execution_face，已知缺口） | decommissioned | F3 |
| 4 | `egress_auth` | egress-auth（egress-token / PAT 注入） | 0（下线后）；下线前 20/24h vs 16278/28.4h 两口径未定案 | 0：无外部消费方（U1 未定位） | **未建替代**；内部面随宿主下线，两口径悬案记为未结 | decommissioned | F3 |
| 5 | `mcp_gateway` | mcp-gateway（`POST /mcp` + server 注册 + 代理 + 会话） | 3252/24h（2026-12-11 旧 mcpgw 24h）；2026-12-24 起旧栈 0 流量 | 0：27 对象走 `mcp.finddatatech.cloud` → 新网关（F2/F9）；旧端点活引用 0（F4） | 等价物：`fd-mcp-gateway` 同 URL 接住（36 servers / 110 skills / 9 bundles；`/<line>/mcp` 与 `/virtual/<vs>/mcp` tools/list 通过） | decommissioned | F1,F2,F3,F4,F9 |

字段口径：

- **活体计数**一律给窗口。旧栈 2026-12-24 起已 0 副本，任何「下线后」的计数都是 0，不再作为判读输入。
- **消费方**按对象计；`0` 表示切流 + 扫描后旧栈端点没有活的消费方。
- **等价物**只在 `decommissioned`/`retired` 时作为说明；未兑现的等价物在 `gates_waived` 里写明理由，不冒充通过。

## 2. 顺序与判定（D3/D4）—— 已被 2026-12-24 用户裁决取代

原顺序（catalog → a2a → quota → egress → gateway，最后拆底座）没有按部就班走完：在 gateway/目录面同 URL 接住、消费方切换、备份+演练齐备后，用户 2026-12-24 裁决**整栈下线**。本节保留作历史依据，不再作为当前判读。

## 3. 六项退役闸门（D6）—— 收口时的真实取值

`decommissioned` 面的闸门要求（v2）：`consumers_cleared` / `data_export` / `rollback` / `capability_probe` 必须为真；其余为假时必须给 `gates_waived` 理由。`decommission.status=completed` 时六面必须全部已关闭（本台账六面均为 `decommissioned`），否则机检报 `E_DECOMMISSION` 并点名未关闭面。

| 面 | ① 等价物 | ② 消费方清零 | ③ 7 天零流量 | ④ 导出+恢复演练 | ⑤ 回滚锚 | ⑥ 能力面探针 |
|---|---|---|---|---|---|---|
| audit_ledger | ✗ waived（形态试点未成熟） | ✓ | ✗ waived（未等窗） | ✓（F5/F6，栈级） | ✓（F8） | ✓（栈级 F2） |
| catalog_read | ✓ | ✓ | ✗ waived（未等窗） | ✓ | ✓ | ✓（F2） |
| a2a_discovery | ✗ waived（零使用方向、未建替代） | ✓ | ✗ waived（未等窗） | ✓ | ✓ | ✓（栈级） |
| quota_mgmt | ✗ waived（执行面未迁移，缺口） | ✓ | ✗ waived（未等窗） | ✓ | ✓ | ✓（栈级） |
| egress_auth | ✗ waived（无外部消费方、悬案未结） | ✓ | ✗ waived（未等窗） | ✓ | ✓ | ✓（栈级） |
| mcp_gateway | ✓ | ✓ | ✗ waived（未等窗） | ✓ | ✓ | ✓（F1/F2） |

## 4. 路由归属（35 个模块 / 279 条路由，源码 `ad118d4`）

> 这是 2026-12-11 对 `fd-mcp-registry@ad118d4` 的路由清点，退役后保留作归属档案（防止「无声带走」）。
> 线上运行镜像为 `sha-e57b76e`（fd-1.3.0 谱系）。

`registry/api/` 32 个路由模块 + `registry/audit|auth|health/routes.py` 3 个。归属 = 该模块服务于哪一面；不属于六面的列在 §4.1，不得沉默。

| 模块 | 路由数 | 挂载前缀（main.py） | 归属 |
|---|---|---|---|
| `registry/api/agent_routes.py` | 18 | `/api/agents` | `catalog_read`（→ 新网关 `/api/agents` 兼容） |
| `registry/api/skill_routes.py` | 20 | `/api/skills` | `catalog_read`（→ 新网关 `/api/skills`） |
| `registry/api/virtual_server_routes.py` | 10 | `/api/virtual-servers` | `catalog_read`（→ 新网关 `/api/virtual-servers`） |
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
| `registry/api/server_routes.py` | 55 | `/api/servers`（注册/健康/代理配置） | `mcp_gateway`（→ 新网关 `/api/servers`） |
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

### 4.1 未归属路由（不属六面，随宿主整体下线）

这些是控制台/身份/运维面，ADR-0007 D4 的五项与 D2 的六面都没有它们；它们不单独退役，但**必须显式列出**，否则宿主下线时会被无声带走。现已随宿主下线（2026-12-24），无替代。

| 模块 | 理由 | 处置 |
|---|---|---|
| `management_routes.py` / `iam_user_groups_routes.py` / `m2m_management_routes.py` / `okta_m2m_routes.py` / `auth0_m2m_routes.py` | 身份与 M2M 管理面，宿主是 auth-server/mongodb | 随宿主下线（2026-12-24） |
| `registry/auth/routes.py` | 控制台登录/会话 | 随宿主下线 |
| `config_routes.py` / `system_routes.py` / `log_routes.py` / `registry_management_routes.py` | 部署配置、版本统计、应用日志、注册处管理 | 随宿主下线；日志面另案 |
| `patch_key_routes.py` | 控制台 patch-key 铸造（wgk- 键） | 随宿主下线（wgk 键已由新网关 token 承接） |
| `custom_entity_routes.py` / `custom_type_routes.py` / `proxied_entities_routes.py` | 自定义实体类型与代理实体目录 | 随宿主下线 |
| `health/routes.py` | 探针面，按定义不计入活体 | 不参与退役判定 |

## 5. 底座拆除（D7）

`base_teardown.decision = allowed`（2026-12-24）。依据：

- 六面 `decommissioned`（§1），宿主四部署 `replicas=0`、ns 内 pods=0（F3）；旧端点活引用 0（F4）。
- 数据可恢复：导出 + sha256（F5）+ restore 演练 0 失败（F6）。
- 回滚锚已记（F8）。
- auth-server 承载的 `/validate` quota 执行面**未迁移**，随宿主下线 → 记在 §6（known gap），不假装已接住。

机检复核（v2）：证据键必须有内容且可判——`mongo_sha256` 是 64 位小写 hex、`restore_drill` 写明 `0 failed`，
且 `base_teardown.evidence.mongo_sha256` 必须等于 `decommission.evidence.mongo_sha256`（同一份 dump）；
占位值（如 `abc`、`done`、空对象 `{}` / 空数组 `[]`）报 `E_DECOMMISSION_EVIDENCE` / `E_BASE_TEARDOWN` 并点名字段；
`decommission` 的 `summary` / `successor` 若是空容器同样报 `E_DECOMMISSION`。
事实的 `collected_at` 若领先当前时间超过 1 天（date-only 时区容差），负年龄永远不会触发 `E_STALE_FACT`，
机检另报 `E_FACT_FUTURE` 并点名事实 id。

拆除边界（**未做，保留回滚窗**）：namespace `mcp-registry` 的清单对象、`mcp-registry-env*` secret、`mongo-dump` PVC、cheap-6 hostPath `/opt/mcp-registry-k8s/mongo` 均保留；建议 2027-01-24 后再评估是否删 ns。
cheap-1 compose 栈仍未动（原 F9「退役另案」）。

## 6. 悬案与已知缺口（收口时未结，如实留存）

| id | 事项 | 收口状态 |
|---|---|---|
| U1 | `POST /api/internal/egress-token` 触发者（20 vs 16278 两口径冲突） | **未结**：无外部消费方，随宿主下线；若再出现 egress-token 需求按新面重建 |
| U2 | quota 管理 API 内部定时；`FD_WIRE_QUOTA_GATE`/`_SERVERS` 作用面 | **未结**：管理面 0 调用随宿主下线；**执行面没有迁移** |
| U3 | a2a 是否曾有外部 peer 配置 | **未结**：0 peer / 0 location block，随宿主下线 |
| U4 | 目录读面全部消费方 | 已扫：27 对象指向 `https://mcp.finddatatech.cloud`（F9），旧端点 0（F4） |
| U5 | `AGENT_SERVING_REGISTRY_TOKEN` / `fd-*-line-token` / `credentialRef: "registry"` 命中哪条 API | 已由新网关承接：gateway token（wanxing-fleet.registry_token）+ 线票私钥迁 `fd-prod/line-token-keys`（F7） |

**已知缺口（能力面）**：旧 `auth-server /validate` 里 inline 的 quota gate（`FD_WIRE_QUOTA_GATE=true`，2 个 wire cell）随宿主退役；新网关以 Logto ticket + grant 鉴权，不带 quota gate。wire 侧计量（fd-wire-api 读旧 mongo `audit_events`）本身自 2026-11-21 已停摆（`metering_records` 最大时间戳 2026-11-21 15:50 UTC），本轮已把 `REGISTRY_MONGO_URI` 置空。若配额需要重新生效，归 fd-wire-api 自身计量面重建，不在本台账范围。

## 7. 机器块

人读表格与下面这块必须一致：删任一侧的一行，或顺位/状态漂移，`node scripts/check-registry-retirement.mjs` 即 rc 1。

```json registry-retirement-ledger
{
  "schema": "registry-retirement-ledger/v2",
  "collected_at": "2026-12-24",
  "registry_source": {
    "repo": "FindDataTechnology/fd-mcp-registry",
    "commit": "ad118d4",
    "image_tag": "sha-e57b76e",
    "build_version": "fd-1.2.2 (routes inventory) / fd-1.3.0 (running)",
    "modules_with_router": 35,
    "routes_total": 279
  },
  "facts": [
    {
      "id": "F1",
      "claim": "新网关 fd-prod/fd-mcp-gateway 1/1 Running（cheap-6，sha-1687343）；:31930/health = servers 36 / skills 110 / bundles 9 / contracts 0",
      "command": "kubectl --context cheap -n fd-prod get pods -l app.kubernetes.io/name=fd-mcp-gateway -o wide; curl -s http://100.64.0.13:31930/health",
      "window": "即时（旧栈 0 副本之后）",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f1"
    },
    {
      "id": "F2",
      "claim": "公网切流探针 6/6 = 200（healthz / api/agents / api/servers / api/virtual-servers / api/skills / fd-info line-manifest）；/virtual/lex-legal/mcp tools/list 200 有 tools",
      "command": "curl -s -o /dev/null -w '%{http_code}' -H \"Authorization: Bearer $T\" https://mcp.finddatatech.cloud<path>",
      "window": "即时",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f2"
    },
    {
      "id": "F3",
      "claim": "旧栈下线：registry/auth-server/mcpgw/mongodb 四部署 replicas=0、mcp-registry ns pods=0、mongodb-backup suspend=true；Argo app mcp-registry Synced rev 9b150456",
      "command": "kubectl --context cheap -n mcp-registry get deploy,pods,cronjob; kubectl --context cheap -n argocd get app mcp-registry",
      "window": "即时",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f3"
    },
    {
      "id": "F4",
      "claim": "fd-prod 对象扫描旧栈端点活引用 0（2 条命中为 ConfigMap 内脚本文本）",
      "command": "kubectl --context cheap -n fd-prod get deploy,sts,ds,cronjob,configmap,secret -o json | grep -E '100.64.0.13:18080|mcp-registry.svc|mcp-registry/'",
      "window": "即时快照",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f4"
    },
    {
      "id": "F5",
      "claim": "旧 mongo 导出 mcp_registry-2026-12-24.archive.gz 96MB gzip，sha256 b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6，30 集合",
      "command": "kubectl --context cheap -n mcp-registry exec <mongodb pod> -- mongodump --uri=... --archive --gzip > mcp_registry-2026-12-24.archive.gz; shasum -a 256 <file>",
      "window": "即时（下线前）",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f5"
    },
    {
      "id": "F6",
      "claim": "restore 演练：mcp_registry_restore_drill 恢复 2,312,451 文档、0 失败、30/30 集合；演练后 drop",
      "command": "kubectl --context cheap -n mcp-registry exec -i <mongodb pod> -- mongorestore --uri=... --gzip --archive --nsFrom 'mcp_registry.*' --nsTo 'mcp_registry_restore_drill.*' < archive.gz",
      "window": "即时",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f6"
    },
    {
      "id": "F7",
      "claim": "line-token-tracks-reader 验证 job：读 fd-prod/line-token-keys ✓、✗ 项 0、4/8 线三层全过、4 条判不出（kubelet exec proxy error）",
      "command": "kubectl --context cheap -n fd-prod logs job/lt-migrate-test3 --all-containers",
      "window": "即时",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f7"
    },
    {
      "id": "F8",
      "claim": "回滚锚齐：旧镜像 tag（registry sha-e57b76e / auth-server sha-aa13bde / mcpgw 1.32.0 / mongo 8.2）、gitops commit 9b150456、边缘配置备份、F5 dump",
      "command": "kubectl --context cheap -n mcp-registry get deploy -o json; git -C fd-infra-deploy log --oneline -1",
      "window": "即时",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f8"
    },
    {
      "id": "F9",
      "claim": "27 个 fd-prod 对象引用 https://mcp.finddatatech.cloud（边缘全路径 → 新网关）；wanxing-fleet.registry_url = https://mcp.finddatatech.cloud",
      "command": "kubectl --context cheap -n fd-prod get deploy,sts,cronjob,configmap,secret -o json | grep -l mcp.finddatatech.cloud",
      "window": "即时快照",
      "collected_at": "2026-12-24",
      "source": "docs/registry-retirement-evidence-2026-12-24.md#f9"
    }
  ],
  "faces": [
    {
      "id": "audit_ledger",
      "name": "audit-ledger（形态试点）",
      "rank": 0,
      "status": "decommissioned",
      "live_count": {
        "value": 0,
        "window": "随宿主下线（2026-12-24 旧栈 pods=0）；旧 audit_events 448,619 条在 dump 中",
        "command": "kubectl --context cheap -n mcp-registry get pods"
      },
      "consumers": {
        "count": 0,
        "locations": ["旧栈内无消费方；facet 插件宿主（packs/audit-ledger/facet-plugin）不在旧栈内、不受影响"]
      },
      "equivalence": {
        "form": "form_only",
        "detail": "插件形只覆盖 facet 宿主装/卸/启停，不是 registry 调用审计（registry/audit 未迁出）；随宿主下线，无替代"
      },
      "facts": ["F3", "F5"],
      "gates": {
        "equivalence": false,
        "consumers_cleared": true,
        "seven_day_zero": false,
        "data_export": true,
        "rollback": true,
        "capability_probe": true
      },
      "gates_waived": [
        { "gate": "equivalence", "reason": "形态试点未成熟为调用审计等价物；整栈下线不强求等价物" },
        { "gate": "seven_day_zero", "reason": "用户 2026-12-24 裁决不等 7 天观察窗，整栈即时下线" }
      ]
    },
    {
      "id": "catalog_read",
      "name": "目录读面（agents/skills/virtual-servers/line-manifest）",
      "rank": 1,
      "status": "decommissioned",
      "live_count": {
        "value": 33,
        "window": "24h（2026-12-11 初测：agents 13 + skills 2 + virtual-servers 16 + packs intro 2）；2026-12-24 起旧栈 0 流量",
        "command": "kubectl -n mcp-registry logs deploy/registry --since=24h | grep -cE '\"(GET|POST) /api/(agents|skills|virtual-servers)|/agent/packs/'"
      },
      "consumers": {
        "count": 0,
        "locations": [
          "旧端点活引用 0（F4）",
          "27 个 fd-prod 对象指向 https://mcp.finddatatech.cloud，边缘由新网关接住（F9）"
        ]
      },
      "equivalence": {
        "form": "plugin",
        "detail": "fd-mcp-gateway 兼容 API 同 URL 接住（/api/agents、/api/servers、/api/virtual-servers、/api/skills、/<line>/.well-known/line-manifest.json，F2 全 200）+ mcp-local/market-catalog 本地目录"
      },
      "facts": ["F1", "F2", "F4", "F9"],
      "gates": {
        "equivalence": true,
        "consumers_cleared": true,
        "seven_day_zero": false,
        "data_export": true,
        "rollback": true,
        "capability_probe": true
      },
      "gates_waived": [
        { "gate": "seven_day_zero", "reason": "用户 2026-12-24 裁决不等 7 天观察窗，整栈即时下线" }
      ]
    },
    {
      "id": "a2a_discovery",
      "name": "a2a-discovery（federation / ANS / well-known / ARD）",
      "rank": 2,
      "status": "decommissioned",
      "live_count": {
        "value": 0,
        "window": "2026-12-11 24h 窗 62 行空转（0 peer / 0 location block）；2026-12-24 随宿主下线",
        "command": "kubectl -n mcp-registry logs deploy/registry --since=24h | grep -c 'A2A agent location blocks'"
      },
      "consumers": {
        "count": 0,
        "locations": ["无外部 peer（0 peer / 0 location block；入向复核 U3 未走完即随宿主关闭）"]
      },
      "equivalence": {
        "form": "negative",
        "detail": "零使用方向 + 随宿主下线；未建替代，三证（内部定时审计、7 天零、消费方 0）未齐即随整栈关闭"
      },
      "facts": ["F3"],
      "gates": {
        "equivalence": false,
        "consumers_cleared": true,
        "seven_day_zero": false,
        "data_export": true,
        "rollback": true,
        "capability_probe": true
      },
      "gates_waived": [
        { "gate": "equivalence", "reason": "零使用方向，未建替代" },
        { "gate": "seven_day_zero", "reason": "用户 2026-12-24 裁决不等 7 天观察窗，整栈即时下线" }
      ]
    },
    {
      "id": "quota_mgmt",
      "name": "quota 管理面（执行面分列）",
      "rank": 3,
      "status": "decommissioned",
      "live_count": {
        "value": 0,
        "window": "24h 管理面 0 调用（2026-12-11 初测）；执行面随 auth-server 下线",
        "command": "kubectl -n mcp-registry logs deploy/registry --since=24h | grep -cE 'quota|budget|usage|billing'"
      },
      "consumers": {
        "count": 0,
        "locations": ["registry 侧无管理 API 调用"]
      },
      "equivalence": {
        "form": "pending",
        "detail": "管理面 0 调用随宿主下线；执行面（auth-server /validate inline quota gate）未迁移、随宿主一并退役 —— 已知缺口（§6）"
      },
      "facts": ["F3"],
      "execution_face": {
        "name": "auth-server /validate quota gate（auth_server/preflight_quota.py）",
        "host": "auth-server",
        "live_count": "FD_WIRE_QUOTA_GATE=true；FD_WIRE_QUOTA_SERVERS 2 个 cell（2026-12-11 初测）",
        "migrated": false,
        "zero_use_proven": false,
        "gap_recorded": true
      },
      "gates": {
        "equivalence": false,
        "consumers_cleared": true,
        "seven_day_zero": false,
        "data_export": true,
        "rollback": true,
        "capability_probe": true
      },
      "gates_waived": [
        { "gate": "equivalence", "reason": "执行面未迁移，随宿主下线，记为已知缺口（§6）" },
        { "gate": "seven_day_zero", "reason": "用户 2026-12-24 裁决不等 7 天观察窗，整栈即时下线" }
      ]
    },
    {
      "id": "egress_auth",
      "name": "egress-auth（egress-token / PAT 注入）",
      "rank": 4,
      "status": "decommissioned",
      "live_count": {
        "value": 0,
        "window": "下线后 0；下线前 2026-12-11 测 20/24h vs 16278/28.4h（两口径冲突未定案）",
        "command": "kubectl -n mcp-registry exec deploy/registry -- curl -s http://127.0.0.1:9464/metrics | grep 'internal/egress-token'"
      },
      "consumers": {
        "count": 0,
        "locations": ["无外部消费方（U1 触发者未定位）"]
      },
      "equivalence": {
        "form": "pending",
        "detail": "未建替代：内部 egress-token 面随宿主下线；两口径悬案未结（§6）"
      },
      "facts": ["F3"],
      "gates": {
        "equivalence": false,
        "consumers_cleared": true,
        "seven_day_zero": false,
        "data_export": true,
        "rollback": true,
        "capability_probe": true
      },
      "gates_waived": [
        { "gate": "equivalence", "reason": "无外部消费方，未建替代，悬案随宿主关闭（§6）" },
        { "gate": "seven_day_zero", "reason": "用户 2026-12-24 裁决不等 7 天观察窗，整栈即时下线" }
      ]
    },
    {
      "id": "mcp_gateway",
      "name": "mcp-gateway（POST /mcp + server 注册 + 代理 + 会话）",
      "rank": 5,
      "status": "decommissioned",
      "live_count": {
        "value": 3252,
        "window": "24h（2026-12-11 旧 mcpgw 24h）；2026-12-24 切流后旧栈 0 流量",
        "command": "kubectl -n mcp-registry logs deploy/mcpgw --since=24h | grep -c '\"POST /mcp '"
      },
      "consumers": {
        "count": 0,
        "locations": [
          "27 个 fd-prod 对象指向 https://mcp.finddatatech.cloud，边缘全路径切到 fd-mcp-gateway（F2/F9）",
          "旧端点活引用 0（F4）"
        ]
      },
      "equivalence": {
        "form": "plugin",
        "detail": "fd-mcp-gateway 同 URL 接住：healthz 200、/api/* 全 200、/<line>/mcp 与 /virtual/<vs>/mcp tools/list 通过（F1/F2）；36 servers / 110 skills / 9 bundles"
      },
      "facts": ["F1", "F2", "F3", "F4", "F9"],
      "gates": {
        "equivalence": true,
        "consumers_cleared": true,
        "seven_day_zero": false,
        "data_export": true,
        "rollback": true,
        "capability_probe": true
      },
      "gates_waived": [
        { "gate": "seven_day_zero", "reason": "用户 2026-12-24 裁决不等 7 天观察窗，整栈即时下线" }
      ]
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
    { "module": "registry/api/management_routes.py", "routes": 10, "reason": "IAM users/groups 管理面，宿主是 auth-server/mongodb", "disposition": "随宿主下线（2026-12-24）" },
    { "module": "registry/api/config_routes.py", "routes": 3, "reason": "部署配置面", "disposition": "随宿主下线" },
    { "module": "registry/api/system_routes.py", "routes": 4, "reason": "版本/统计", "disposition": "随宿主下线" },
    { "module": "registry/api/log_routes.py", "routes": 3, "reason": "应用日志查询", "disposition": "随宿主下线；observability 另案" },
    { "module": "registry/api/m2m_management_routes.py", "routes": 5, "reason": "M2M 客户端管理", "disposition": "随宿主下线" },
    { "module": "registry/api/okta_m2m_routes.py", "routes": 4, "reason": "Okta M2M 管理", "disposition": "随宿主下线" },
    { "module": "registry/api/auth0_m2m_routes.py", "routes": 4, "reason": "Auth0 M2M 管理", "disposition": "随宿主下线" },
    { "module": "registry/api/iam_user_groups_routes.py", "routes": 6, "reason": "用户-组回退注册", "disposition": "随宿主下线" },
    { "module": "registry/api/patch_key_routes.py", "routes": 3, "reason": "控制台 patch-key 铸造（U5 凭据面）", "disposition": "随宿主下线；wgk 键由新网关 token 承接" },
    { "module": "registry/api/custom_entity_routes.py", "routes": 8, "reason": "自定义实体目录", "disposition": "随宿主下线" },
    { "module": "registry/api/custom_type_routes.py", "routes": 5, "reason": "自定义类型", "disposition": "随宿主下线" },
    { "module": "registry/api/proxied_entities_routes.py", "routes": 1, "reason": "代理实体只读列表", "disposition": "随宿主下线" },
    { "module": "registry/api/registry_management_routes.py", "routes": 3, "reason": "注册处管理", "disposition": "随宿主下线" },
    { "module": "registry/auth/routes.py", "routes": 8, "reason": "控制台登录/会话", "disposition": "随宿主下线" },
    { "module": "registry/health/routes.py", "routes": 2, "reason": "探针面，按定义不计活体", "disposition": "不参与退役判定" }
  ],
  "decommission": {
    "status": "completed",
    "decided_at": "2026-12-24",
    "authority": "用户 2026-12-24 裁决：旧 registry 栈现在就下线、全部处理（不等 D6 逐面 7 天观察窗）",
    "summary": "fd-mcp-gateway（sha-1687343）在边缘同 URL 接住全部路径与旧栈数据；消费方全部指向 https://mcp.finddatatech.cloud；备份+sha256+restore 演练完成；旧栈四部署 replicas=0、pods=0、备份 CronJob suspend；六面随宿主 decommissioned，未兑现的等价物在 gates_waived 逐面写明，两笔悬案与 quota 执行面缺口记在 §6。",
    "successor": {
      "name": "fd-mcp-gateway",
      "image": "ccr.ccs.tencentyun.com/finddata/fd-mcp-gateway:sha-1687343",
      "url": "https://mcp.finddatatech.cloud",
      "health": "servers=36 skills=110 bundles=9 contracts=0"
    },
    "evidence": {
      "cutover_probe": "F2",
      "consumers_scan": "F4",
      "mongo_export": "mcp_registry-2026-12-24.archive.gz (96MB gzip)",
      "mongo_sha256": "b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6",
      "restore_drill": "F6: mcp_registry_restore_drill 2,312,451 docs / 0 failed / 30 collections, dropped after drill",
      "rollback_anchor": "F8"
    }
  },
  "base_teardown": {
    "decision": "allowed",
    "reason": "六面 decommissioned（§1）；旧栈 replicas=0/pods=0（F3）；消费方活引用 0（F4）；导出+sha256+恢复演练齐备（F5/F6）；回滚锚齐（F8）。保留 ns 与 secret 作回滚窗。",
    "evidence": {
      "mongo_export": "mcp_registry-2026-12-24.archive.gz (96MB gzip; /Users/chengsishi/Doubao/chats/2026-12-23/new-chat-98/registry-retirement/)",
      "mongo_sha256": "b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6",
      "restore_drill": "2026-12-24: mongorestore 至 mcp_registry_restore_drill → 2,312,451 docs restored / 0 failed / 30 集合；演练后 drop"
    }
  }
}
```

## 8. 收口记录（2026-12-24）

1. **网关就位**：`fd-mcp-gateway` 兼容层（commit `1687343`）部署 cheap-6，pod 1/1 Running；边缘 `mcp-gateway.caddy` 全路径切到新网关（36 条精确 `/<line>/mcp` + `/mcp/*`、`/api/*`、`/virtual/*`、`/healthz`、well-known）。
2. **消费方切换**：`wanxing-fleet.registry_url` → `https://mcp.finddatatech.cloud`（fleet-observer / wanxing-facade 重启）；`fd-wire-env` / `fd-lex-env` 的旧 registry mongo 配置置空；`line-token-keys` secret 复制到 `fd-prod`，`line-token-tracks-reader` CronJob/Role 改 `--signing-secret-namespace fd-prod`（commit `f9158e93`）并实跑验证（F7）。
3. **数据保全**：mongodump → sha256（F5）→ restore 演练（F6）→ drop 演练库。
4. **旧栈下线**：gitops `mcp-registry/prod/*.yaml` 四部署 `replicas: 0`、`mongodb-backup` `suspend: true`（commit `9b150456`）；Argo app `mcp-registry` 硬刷新后 Synced；ns 内 pods=0；历史 Completed/Error pod、旧 backup job、旧 `line-token-tracks-reader` Role/RoleBinding 清掉。
5. **台账收口**：本文件升 v2 + `scripts/check-registry-retirement.mjs` 支持 `decommissioned` 状态、`gates_waived` 与 `decommission` 块证据闸；新增 `docs/registry-retirement-evidence-2026-12-24.md`。

## 9. 历史事实快照（2026-12-11 初版侦察，已过期，不参与判读）

> 保留作对照：这些数字说明为什么当年先切目录面、最后切 gateway。机器块 `facts` 不再包含它们。

- 初版 F1：四 pod Running、公网 `/health` 200。
- 初版 F2：mcpgw 24h `POST /mcp` = 3252（notes 3306）。
- 初版 F3：fd-prod 直引 `mcp.finddatatech.cloud`：14 Deployment + 2 CronJob + 11 ConfigMap = 27 对象。
- 初版 F4：registry 源码 35 个含 APIRouter 模块 / 279 条路由（ad118d4）。
- 初版 F6：audit-ledger 插件主体是 facet 插件宿主的装/卸/启停事件。
- 初版 F7：目录读面本地等价物对拍 54/54 字段 0 差异。
- 初版 F8/F11：quota 执行面在 auth-server `/validate` inline；`FD_WIRE_QUOTA_GATE=true`（2 个 wire cell）。
- 初版 F9：cheap-1 compose 栈无公网流量（退役另案）。
- 初版 F10：进程计数器 28.4h：`/internal/egress-token` 16278、`/agents` 17450、`/virtual-servers/{vs_path}` 11457、`/skills` 679。
- 原始命令与输出：`openspec/changes/archive/2026-12-13-registry-retirement-recon/notes/evidence-commands-2026-12-11.md`。