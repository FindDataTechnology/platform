# registry 退役侦察——可复跑取证记录（2026-12-11T23:20-23:35 +08）

> 本文件补 `recon-facts-2026-12-11.md`（输入材料，**未改**）：把 F1-F4 的取证命令、观测窗口、采集时间
> 与**本轮真实输出**写全，并逐项记录与 notes 计数的漂移。判读不写在这里，写在台账
> `docs/registry-retirement-ledger.md` §2/§6。
>
> 执行环境：`kubectl --context cheap`（server `https://100.64.0.13:6443`，与 `cheap-ts` 同一 API server）；
> 容器日志经 `kubectl logs`（kubelet 轮转，非归档）；registry 计数器经容器内 `curl 127.0.0.1:9464/metrics`。
> 源码口径：`fd-mcp-registry` 本地检出 `ad118d4`（= 生产镜像 `sha-ad118d4`，BUILD_VERSION fd-1.2.2）。

## F1 存活面

```bash
kubectl --context cheap -n mcp-registry get pods -o wide
curl -s -o /dev/null -w '%{http_code}' https://mcp.finddatatech.cloud/health
```

真实输出（2026-12-11T23:20+08）：

```text
NAME                           READY   STATUS    RESTARTS        AGE
auth-server-6cf4dc9455-vfs2s   1/1     Running   0               40h
mcpgw-6f947747fd-4w8ww         1/1     Running   2 (4d ago)      5d16h
mongodb-5b8ffdfc7c-ptzdp       1/1     Running   3 (12m ago)     6d17h
registry-c7fcf45c6-6dd8l       1/1     Running   1 (28h ago)     40h

health=200 time=0.510522s
```

与 notes §1 的差异：mcpgw 5d16h（notes 5d15h）、mongodb 6d17h（notes 6d16h）、mongodb 重启 3 次
（12 分钟前有一次）——窗口漂移 1h，形态未变（四 pod Running、/health 200）。

## F2 24h 流量

### F2a mcpgw（可复跑，真 24h 窗口）

```bash
kubectl --context cheap -n mcp-registry logs deploy/mcpgw --since=24h --timestamps > /tmp/gw24.log
sed -n '1p;$p' /tmp/gw24.log            # 窗口边界
grep -c '"POST /mcp ' /tmp/gw24.log     # 计数
```

真实输出：

```text
2026-12-10T23:23:39.024893329+08:00 INFO …     # 首行
2026-12-11T23:23:21.256695905+08:00 {"ti…      # 末行（窗口 24.0h，未截断）
3252                                            # POST /mcp
```

- 文件 10,997 行 / 1,501,273 字节；`--since=24h` 覆盖满 24.0h（首行恰在 24h 前），**计数可用**。
- 同窗口内其他路径：无（mcpgw 只记录 `POST /mcp` 与少量 `Invalid HTTP request`）。

### F2b registry（容器日志保留窗不足，24h 计数不可用）

```bash
kubectl --context cheap -n mcp-registry logs deploy/registry --since=24h --timestamps > /tmp/reg24.log
sed -n '1p;$p' /tmp/reg24.log; wc -l -c /tmp/reg24.log
```

真实输出：

```text
2026-12-11T23:22:40.676412612+08:00 {"timestamp":"2026-12-11T15:22:40.675907+00:00" …   # 首行
2026-12-11T23:23:38.530790629+08:00 {"timestamp":"2026-12-11T15:23:38.…" …             # 末行
     432    127035 /tmp/reg24.log                                                     # 窗口仅 58 秒
```

**结论（窗口事实，不是判读）**：registry 每秒写 ~7 条 JSON（含 uvicorn access + 应用日志），
kubelet 侧保留窗只有 **~1 分钟 / 127KB**。因此 `--since=24h` 对 registry **拿不到 24h**，
notes 的 registry 侧计数（egress 20 / virtual-servers 16 / agents 13 / skills 2 / packs 2）
**无法用同一命令在本窗口复现**。可复跑的替代源见 F10（进程计数器），但它给的是进程存活期，
不是 24h —— 两者不可互换。

### F2c 漂移对照

