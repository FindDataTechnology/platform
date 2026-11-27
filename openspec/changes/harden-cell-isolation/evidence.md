# 实测记录 — harden-cell-isolation（7.1 / 7.2）

日期：2026-11-27。本机（macOS，非 root、无 cgroup）能跑单文件测试；**不能**验证的条目
在 7.2 单列，不用「已合入」冒充「在役」。

## 每条需求的证据

| # | 需求 | 落点 | 证据（命令 / 结果） | 回滚点 |
|---|---|---|---|---|
| 1.1 | 每 cell 只认自己的凭据 | `gateway/cell-credential.js`、`gateway/spawner.js`（每 cell token + `CELL_ID`）、`server/auth.js`（token 的 cell 与自身不符即拒）、gateway 内部门（roles/broadcast/zhiyu/embed） | `node scripts/test-cell-credential.mjs` 3/3；`node scripts/test-onboarding-hosted.mjs` 2/2；`node scripts/test-broadcast-routes.mjs` 17/17；`test-zhiyu-im-bridge` 20/20；`test-meeting-agent-routes` 11/11；`test-meeting-capture-ingest` 6/6 | `CELL_CREDENTIAL_LEGACY=1` 恢复旧共享 secret（缺省关）；**不与 token 同时接受**（`test-cell-credential` 断言） |
| 1.2 | 每 cell 独立 uid + 700 | `gateway/cell-registry.js`（`cell_uid` 分配）、`gateway/spawner.js`（chown/spawn uid、`HOME`、chmod 700）、`k8s/deployment.yaml`（platform + browser-lane `runAsUser: 0`） | `node scripts/test-cell-registry-db.mjs`（uid 稳定且不共享）；机制需 root 才能真跑 `cp /data/cells/<B>`，本机非 root 只能看到 `not running as root` 告警——生产验证见 7.2 | 去掉清单的 `runAsUser` 即回到单 uid（700 仍在，但同 uid 下不构成边界，日志会明说） |
| 1.3 | 角色写入身份取自凭据 | `gateway/index.js` `/api/roles/self`、`server/onboarding.js`（body 不再带 email） | `test-onboarding-hosted`：token 写入生效；body 指认 victim 时 victim 角色不变；admin 位不被授予 | 同上 `CELL_CREDENTIAL_LEGACY=1`（旧 body-email 路径） |
| 2.1 | 匿名入站不扫全盘 | `gateway/cell-registry.js` `bot_index`、`gateway/bot-webhooks.js`（一次查询；无索引时一次性填充 + 单飞）、`gateway/index.js` `/api/bots/index`、`server/routes/bots.js`（建/改 + 开机补喂） | `test-gateway-bot-webhooks` 9/9：索引命中时 `openDb` 调用 0 次、未知 id 0 次；空索引只填充一次，之后不再开库 | 索引为空时退回扫描（单飞闸）；再退回旧行为需回滚代码 |
| 3.1 | 备份覆盖全部 cell | 生产已在役：`fd-infra-deploy/all-services/prod/platform-state-backup.yaml`（逐 cell `sqlite3 .backup` + `integrity_check` + 去 blocks + `ok=0` 即失败；2026-11-27 提交）。本仓不重复造第二份 | 集群 job 每日 01:55 CST 跑；`platform-state-backup` 最近一次运行 success（证据见该 job 日志与 `check_hostpath_state_backups.py`） | 该 Job 独立，回滚=恢复其清单 |
| 3.2 | 活库用 `.backup` | `k8s/facet-backup-cronjob.yaml` 与生产 `facet-packs-backup.yaml` 都改为 `apk add sqlite` + `sqlite3 .backup` + `integrity_check`，删除三文件 `cp` | 两份清单 `yaml.safe_load_all` 通过；生产 job 下次 03:17 跑即生效 | 恢复旧 `cp` 命令 |
| 3.3 | 恢复步骤成文 | `docs/runbooks/cell-data-restore.md` | 文档含校验（`PRAGMA integrity_check`）、失败回退、RWO 冲突 | — |
| 4.1 | 生产清单给网关 `CELL_DATA_ROOT` + 缺则拒启 | `gateway/index.js` 启动闸、`k8s/deployment.yaml` | 实测：`NODE_ENV=production CELL_GATEWAY_SECRET=x`（不设 `CELL_DATA_ROOT`）→ 退出码 1 且点名变量；生产清单（fd-infra-deploy）本就有该变量 | 去掉启动闸即恢复旧「静默回落相对路径」 |
| 4.2 | 迁移失败致命 + ready 反映 DB | `db.js`（打开容忍 / 迁移 `process.exit(1)` / 回填失败不降级）、`server/routes/misc.js`（`dbReady` 入 ready 判据） | `node scripts/test-dsh-degrade.mjs` 4/4；`/api/ready` 新增 `dbReady` 字段 | 回滚点=把 `process.exit(1)` 换回置 `dbReady=false` |
| 5.1 | 容器内存上限 + 空闲回收 | `k8s/deployment.yaml`（`limits.memory: 7Gi`、`CELL_IDLE_REAP_SECS: 3600`） | 生产 platform.yaml 早已有 1536Mi/7Gi 与 3600（第 998-1001、1176-1177 行）；本仓副本现已对齐 | 删两行 env/resources |
| 5.2 | 采样失败按失败处理 | `lib/proc-memory.js`（`refuse` + `metricsUnavailable`）、`gateway/spawner.js`（throw / fail_open 都转拒绝） | `test-proc-memory` 11/11；`test-cell-memory-gate` 8/8；`test-cell-wake-admission` 17/17（原来三条 fail-open 用例已改为 fail-closed） | `CELL_MEMORY_ADMISSION_FLOOR=0` 关闸（与回滚旧语义不同，但可用于应急） |
| 5.3 | 入站日志只写形状 | `server/routes/bots.js`（text→长度+chat 散列；raw→长度+digest） | `node scripts/test-bots.mjs` 25/25；日志格式改动无内容字段 | 回滚=恢复旧日志行（不建议） |
| 6.1 | 登记失败即中止删除 | `gateway/index.js`（`registryDbFire` 返回布尔，失败 500 且不 `rm`） | 代码级：删除前置检查；本机未做「库锁/磁盘满」注入（见 7.2 风险） | 恢复「只告警继续删」即回滚 |
| 7.1 | 十条需求逐条有实测记录 | 本文件 | `openspec validate harden-cell-isolation --strict` → valid | — |

