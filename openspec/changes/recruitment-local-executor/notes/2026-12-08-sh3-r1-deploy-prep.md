# 2026-12-08 sh3-rec / r1 — 部署准备草案（§9.2 云端部署，BLOCKED_DEPLOY）

- lane: sh3-rec r1（部署准备，只出草案、不执行部署、不勾 tasks.md）
- 负责未勾项：`recruitment-local-executor §9.2 云端部署`（tasks.md 第 90 行附近）
- 关联：`recruitment-source-connectors §4.5 部署`，简记见同批
  `../recruitment-source-connectors/notes/2026-12-08-sh3-r1-deploy-prep.md`
- 草案目录：`.scratch/change-digest-2026-12-08/drafts/`（前缀 `r1-`）

## 1. 跑过的只读命令与输出片段

> 每条 Bash 均先 `export PATH=/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`。
> 未做任何 git 写 / kubectl 写 / 部署仓与产品源码改动。

### 1.1 集群只读核对（context=cheap, ns=fd-prod）

- `kubectl get apps -n fd-prod` → `No resources found in fd-prod namespace.`
- `kubectl get pods -n fd-prod -l app.kubernetes.io/name=fd-recruitment-mcp` →
  `No resources found in fd-prod namespace.`
- `kubectl get secrets -n fd-prod`（只列名）：无 `fd-recruitment-mcp-env`；已有
  `tcr-pull`、`facet-secrets`、`fd-mcp-env`、`fd-erp-ledger-env`、`fd-text-pg-env`、
  `wire-platform-pg-env` 等。
- `kubectl get apps -n argocd`：14 个 Application（all-services-prod / chatwoot /
  fd-bot / fd-commitment-registry / fd-legal-search-mcp / fd-lex / fd-mcp-prod /
  fd-text-core / fd-wire / law-bench / mattermost / mcp-registry /
  node-debugger-privileged / sub2api），**无** `fd-recruitment-mcp`。
- `kubectl get statefulset,svc -n fd-prod | grep -i pg`：PG 专用实例
  `fd-text-pg`（1/1）、`wire-platform-pg`（1/1）；Service `fd-text-pg:5432`、
  `wire-platform-pg:5432` ClusterIP。未见通用共享主库。
- Secret 键名核对（go-template 只列键、未取值）：`fd-erp-ledger-env` 键
  `ERP_LEDGER_DATABASE_URL`；`fd-mcp-env` 键 `FD_OPEN_DATA_MCP_DATABASE_URL`；
  `wire-platform-pg-env`/`fd-text-pg-env` 仅口令键。**本 note 与草案均未记录任何明文值。**

### 1.2 代码只读复核（仓 `/Users/chengsishi/finddata/fd-recruitment-mcp`）

- Dockerfile：`VOLUME ["/data"]`、`ENV FD_RECRUITMENT_DB=/data/recruitment.db`、
  `EXPOSE 8000`、CMD `fd-recruitment-mcp-serve --transport http --host 0.0.0.0 --port 8000`；
  `COPY fd_recruitment_mcp ./fd_recruitment_mcp`（镜像内不带 `migrations/` 目录）。
- `fd_recruitment_mcp/store.py`
  - `connect()`：104-111 行，`executescript(SCHEMA)` 后 **109 行 `migrations.up(conn)`**，
    SQLite 启动自动幂等补列/回填/建索引。
  - `bridge_connect()`：434-440 行；**437 行读环境变量 `FD_RECRUITMENT_PG_DSN`**，
    配了走 `connect_pg`，否则 440 行回退 `connect(FD_RECRUITMENT_DB)`。
  - `connect_pg()`：429-431 行，仅 `psycopg.connect(dsn)`，**无 SQL migration 调用**；
    430 行懒加载 psycopg。
  - PG claim：401-418 行 `FOR UPDATE SKIP LOCKED`（`%s` 占位）；SQLite 回退
    463-465 行 `BEGIN IMMEDIATE` 串行化。
  - `is_pg()`：424-426 行按模块名判 psycopg。
  - `INTENT_COLS`：226-228 行，含 `preview`、`result`。