| 项 | notes 24h | 本轮复测 | 窗口 | 差异 |
|---|---|---|---|---|
| `POST /mcp`（mcpgw） | 3306 | **3252** | 24.0h（10-10 23:23 → 12-11 23:23） | −54（−1.6%），观测窗不同日 |
| `GET /health` | 37 | 计数器 13626（28.4h，含 k8s 探针直连） | 28.4h | 口径不同：notes 只数探针日志行，计数器含全部 loopback 请求 |
| `POST /api/internal/egress-token` | 20 | 计数器 16278（28.4h） | 28.4h | **差 3 个数量级 → 口径未统一，交 2.1（U1）** |
| `GET /api/virtual-servers/*` | 16 | 计数器 11457（28.4h） | 28.4h | 同上，口径未统一 |
| `GET /api/agents?limit=500` | 13 | 计数器 `/agents` 17450（28.4h） | 28.4h | 同上（计数器按路由模板，不按 query） |
| `GET /api/skills?limit=500` | 2 | 计数器 679（28.4h） | 28.4h | 同上 |
| `POST /fd-wire-cell-*/mcp` | 6 | 未在 mcpgw 日志出现 | — | 该路由不经 mcpgw（在 registry/nginx 侧），本窗口不可见 |
| quota/budget/usage/billing | 0 | 0（registry 源码无 quota 路由，见 F4） | — | 一致：registry 侧确无该面路由 |
| a2a/federation | 62 行空转 | 本轮未单独抓（窗口不足） | — | 沿用 notes，2.3 重测 |

## F3 消费方扫描

```bash
kubectl --context cheap -n fd-prod get deploy,statefulset,daemonset,cronjob,configmap -o json > /tmp/fdprod.json
jq -r '.items[] | select((. | tostring) | test("mcp.finddatatech.cloud")) | "\(.kind)/\(.metadata.name)"' /tmp/fdprod.json | sort
jq -r '.items[] | tostring' /tmp/fdprod.json | grep -oE 'mcp\.finddatatech\.cloud[^"\\ ,;)]*' | sort -u
```

真实输出（2026-12-11T23:25+08）：

```text
ConfigMap/agent-serving-probe-src          Deployment/fd-erp-ledger-mcp
ConfigMap/capability-catalog-views-probe-src Deployment/fd-erp-ledger-mcp-shop-example
ConfigMap/chain-probes-gate-src            Deployment/fd-info
ConfigMap/domain-demo-readiness-src        Deployment/fd-juchuang-api
ConfigMap/edge-probe-src                   Deployment/fd-legal-search-mcp
ConfigMap/edge-probe-state                 Deployment/fd-lex-api
ConfigMap/fd-caas-content-chain-probe-src  Deployment/fd-sentiment
ConfigMap/infra-telemetry-ledger           Deployment/fd-wire-api
ConfigMap/line-manifests                   Deployment/fd-zhengxin-reference
ConfigMap/platform-config                  Deployment/fd-zhesi-reference
ConfigMap/platform-mcp-config              Deployment/platform
CronJob/capability-catalog-views-reader    Deployment/platform-demo
CronJob/registry-credential-renewal        Deployment/agent-runner-serving
                                           Deployment/facet-ops-mcp
```

计数（三种口径，别混）：

| 口径 | 值 | 命令 |
|---|---|---|
| fd-prod 直引**对象** | **27**（14 Deployment + 2 CronJob + 11 ConfigMap） | 上表 |
| 全集群 Deployment 直引 | 15（fd-prod 14 + mcp-registry ns 1） | `kubectl get deploy -A -o json` + 同 jq |
| 去重 URL 路径 | 26（裸域与 `/` 各一；含 3 个 `fd-wire-cell-*/mcp`、`api/jwks?aud=erp-vertical-api`、`fd-find-data-business-mcp`、`api`） | `grep -oE` 后去尾随 `/`、反引号 |

**与 notes「31 个 fd-prod 部署」的差异**：notes 的 31 既不是对象数（27）也不是 Deployment 数（14），
也不是 URL 数（26）→ 口径不可复现，已在台账 §6-U4 挂冲突，交 2.4 复述。逐项佐证：`platform-config`
里 `REGISTRY_URL=https://mcp.finddatatech.cloud`、`REGISTRY_VENDOR_LANE=service-token` 可读；
`fd-*-line-token` 类 secret 实测 **10 个**（notes 记 6 个）；`wanxing-fleet` secret 存在（23 键）。
`mcp.json credentialRef: "registry"` 在本仓不可见（本仓只有 `mcp.example.json`，15 server / 0 ref；
同名字符串只出现在 `test/mcp-gateway-deployment-credential.test.mjs` 夹具）→ 属部署侧，U5 定位。

## F4 路由模块清单

```bash
cd <fd-mcp-registry 本地检出>
git ls-tree -l ad118d4 registry/api/ | awk '{printf "%8.1fKB %s\n", $4/1024, $5}'
git grep -l "APIRouter" ad118d4 -- 'registry/' | sed 's/^ad118d4://' | sort
git show ad118d4:registry/main.py | grep -n -E "include_router|prefix"
```

真实输出（摘要）：

```text
# 35 个含 APIRouter 的文件（registry/api/ 32 + audit/auth/health 3）
registry/api/agent_routes.py            108.2KB   18 条路由
registry/api/egress_auth_routes.py       70.9KB   13
registry/api/federation_routes.py        52.7KB   16
registry/api/config_routes.py            55.6KB    3
registry/api/server_routes.py           303.1KB   55
registry/api/skill_routes.py             62.4KB   20
…（共 32 个 *_routes.py，合计 263 条）+ audit 6 / auth 8 / health 2 = 279 条
```