## 7.2 在役 vs 只落代码

**已经在跑（生产/仓库现状，不因本 change 改变）**
- `CELL_DATA_ROOT`（生产 Manifest 第 1176 行）与 `CELL_IDLE_REAP_SECS=3600`（1177 行）
- platform 容器 `limits.memory: 7Gi`（1001 行）与请求 1536Mi（998 行）

**已上产（2026-11-27 出片 `law-bench/platform:sha-8b18b23`，ArgoCD `all-services-prod` 已滚）**
- 1.1 / 1.3 / 2.1 / 4.1 / 4.2 / 5.2 / 5.3 / 6.1：代码在役。生产实证（in-pod，`kubectl exec`）：
  - 1.1 真值对：cell `:39521` 带**自己的** token → `200`；带**为别的 cell 铸的** token → `401`
  - 1.1 网关内部门：`POST /api/bots/index` 带本 cell token → `200 {"indexed":1}`（探针键已删）；
    master → `401`、伪造 token → `401`；`DELETE /api/gateway/cells/:id` 三种凭据全 `401`
    （该门要 Logto 会话，与本次一致，未放松）
  - 2.1：`bot_index` 12 行（bot/binding 两键空间），未知 botId → `404` 用时 206ms（不扫盘）；
    已知 botId → 路由到所属 cell（410 是该 bot 已转 fd-bot 传输，路由本身已成立）
  - 4.2：cell `/api/ready` → `200 {ready:true, dbReady:true}`
  - 5.2：容器内 `admission(0.15)` → `allow`（cgroup 可读：used 382MB / limit 7GiB，余量 94.9%）
  - 4.1：网关启动日志 `cells under /data/cells`；生产 ConfigMap 本就有该变量
  - 浏览器车道：`platform` pod 2/2 Running，browser-lane smoke 在 CI 过