- `fd_recruitment_mcp/server.py`
  - `_conn()`：34-35 行，固定 `store.connect(FD_RECRUITMENT_DB)`（SQLite）。
  - `_bridge_conn()`：253-255 行，`store.bridge_connect()`（PG-or-SQLite）。
  - 调用点：create 188、get 197、list 206、cancel 215、confirm 334 均走 `_conn()`；
    claim 366 走 `_bridge_conn()`。⇒ 配 DSN 后写/读裂脑（见 §3）。
  - 设备鉴权 `verify_device_token`：240 行读 `FD_RECRUITMENT_DEVICE_TOKEN_PEPPER`，
    241 行 `FD_RECRUITMENT_DEVICE_TOKEN_HASH`，247 行 `FD_RECRUITMENT_DEVICE_ID`。
  - 路由：376-382 行仅挂 `/health`、`/v1/bridge/pairing-codes`、
    `/v1/bridge/intents/claim`、`/v1/application-intents/{id}/confirm`；
    heartbeat 有 `intents.py:325` 函数但无 HTTP 路由；result 端点未挂（交 executor lane 核）。
- `fd_recruitment_mcp/confirmation.py:138`：`secret_from_env()` 读
  `FD_RECRUITMENT_CONFIRMATION_SECRET`，缺省 `dev-secret-change-me`（仅本地 dev）。
- `pyproject.toml`：dependencies 仅 `pydantic>=2.0`；mcp extra 仅
  `fastmcp>=4.2.4,<5`、`uvicorn>=0.29`；**未声明 psycopg/asyncpg**。
- 迁移 SQL：`migrations/001_application_intent.sql`（up，20 列 + 两个 partial unique
  index）、`001_application_intent.down.sql`（drop table）；bridge 仓副本缺
  `application_intent_device_active` 索引（diff 已核）。
- 既有 values：`fd-infra-deploy/all-services/fd-recruitment-mcp/values.yaml`
  image `sha-PLACEHOLDER`、NodePort 31921、四条 secretKeyRef
  （`MCP_BEARER_TOKEN` / `DATABASE_URL` / `FD_RECRUITMENT_PEPPER` /
  `FD_RECRUITMENT_CONFIRMATION_SECRET`）+ envFrom `fd-recruitment-mcp-env`。
- 参考清单（只读照抄未改）：`fd-infra-deploy/all-services/prod/fd-daas-mcp.yaml`
  Recreate、三探针 tcpSocket、`tcr-pull`、PVC local-path 1Gi、NodePort Service。
- 端口台账：`fd-infra-deploy/PORTS.md:24` 登记 31921 → fd-prod/fd-recruitment-mcp:8000。

## 2. 草案清单（drafts/，r1 前缀）

| 文件 | 用途 |
|---|---|
| `drafts/r1-prod-fd-recruitment-mcp.yaml` | Deployment + Service + PVC + ConfigMap 草案：fd-prod、label `app.kubernetes.io/name=fd-recruitment-mcp`、Recreate、8000/http、NodePort 31921、startup/readiness/liveness tcpSocket、imagePullSecrets tcr-pull、PVC 挂 /data、env 经 secretKeyRef；PG 段注释关闭；yaml 4 文档 safe_load 过。 |
| `drafts/r1-secret-keys.md` | Secret `fd-recruitment-mcp-env` 键清单（Bearer / Pepper / Confirmation HMAC / PG DSN）、可空判定、两处 env 名不一致的两种解法、受控终端创建骨架（无明文）。 |
| `drafts/r1-migration-runbook.md` | SQLite 启动自动 up 链路；PG 手动应用 001 SQL 的 psql 骨架（DSN 环境变量占位）；down 回滚；001 SQL vs store.py schema 落差六条。 |
| `drafts/r1-main-window-checklist.md` | 主窗口命令级顺序清单（出片→tag 替换→Secret→PG 判定→apply→get ready→/health→tools/list 对账），每步负责人与回滚点；§0 给 PG vs SQLite 结论与两分支前提。 |

## 3. 结论

### 3.1 PG vs SQLite（回答 §9.2 关键问题）

**本窗口按「单副本 SQLite + PVC」上线；PG 暂缓，单开 change 跟进。**

- 设计口径是 Postgres：proposal.md:40（Postgres 新表 application_intent、扩展
  application_event）；design.md D2:31-32、D4:64（`FOR UPDATE SKIP LOCKED`）。
