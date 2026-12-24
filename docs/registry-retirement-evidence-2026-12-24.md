# registry 退役收口证据（2026-12-24）

> 配套台账：`docs/registry-retirement-ledger.md`（schema v2，2026-12-24 收口）。
> 取证时间：2026-12-24（Asia/Shanghai，白天窗口）。本机产物目录：
> `/Users/chengsishi/Doubao/chats/2026-12-23/new-chat-98/registry-retirement/`。

## F1 新网关在岗

- `kubectl --context cheap -n fd-prod get pods -l app.kubernetes.io/name=fd-mcp-gateway -o wide` → 1/1 Running，节点 `cheap-6`，镜像 `ccr.ccs.tencentyun.com/finddata/fd-mcp-gateway:sha-1687343`
- `curl -s http://100.64.0.13:31930/health` → `{"ok":true,"servers":36,"skills":110,"contracts":0,"bundles":9,"version":"0.1.0"}`

## F2 公网切流探针（旧栈 0 副本之后复测）

| 路径 | 结果 |
|---|---|
| `/healthz` | 200 |
| `/api/agents?limit=1` | 200 |
| `/api/servers?limit=1` | 200 |
| `/api/virtual-servers` | 200 |
| `/api/skills?limit=1` | 200 |
| `/fd-info/.well-known/line-manifest.json` | 200 |
| `POST /virtual/lex-legal/mcp` tools/list | 200（result.tools 非空） |

（请求头 `Authorization: Bearer <wanxing-fleet.registry_token>`；`/fd-info/mcp` 用静态 MCP_BEARER_TOKEN 打回 `invalid credentials` 属线侧换票语义，非网关 5xx；`/fd-info/mcp` 的线票链路由 F7 验证 job 覆盖。）

## F3 旧栈下线

- `kubectl --context cheap -n mcp-registry get deploy` → `auth-server 0 / mcpgw 0 / mongodb 0 / registry 0`（DESIRED 均为 0）
- `kubectl --context cheap -n mcp-registry get pods --no-headers | wc -l` → 0
- `kubectl --context cheap -n mcp-registry get cronjob mongodb-backup -o jsonpath='{.spec.suspend}'` → `true`
- `kubectl --context cheap -n argocd get app mcp-registry` → `Synced`，revision `9b150456cd4b0b9d14db3143071e9e2530ecef91`
- gitops：`fd-infra-deploy` 提交 `9b150456`「mcp-registry: 旧 registry 栈下线 —— 四部署 replicas=0、mongodb-backup 暂停」
- 保留（回滚窗内不删）：namespace `mcp-registry` 的清单对象、`mcp-registry-env*` secret、PVC `mongo-dump`（local-path）、hostPath `/opt/mcp-registry-k8s/mongo`

## F4 消费方扫描

- fd-prod `deploy,sts,ds,cronjob,configmap,secret` 全文扫描 `100.64.0.13:18080` / `mcp-registry.svc` / `mcp-registry/` / `namespace: mcp-registry`
  → 命中 2 条，均为 ConfigMap 中脚本文本：`chain-probes-gate-src`（探针元数据里的 repo 路径 `fd-mcp-registry/scripts/...`）、`line-token-tracks-reader-src`（脚本 docstring 讲述旧 secret 名）——不是活路由。
- 活引用 0。

## F5 旧 mongo 导出

- 文件：`registry-retirement/mcp_registry-2026-12-24.archive.gz`（96 MB，gzip）
- sha256：`b805717abd01042fab775f572c9c7e28f5baa23de2d4efcf5c1cebf32de6d2d6`（同目录 `.sha256`）
- 集合数：30；`mongodump` 报 `application_logs_default` 1,862,030 文档；导出前 estimatedDocumentCount 合计 2,307,257（见 `source-collection-counts.json`）

## F6 restore 演练

- `mongorestore --gzip --archive --nsFrom 'mcp_registry.*' --nsTo 'mcp_registry_restore_drill.*'`
  → `2312451 document(s) restored successfully. 0 document(s) failed to restore.`
- 演练库集合数 30/30（与源库逐集合对比见 `drill-collection-counts.json`；差异仅 `application_logs_default` 1857009→1854416、`audit_events_default` 448619→448517，来自 TTL/活跃写入窗口）
- 演练后已 `db.dropDatabase()`；旧 mongo 仅剩 `mcp_registry`。

## F7 line-token-tracks-reader 验证 job（迁移后首次成功跑）

- job `fd-prod/lt-migrate-test3`（从 CronJob 复制、nodeSelector cheap-6 一次性验证，跑完已删）
- 输出：`网关：enabled=True 旧车道名单=(空/已退役)`、`铸票私钥：fd-prod/line-token-keys（前缀 LINE_TOKEN_KEY_）`、`发现 8 条已接线`
- 判词：`✗` 项 0；`4/8 条线三层全过`（fd-info、fd-sentiment、fd-wire-api、fd-zhengxin-reference），4 条「判不出」（fd-erp-ledger-mcp、fd-erp-ledger-mcp-shop-example、fd-legal-search-mcp、fd-zhesi-reference）——原因是 cluster→kubelet exec proxy `error dialing backend`，非迁移面
- 日志全文：`registry-retirement/line-token-tracks-reader-verify-2026-12-24.log`
- CronJob 清单修复：`all-services/prod/line-token-tracks-reader.yaml` 补显式 `namespace: fd-prod`（提交 `f9158e93`），并清掉 kubectl apply 误落 `default` 的 4 个同名对象

## F8 回滚锚

- 旧镜像 tag：`registry=ccr.ccs.tencentyun.com/yizuo/mcp-registry:sha-e57b76e`、`auth-server=.../mcp-auth-server:sha-aa13bde`、`mcpgw=.../mcpgw:1.32.0`、`mongodb=mongo:8.2`（详见 `registry-retirement/old-stack-deployments-pre-decommission.txt`）
- 回滚操作：在 gitops 把 `mcp-registry/prod/*.yaml` 的 `replicas` 改回 1（及 `mongodb-backup` suspend 去掉）→ push → Argo `mcp-registry`（selfHeal）自动拉回；需先 `kubectl -n argocd annotate app mcp-registry argocd.argoproj.io/refresh=hard --overwrite` 触发重新拉取
- 边缘：cheap1 `/etc/caddy/edge/mcp-gateway.caddy` 备份 `mcp-gateway.caddy.bak-cut-*`；pre-cut 版 `/tmp/mcp-gateway.caddy.precut`；gitops `edge/routes/mcp-gateway.caddy` 提交 `44b4d8e3`
- 数据：F5 的 dump + F6 的演练；另 PVC `mongo-dump` 里保有 2026-12-22/23/24 的每日 `mongodb-backup` 产物（CronJob 已 suspend）

## F9 消费方指向

- `kubectl -n fd-prod get deploy,sts,cronjob,configmap,secret -o json` 里出现 `mcp.finddatatech.cloud` 的对象 27 个（14 Deployment + 2 CronJob + 10 ConfigMap + Secret/fd-mcp-gateway-logto-m2m）
- `wanxing-fleet.registry_url` = `https://mcp.finddatatech.cloud`
- 边缘 `mcp.finddatatech.cloud` 全路径（`/mcp/*`、`/api/*`、`/virtual/*`、`/healthz`、well-known、36 条精确 `/<line>/mcp`）→ `fd-mcp-gateway` NodePort 31930（cheap-6/8/5 三地址）