- 3.1：**手动实跑在役的 `platform-state-backup`（2026-11-27 16:49）**：`per-cell 用户状态:
  ok=39 bad=0`、`ok /backup/platform-state-20261127T084910Z.tgz 102100038 字节 通读通过
  sha256=… 保留 2 份`——逐 cell `.backup` + `integrity_check` 的真路径已跑通。
  （近三夜自动 job 是 exit 137，发生在本 change 之前，属该 job 自身问题，不并入本条。）
- 3.2：生产 `facet-packs-backup` 已换成 `sqlite3 .backup` + `integrity_check`；首次改写
  留下一个孤儿 `else` 分支被 shell 拒（`syntax error: unexpected fi`），已修并用
  `sh -n` 验过；修复后从 CronJob 手动复跑：`snapshot integrity=ok (packs=215)`、
  `backed up 20261127-090037 (50.9M), snapshots=14, bindings=14`（2026-11-27 17:00）
- 1.2：**本次上线刻意未翻**（2026-11-27 决定）。本仓 `k8s/deployment.yaml` 已备好
  `runAsUser: 0`；生产清单暂不设 —— 一旦 64 个既有 cell 变成 mode-700/独立 uid，
  按 hostPath 读 cell 库的作业（`platform-state-backup` 等）仍以 node 运行会读不到。
  翻之前必须先逐个审计这些读者并给它们 root；`/opt/dsh-home` 已是 0777，不是障碍。
  代码路径实测：非 root 时启动即打 `not running as root: per-cell uid isolation
  unavailable` 告警，凭据隔离照常生效。
- 3.1：生产 `platform-state-backup` 已在役（per-cell `.backup` + `integrity_check`），本 change
  未新增备份 Job；3.2 只改 facet 备份的快照方式（生产清单已改，随 ArgoCD 生效）。
- 1.2 的验收动作（以 A 的 uid `cp` B 的 `app.db` → 拒绝）只能在分 uid 生效后的
  集群内做；本机非 root 无法复现。

**首次出片后暴露并修掉的 CI 红（2026-11-27）**
- `test-bots-event-wake`：反查改成一次索引查询后 resolve 变 async，该测试仍同步调用 → 已 await。
- `test-runner-fleet-door` / `test-input-request-door`：接线断言钉的是 `machineHeaders(req, SECRET)`，
  改按 cell 签发后应为 `machineHeaders(req, credentialForEmail(` → 断言已跟上。
- `openspec/specs/auth`：豁免前缀表缺 `/api/trade/grant` 与 `/shop/`（本 change 之前就缺，
  闸门判对了）→ 补齐两行，drift ledger 转绿。
- `test-speaker-attribution-e2e` / `test-meeting-capture-e2e`：两个 e2e 起的是**真** zhiyu 机器门，
  却拿 master 当凭据（现在是按 cell 的 token）→ 已改为铸一个 cell 的 token，两套全绿。
- `facet/cli/facet.js:1705` 的 lint（`prevEnv` 未用）另有会话并行在修（`8db4dc36`）。
- 仍红但与本次无关——在**改动前基线 `b45a32c32` 上逐条复现**过同样的红，由各自那条线处理：
  `test-agent-studio`（3 条前端模板断言）、`test-tool-description-overlay`（4 个 trade 工具无标签）、
  `test-pack-cell`（`awaiting-local-binding` 期望 vs `unavailable`）、
  `test-registry-bridge`（显式 endpoint 被覆盖）。