- 代码实况不具备开 PG 条件：
  1. 仅 claim 路径有 PG 方言；create/get/list/cancel/confirm 全走 SQLite `_conn()`，
     配 DSN 后写 SQLite / 读 PG **裂脑**（server.py:34-35 vs 253-255,366）。
  2. PG DDL 缺 `preview/result` 列、缺 `intent_audit` 表、events 扩展列无 PG DDL。
  3. psycopg 未入镜像依赖；通用 SQL 未做 PG 方言翻译（`?` 占位 / `INSERT OR IGNORE`）。
  4. 未见可直接承接 recruitment 的共享 PG 库；DSN 来源 TODO(未查)，交 DBA/主窗口。
- SQLite 单副本可接受的前提：replicas=1、Recreate、RWO PVC、不水平扩副本、
  桥执行器全量配对到该 pod；claim 串行化由 `BEGIN IMMEDIATE` 兜底（store.py:465）。
- 既有裁决一致：`../recruitment-source-connectors/notes/2026-12-07-sqlite-production-pg-deferred.md`
  已定「SQLite 即生产，PG 另行开 change」。

### 3.2 env 名不一致（出片前必须消掉）

1. **PG DSN**：代码 `FD_RECRUITMENT_PG_DSN`（store.py:437） vs values/runbook
   `DATABASE_URL`。解法 A：Deployment env 把 secret 键 DATABASE_URL 映射为变量
   FD_RECRUITMENT_PG_DSN（草案 PG 段按 A）；解法 B：改代码读 DATABASE_URL。
   本窗口 SQLite 不启用 DSN，不阻塞起服务；开 PG 前必须二选一。
2. **Pepper**：代码 `FD_RECRUITMENT_DEVICE_TOKEN_PEPPER`（server.py:240） vs
   values `FD_RECRUITMENT_PEPPER`；草案按代码变量名声明、secret 键沿用旧名跨名映射。
3. 附带待核：`FD_RECRUITMENT_DEVICE_TOKEN_HASH/_DEVICE_ID`（server.py:241,247）
   values 未引用，是否仍需要 TODO(未查)。

### 3.3 未勾项分类

- §9.2 云端部署 = **BLOCKED_DEPLOY**。
  - 解除前提（分支 A / SQLite）：镜像出片成功 → tag 替换 → ArgoCD Application 合入 →
    Secret 手工录入 → pod Ready → `/health` 200 → tools/list 六商业工具对账。
  - 解除前提（分支 B / PG）：§3.1 列的代码对齐、DDL 补齐、psycopg 入镜、库与角色
    落位、env 不一致消除、手动 migration，六项全满足后另开 change。
  - 缺什么/谁解：MW 出片与合入；DEP 改 values/Application；OPS 录 Secret 与验收；
    LANE 补 PG 代码对齐；DBA 定 PG 实例/库/角色。
- 未勾 tasks.md 任何行；未直接编辑 tasks.md；证据标注由 lane 负责人统一落盘。

## 4. 遗留 TODO(未查)

- `MCP_BEARER_TOKEN` 是否被 mcp-registry 对本 server 强制校验（仓内代码未读该变量）。
- 设备 token 短路 env（HASH/DEVICE_ID）是否仍被配对流程需要。
- 哪个现有 PG 实例可承接 recruitment 库（容量/网络/备份）；是否已有共享主库。
- PG 侧既有 `application_events` 表结构（扩展列是否已存在）。
- heartbeat / result HTTP 路由挂载点（intents.py 有 heartbeat 函数，server.py 未挂路由）。
- Actions run 47895180071 最终 conclusion 与镜像可拉性（r1 未盯 CI 终态）。

## 5. 反向自证

- 若集群其实已有 recruitment 部署：§1.1 的 get pod/app 应非空；实测两条均
  `No resources found`，已查。
- 若 PG 代码其实已全量对齐：store.py 应有 PG 版 insert/get/list/transition；
  grep `def .*pg` 仅命中 `is_pg/connect_pg/claim_next_pg`（424/429/443），已查。
- 若 connect_pg 其实自动跑迁移：429-431 应有 DDL/executescript；实测仅
  `psycopg.connect(dsn)`，已查。
- 若 env 名两边一致：store.py 与 values.yaml 应同名；实测 DSN/Pepper 两处不一致，
  已逐条核到行。
- 若官方 API 凭据其实被服务端读取：sources.py 应有 `os.environ` 命中；grep
  `fd_recruitment_mcp/*.py` 的 environ/getenv，sources.py 无命中，已查。