挂载证据（`main.py`，ad118d4）：`egress_auth_router` → `/api`；`servers_router` → `/api`；
`agent_router` → `/api`；`skill_router` → `/api`；`virtual_server_router` → `/api`；
`federation_router` → `/api`；`audit_router` → `/api`；`wellknown_router` → `/.well-known`；
`cimd_router` 无前缀；`ard_router` → `/api/ard`；`registry_router` → `/api/registry`。
逐模块归属见台账 §4（35 行，20 条归属六面 + 15 条 §4.1 未归属）。

## F10 registry 进程计数器（24h 计数不可得时的交叉源）

```bash
kubectl --context cheap -n mcp-registry exec deploy/registry -- \
  curl -s http://127.0.0.1:9464/metrics | grep '^http_server_duration_milliseconds_count'
```

真实输出（2026-12-11T23:25+08；`process_start_time_seconds=1796900100` → 2026-12-10T18:55+08，窗口 28.4h）：

| 路由模板 | 方法 | 计数（28.4h） |
|---|---|---|
| `/agents` | GET | 17450 |
| `/internal/egress-token` | POST | 16278 |
| `/health` | GET | 13626 |
| `/virtual-servers/{vs_path}` | GET | 11457 |
| `/{full_path}` | GET | 10711 |
| `/{full_path}` | POST | 7136 |
| `/virtual-servers` | GET | 1275 |
| `/servers` | GET | 773 |
| `/skills` | GET | 679 |

已知局限（必须连着数一起引用）：

1. 窗口是**进程存活期 28.4h**，不是 24h；registry 28h 前重启过（`RESTARTS 1 (28h ago)`），计数器随重启清零。
2. 所有流量都呈现为 `http_host=127.0.0.1:7860`（nginx 反代到本机 7860），**k8s 探针与真实客户流量不可分**。
3. 路由模板不带 `/api` 前缀（app 的 `root_path=/api` 被剥掉），`/internal/egress-token` 即 `POST /api/internal/egress-token`。

## F11 quota 执行面开关快照

```bash
kubectl --context cheap -n mcp-registry get secret mcp-registry-env-auth -o json | jq -r '.data | keys[]'
kubectl --context cheap -n mcp-registry get secret mcp-registry-env-auth \
  -o jsonpath='{.data.FD_WIRE_QUOTA_GATE}' | base64 -d
```

真实输出：

```text
FD_WIRE_QUOTA_GATE
FD_WIRE_QUOTA_SERVERS
FD_WIRE_QUOTA_TTL
FD_WIRE_QUOTA_URL
…

FD_WIRE_QUOTA_GATE=true
FD_WIRE_QUOTA_SERVERS=fd-wire-cell-drillcust001,fd-wire-cell-pgauto001
FD_WIRE_QUOTA_URL=https://wire.finddatatech.cloud
```

与 `docs/registry-maintenance.md` §9.2 的差异：文档记 3 个 server（含 `fd-find-data-business-mcp`），
线上只有 2 个 cell → 文档滞后，2.2 修正。**只读 secret 的键名与这三个非敏感值，未读其他值**。

## 重跑配方（下一个观测窗）

```bash
# 1) 存活面
kubectl --context cheap -n mcp-registry get pods -o wide
curl -s -o /dev/null -w '%{http_code}\n' https://mcp.finddatatech.cloud/health

# 2) mcpgw 24h（唯一能拿满 24h 的容器日志）
kubectl --context cheap -n mcp-registry logs deploy/mcpgw --since=24h --timestamps > /tmp/gw24.log
sed -n '1p;$p' /tmp/gw24.log; grep -c '"POST /mcp ' /tmp/gw24.log

# 3) registry 侧：先验保留窗，再决定用日志还是计数器
kubectl --context cheap -n mcp-registry logs deploy/registry --since=24h --timestamps | sed -n '1p;$p'
kubectl --context cheap -n mcp-registry exec deploy/registry -- curl -s http://127.0.0.1:9464/metrics \
  | grep -E '^http_server_duration_milliseconds_count' | grep -E 'egress-token|/agents|/skills|virtual-servers'

# 4) 消费方
kubectl --context cheap -n fd-prod get deploy,statefulset,daemonset,cronjob,configmap -o json \
  | jq -r '.items[] | select((. | tostring) | test("mcp.finddatatech.cloud")) | "\(.kind)/\(.metadata.name)"' | sort

# 5) 台账闸（改完台账必须绿）
node scripts/check-registry-retirement.mjs
```

**7 天纪律**：以上任一项超过 7 天未重跑，台账闸即 `E_STALE_FACT` rc 1 —— 那是设计意图（D1），不是故障；
重跑后把台账 §0 对应事实的 `collected_at` 改成新日期。