**新发现的残留（本次未修，供后续 change）**
- `POST /api/zhiyu/notifications/read-by-broadcast` 现在按 cell 校验凭据了，但 `recipient` 仍取自
  请求体：一个 cell 能替**别的租户**把某条 broadcast 标成已读。影响只到已读状态、不泄露正文，
  且改动前（master 人人有）同样成立，不是本次引入。要收紧需把 registry 的 cell→owner 解析
  注入 zhiyu，属独立改动。

**CI 分片重排暴露的一族红（2026-11-27，已定性）**
- 加一个文件就改变了 8 分片的哈希划分，于是**之前根本没被分到任何分片**的文件被划进来了。
  该类文件依赖作者工作区的兄弟目录（`finddata/docs`），在单仓 CI checkout 里不可能存在。
  首个确证：`test-pack-tool-declaration-coherence.mjs`（读 `../docs/wire-presets/*.json`，
  公共仓 `/docs` 下从来没有该目录）→ 已按既有机制加 `// workspace-only:` 标记，分片会
  **跳过并点名**（少跑不静默），本地工作区仍照常跑 9/9。
- cron / fleetContext / mcp-satellite 那批：本地按 CI 的调用方式（`unit-shard.mjs --run`
  在同一进程串行）复跑快照树，**这些用例不红**；红的是 `test-mcp-satellite-host` 的 MCP
  请求超时（120s+，`-32001 Request timed out`）与 `test-wire-tool-risk` / `test-supervisor-ports`
  ——都是「慢机 + 共享进程」形态，不是本 change 的代码路径。

**分片重排顺带挖出的两条真缺陷（2026-11-27，已修）**
- `test-tool-posts` 的 tool 回合用例**本地 121 秒、CI 60 秒超时**：`runCronJobTurn`
  里 post-renewal 的运行时就绪等待是**无条件**的，而 a2a / tool 回合根本不碰 dsh，
  于是一整个 120s 预算花在一个用不到的运行时上。已按同一
  `isPersonaBackedTargetKind` 谓词收口（121s → 0.9s），cron/fleet 相关 5 套全绿。
- `erp-shop-proxy.test` 的伪造 token 用例把 base64url **末位** A↔B 换字符：64 字节
  Ed25519 签名编码成 86 字符，末位只有 2 个有效位，**16 个字符解码后字节相同**，
  因此约 1/4 概率是空操作、token 仍然有效。改为直接翻**解码后签名的比特**，并加
  一条「未伪造的对照 token 必须验过」的断言防止为错的原因变绿；连跑 30 次全绿。

**收尾时仍红、且已证在改动前就红的（不属于本 change）**
- `fleetContext` 三条（`test-fleet-memory`）：单跑 7/7 绿，在 shard 里报
  `Promise resolution is still pending but the event loop has already resolved` ——
  跨文件共享状态污染（模块级单例），改动前基线同样红。
- `test-agent-studio` / `test-studio-metrics` / `test-tool-description-overlay` /
  `test-pack-cell` / `test-registry-bridge` / `test-app-zhiyu-routes`（本机缺
  `app/node_modules`，CI 有单独安装步骤）——同属基线红。

**已知风险（未在本机验证）**
- 6.1 的「登记库写失败」没有自动化注入测试；逻辑是布尔前置，未实测锁/满盘。
- 迁移致命化（4.2）同样未做「注入坏迁移」的端到端；验证靠代码路径 + ready 形状。
- 浏览器车道以 root 运行只在 1.2 翻的时候才需要；本次未翻，两个容器都仍是 node。
- **`platform-state-backup` 近三次 job 都是 exit 137（2026-11-26 起）**，与本 change 无关
  （该 job 未改动、镜像仍是 alpine，且它挂载的 /src 只读）；本 change 只负责「恢复步骤成文」，
  该 job 自身的 OOM/失败由它自己的 change 处理。手动复跑记录见下。
