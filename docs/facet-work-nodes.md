# facet work 多节点执行面 runbook（三台 WinServer）

> 归属：`facet-work-multi-node`（facet 层，pack 无关）。共享账本、节点身份/心跳、按租约领取与回收都做在 `packages/facet-kernel/src/work*.js` 与 `facet/cli/work-commands.mjs`；Tide、值守 duty、定时任务与任何 pack 只是消费方。
> 新部署/客户部署请优先使用 FACET 原生 `facet fleet` CLI（`facet fleet init|doctor|status|up|node`，配置 schema `facet-fleet/1`），见 `docs/facet-fleet-cli.md`；下文保留为当前三节点环境的底层细节与排障 runbook。
> 核实时间：2026-12-25（含当日晚 CDP 通道实测，见 §8、§9.1）。

## 1. 拓扑

| 节点 id | 机器 | 公网 IP | Tailscale（100.64.0.0/10） | 备注 |
|---|---|---|---|---|
| `win-xinru2` | Tencent WinServer 2025（4C/4G） | 134.175.147.84 | `100.64.0.19` 直连 | harness = `doubao-cdp`（Doubao 桌面端 CDP 9225 + doubao-cli 0.23.4 + `acp-cdp-bridge.mjs`，见 §8.1） |
| `win-xinru3` | Tencent WinServer 2025（4C/4G） | 111.230.147.208 | `100.64.0.7` 直连 | harness = `doubao-cdp`（同 xinru2；Doubao profile「工作」） |
| `win-chengsi` | Tencent WinServer 2025（4C/4G） | 124.220.7.175 | Tailscale 服务在跑但 **Logged out** | harness = `marvis-cdp`（Marvis 桌面端 CDP 9223 + `agui_bridge.py` 18790 + `acp-marvis-bridge.mjs`，见 §8.2）；经 Mac 侧 SSH 反向隧道连 PG；C 盘空间紧（~1.2GB free） |

共享账本（PG）在 **Mac** 本机 PostgreSQL 17：`100.64.0.2:5432`，role `fleetwork`，库 `facet_work`，schema `fleet`，表 `work_tasks / work_leases / work_records / work_nodes`。连接串只在 `finddata/secrets/facet-work-pg.env`（`FACET_WORK_PG_URL=postgres://fleetwork:<pw>@100.64.0.2:5432/facet_work?schema=fleet`；使用 `set -a; . …/facet-work-pg.env; set +a`）。

## 2. PG 侧配置（Mac，2026-12-25 已做）

- `/opt/homebrew/var/postgresql@17/postgresql.conf`：`listen_addresses = 'localhost,100.64.0.2'`（备份 `*.bak-20261225-fleetwork`）。
- `/opt/homebrew/var/postgresql@17/pg_hba.conf` 追加：`host facet_work fleetwork 100.64.0.0/10 scram-sha-256`（备份同名 `.bak-20261225-fleetwork`）。本机 `127.0.0.1` 的 trust 规则保留（chengsi 隧道命中它）。
- 建 role/库：`CREATE ROLE fleetwork LOGIN PASSWORD '…'; CREATE DATABASE facet_work OWNER fleetwork;`（首连时由 `openPostgres` 建表 + `CREATE SCHEMA IF NOT EXISTS fleet` 并 `SET search_path`）。
- 生效：`/opt/homebrew/bin/brew services restart postgresql@17`。
- 测试库：`facet_work_test`（`FACET_WORK_STORE_TEST_URL=postgres://chengsishi@127.0.0.1:5432/facet_work_test`）。

> 安全边界：`facet_work` 只对 `100.64.0.0/10` + 本机开放，公网不放行；pg-wire 支持 trust/cleartext/MD5/SCRAM-SHA-256。

## 3. 三台 Windows 机上的安装布局

```
C:\facet\node\node.exe             Node 22.24.0
C:\facet\node\facet.cmd             shim → C:\facet\node\node.exe C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist\facet.js %*
C:\facet\pnpm\package\bin\pnpm.cjs  pnpm 10.12.1（tgz 解包，不走 npm）
C:\facet\facet-app\package.json     { dependencies: { "@finddatatechnology/facet": "file:C:/facet/cache/facet-0.5.6.tgz" },
                                      pnpm: { onlyBuiltDependencies: ["better-sqlite3", "esbuild"] } }
C:\facet\facet-app\node_modules     pnpm 安装产物（@finddatatechnology/facet 为符号链接进 .pnpm）
C:\facet\cache\facet-0.5.6.tgz      当前版本包（rebase 后新 bundle 重打包）
C:\facet\work-node.cmd              常驻启动脚本（见 §5）
C:\facet\logs\work-node.log         facet work up 日志（JSON 行）
```

**为什么用 pnpm 而不是 `npm i -g`**：4G 内存机器上 `npm i -g` 反复 OOM（`FATAL ERROR: MarkCompactCollector: young object promotion failed Allocation failed - JavaScript heap out of memory`，exit `-529697949`），还会把旧 0.5.5 的嵌套 `node_modules`（better-sqlite3）清空。

**pnpm 安装时 better-sqlite3 的 gyp 报错是预期**：机器无 Python/VS，`node-gyp` 失败导致 `pnpm install` 整体 exit 1，但包自带 `prebuilds/win32-x64.node`，`require('better-sqlite3')` 实测可用，facet 正常跑。判断安装成功看 `dist/facet.js` 存在 + `facet --version` 输出 `0.5.6`（`installed=0.5.6 has_multer=True has_ws=True`）。

### 升级 facet 版本（Mac 出包 → 三台重装）

```bash
# Mac
cd /Users/chengsishi/finddata/paas-tide-pump-wt
node scripts/build-facet-cli.mjs            # 产出 facet/cli/dist/facet.js（含 dist/pg-wire-worker.js）+ 依赖闸
cd facet/cli && npm pack --pack-destination /tmp   # → finddatatechnology-facet-0.5.6.tgz
# 拷到三台 C:/facet/cache/facet-0.5.6.tgz（scp，太密会被 SSH 拒，隔 20–30s）
# 每台：C:\facet\node\node.exe C:\facet\pnpm\package\bin\pnpm.cjs install --dir C:\facet\facet-app \
#        --registry https://registry.npmmirror.com --reporter=append-only
# 验证：& C:\facet\node\node.exe C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist\facet.js --version
```

## 4. 环境变量（User + Machine 级，三台各自）

| 变量 | win-xinru2 | win-xinru3 | win-chengsi |
|---|---|---|---|
| `FACET_WORK_STORE_URL` | `postgres://fleetwork:<pw>@100.64.0.2:5432/facet_work?schema=fleet`（直连 Mac tailnet） | 同左（直连 100.64.0.2） | `postgres://fleetwork:<pw>@127.0.0.1:15432/facet_work?schema=fleet`（隧道；命中 127.0.0.1 trust） |
| `FACET_WORK_NODE` | `win-xinru2` | `win-xinru3` | `win-chengsi` |
| `FACET_WORK_CAPABILITIES` | `windows,doubao-cdp` | `windows,doubao-cdp` | `windows,marvis-cdp` |
| `FACET_WORK_ACP_SPEC` | `harness:"doubao-cdp"`，`C:\facet\node\node.exe C:\facet\bridges\acp-doubao-cdp-bridge.mjs`（全文见 §8.1） | 同左（`harness:"doubao-cdp"`） | `harness:"marvis-cdp"`，`C:\facet\node\node.exe C:\facet\bridges\acp-marvis-bridge.mjs`（全文见 §8.2） |

- `FACET_WORK_ACP_SPEC` 为什么需要：`server/acp-local-harnesses.js` 的 `resolveEntrypoint` 按 `PATH.split(":")` 切分（Windows 是 `;`）且 INSTALL_PATHS 是 POSIX 路径，catalog 找不到 `doubao.exe`；env spec 可绕过且不改代码。

## 5. 节点常驻（计划任务 `FacetWorkNode`）

`C:\facet\work-node.cmd`（ASCII）：

```bat
@echo off
cd /d C:\facet
:loop
"C:\facet\node\node.exe" "C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist\facet.js" work up --space tide --interval-ms 30000 >> C:\facet\logs\work-node.log 2>&1
ping -n 6 127.0.0.1 >nul
goto loop
```

- 注册（管理员 PowerShell）：`schtasks /create /f /tn FacetWorkNode /tr "C:\facet\work-node.cmd" /sc onstart /ru Administrator /rp <密码> /rl HIGHEST`，随后 `schtasks /run /tn FacetWorkNode`。
- 查看/重启：`Get-ScheduledTask -TaskName FacetWorkNode`（State=Running）、`schtasks /end /tn FacetWorkNode; schtasks /run /tn FacetWorkNode`；日志 `Get-Content C:\facet\logs\work-node.log -Tail 5`（首行 `{"event":"up",...,"node":"win-xinru3",...}`，之后每 30s 一行 `{"event":"tick",...,"ok":true,...}`）。
- 心跳语义：`work up` 每拍先 `heartbeat()` 写 `work_nodes.heartbeat_at`；`staleAfterMs` 默认 `3 × tickTtlMs`（tickTtl 默认 60s → 180s）；`facet work nodes` 派生 `online/stale`。
- 断连行为：PG 不可达时 tick 记 `{"event":"tick","ok":false,"error":{"code":"PG_UNAVAILABLE",…}}` 并继续下一拍（不退出）；恢复后心跳自动续上。

## 6. chengsi-srv 的 PG 通路（临时方案）

`win-chengsi` 的 Tailscale 已 Logged out，不能直连 `100.64.0.2`；当前靠 Mac 上的 SSH 反向隧道：`ssh -N -R 127.0.0.1:15432:127.0.0.1:5432 Administrator@124.220.7.175`。
- 循环重连脚本（本会话工作区）`win/fleet_tunnel_chengsi.sh`，pid 文件 `/tmp/fleet_tunnel_chengsi.pid`，日志 `/tmp/fleet_tunnel_chengsi.log`。**Mac 重启或 SSH 断则失效**，需重跑该脚本。
- 根治：在 chengsi-srv 上重新 `tailscale up`（需用户浏览器授权或 authkey），之后把 `FACET_WORK_STORE_URL` 改成 `@100.64.0.2:5432`、撤掉隧道。
- 临时绕开：`win-chengsi` 上也装 doubao CLI 并登录（见 §8）。

## 7. facet work CLI 速查（facet 0.5.6）

```
facet work <declare|list|show|ledger|nodes|pause|resume|run-now|cancel|tick|up>
  declare --card <path|json> [--now <iso>]    声明一条任务卡（run-card/1）
  list | show <id> | ledger [--task <id>] | nodes [--now]
  pause/resume/cancel/run-now <id>
  tick --once [--now]                         打一拍（到期任务：领取→执行→结算）
  up [--interval-ms N]                        常驻（心跳 + 周期 tick）
common: --root <dir> --space <name> --holder <id> --harness <name> --cwd <abs dir> --json
fleet : --store <postgres://…> --node <node-id> --capabilities <a,b> [--node-stale-ms N]
env   : FACET_WORK_STORE_URL / FACET_WORK_NODE / FACET_WORK_CAPABILITIES / FACET_WORK_TICK_MS
```

卡片示例（`run-card/1`，必填 `schema/id/input.prompt/requires/acceptance/budget/deadline/cadence`）：

```json
{"schema":"run-card/1","id":"fleet-smoke-3","input":{"prompt":"reply with the single word: pong"},
 "requires":{"kinds":["harness"],"capabilities":["windows"]},
 "acceptance":[{"id":"ran","kind":"command-succeeds"}],"budget":{},"deadline":{"seconds_max":90},
 "allowed_harnesses":[],"cadence":{"at":"2026-12-24T21:04:02.627Z"}}
```

Mac 侧读面：`set -a; . finddata/secrets/facet-work-pg.env; set +a; node facet/cli/dist/facet.js work nodes --store "$FACET_WORK_PG_URL" --json`。注意 `work nodes` 不带 `--json` 时输出非 JSON 文本。
共享表在 PG 里可直接查：`psql "postgres://…@100.64.0.2:5432/facet_work" -c "select kind, task_id, left(json::text,300) from fleet.work_records order by seq desc limit 10"`（psql 不认 `?schema=` URL 参数，去掉查询串，表名前缀 `fleet.`）。

## 8. harness 通道（CDP 桥：doubao-cdp / marvis-cdp）

三台都不依赖 ACP 原生 CLI 的登录态。facet work 的 harness 只认 ACP stdio，所以每台放一个本地桥（仓库 `scripts/acp-*.mjs`）把 ACP `session/prompt` 翻成桌面端 CDP 通道，再以 `FACET_WORK_ACP_SPEC.harness` 名路由：卡 `input.harness` 与 `spec.harness` 不一致 → `UNKNOWN_HARNESS`；`requires.capabilities` 为 all-match，节点能力带上 `doubao-cdp` / `marvis-cdp` 即被路由。

### 8.1 doubao-cdp（win-xinru2 / win-xinru3）

- 桌面端：`C:\doubao-cdp.cmd` → `Doubao.exe --remote-debugging-port=9225`，由计划任务 `DoubaoLaunch`（Administrator / Interactive，session 2）拉起；`/json/list` 应有 `doubao://doubao-background/` 与 `doubao://doubao-chat/chat`。**必须交互式计划任务启动**：SSH 里 `Start-Process` 起的 Doubao 会随 SSH 会话退出被杀。重启后首个数分钟「本地电脑」runtime 处于 `UPDATING / INSTALLING_SYSTEM_SKILLS`（`window.neotix.taskMode.runtime.queryRuntimeInfo({env:true})`，用 `C:\facet\cdp-eval.mjs` 查），变 `READY` 前 `sessions create --runtime local` 报 `Doubao local runtime is not ready`。
- 客户端 CLI：`doubao-cli 0.23.4`（Fullstop000/doubao-cli，`/tmp/doubao-cli-0.23.4.tgz` 4.3MB，自带 node_modules），解压到 `C:\facet\doubao-cli-dist\doubao-cli`，入口 `bin\doubao.mjs`。**不要**用 `C:\Users\Administrator\AppData\Local\doubao_cli\app\current\doubao.exe`（@bytedance/doubao-cli 2.41.1，ACP 登录未完成，会 `ACP Authentication required`）。
- 桥：`scripts/acp-cdp-bridge.mjs` → `C:\facet\bridges\acp-doubao-cdp-bridge.mjs`；给了 `TIDE_ACP_CDP_DOUBAO_ENTRY`（JS entry）就用 `process.execPath` 跑它（Windows 上 Node 22 `spawn` `.cmd` 会被 EINVAL 拦），其余协议与 Mac 版一致。
- `FACET_WORK_ACP_SPEC`（Machine + User 两级都要写；`work up` 读 env `FACET_WORK_CAPABILITIES`，改后 `schtasks /end /tn FacetWorkNode` → 杀 `*work up*` node → `schtasks /run /tn FacetWorkNode`）：

```json
{"command":"C:\\facet\\node\\node.exe","args":["C:\\facet\\bridges\\acp-doubao-cdp-bridge.mjs"],"cwd":"C:\\facet\\ws\\fleet","env":{"DOUBAO_CDP_ENDPOINT":"http://127.0.0.1:9225","DOUBAO_DATA_DIR":"C:\\Users\\Administrator\\AppData\\Local\\Doubao\\User Data","DOUBAO_CLI_CONFIG_DIR":"C:\\facet\\doubao-cli-config","TIDE_ACP_CDP_DOUBAO_ENTRY":"C:\\facet\\doubao-cli-dist\\doubao-cli\\bin\\doubao.mjs","TIDE_ACP_CDP_TIMEOUT_SEC":"600"},"harness":"doubao-cdp"}
```

- `DOUBAO_DATA_DIR` 必须指到 `...\Doubao\User Data`（`Local State` 在那儿，否则 `doubao status` 报 ENOENT；`doubao-cli` 0.23.4 的 `status.appPath/installed` 字段在 Windows 上仍硬编码 macOS 路径，不影响 `cdp status` / `sessions create`）。
- 上游限流：Doubao 桌面对话额度紧，短窗口连发会 `710022004 rate limited`，卡结算为 `predicate_failed`（error 原文 `ACP doubao transport failed (rc=1): {... "error": 710022004, "message": "Doubao chat completion failed: 710022004 rate limited"}`）；这是服务端限流，不是桥/CDP 故障。

### 8.2 marvis-cdp（win-chengsi）

- Marvis 桌面端三台本来就带 `--remote-debugging-port=9223`；但只有 **win-chengsi** 装了 `C:\marvis-proxy\tools\agui_bridge.py`（计划任务 `MarvisBridge` → `C:\marvis-proxy\start-bridge.cmd`，env `AGUI_CDP_PORT=9223 AGUI_BRIDGE_PORT=18790 AGUI_MAX_CONC=4 AGUI_TIMEOUT=180`）：经 CDP 9223 在渲染进程调 `window.marvis.getServicePorts()` 拿本机 gateway（10123）token，再走 ws `agent.run`；对外 `GET /health`、`GET /v1/models`（id `marvis-agent`）、`POST /v1/chat/completions`（OpenAI 兼容，支持 stream/non-stream）。`C:\marvis-proxy` 本体（serve.py，8088）不是 CDP 通道。
- 桥：`scripts/acp-marvis-bridge.mjs` → `C:\facet\bridges\acp-marvis-bridge.mjs`；`session/prompt` → `POST $TIDE_ACP_MARVIS_URL/v1/chat/completions`（`model:"marvis-agent"`，非流式），取 `choices[0].message.content` 发 `agent_message_chunk` 再 `end_turn`。env：`TIDE_ACP_MARVIS_URL`、`TIDE_ACP_MARVIS_MODEL`、`TIDE_ACP_MARVIS_TIMEOUT_SEC`、`TIDE_ACP_MARVIS_TRANSPORT`(http|fake)、`TIDE_ACP_MARVIS_FAKE_REPLY`。
- `FACET_WORK_ACP_SPEC`：`{"command":"C:\\facet\\node\\node.exe","args":["C:\\facet\\bridges\\acp-marvis-bridge.mjs"],"cwd":"C:\\facet\\ws\\fleet","env":{"TIDE_ACP_MARVIS_URL":"http://127.0.0.1:18790/v1/chat/completions","TIDE_ACP_MARVIS_MODEL":"marvis-agent","TIDE_ACP_MARVIS_TIMEOUT_SEC":"600"},"harness":"marvis-cdp"}`。
- 要在 xinru2/xinru3 上开 marvis-cdp：从 chengsi 拷 `C:\marvis-proxy\tools\agui_bridge.py` + Python 依赖、建 `MarvisBridge` 任务（`start-bridge.cmd`），再把桥与 spec 部署过去（本轮未做）。

### 8.3 桥探针（不经 facet）

`node C:\facet\cdp-test\bridge-probe.mjs <command> <args...>`（env `PROBE_TEXT` / `PROBE_TMO`）走一遍 ACP initialize → session/new → prompt → 读 `session/update` chunk 与 stopReason；xinru2 实测 chunk `DB-BRIDGE-77` + `end_turn`，chengsi 实测 chunk `MV-BRIDGE-88` + `end_turn`。

## 9. 实证记录（2026-12-25，facet 0.5.6 重打包重装后）

1. `facet work nodes --json`（Mac）→ `count:3`，三节点 `online`，`capabilities:["windows"]`，心跳 5–25s 自续（常驻进程，无手动 tick）。
2. `fleet-smoke-1`（requires harness+windows，cadence at 到期）：三台同秒并行 tick → 只 `win-xinru3` `triggers:1`，`settled: not_executed/no_executor`；其余两台 `triggers:[]`。
3. `fleet-smoke-2` / `fleet-smoke-3`：只 `win-xinru2` tick → `triggers:1` → `settled: predicate_failed / executor:"harness"`；PG `fleet.work_records` 四行：evidence（`facts.harness="doubao"`，error `ACP Authentication required…`）、ledger（`fleet-smoke-3:1`, outcome `fail`）、run（`predicate_failed`）、settlement（`one_shot`）。
   —— 节点领取 → doubao ACP 会话启动 → 认证闸 → 证据/台账/结算整链已真机跑通；**唯一缺口是 doubao CLI 未登录**。

### 9.1 CDP 通道（doubao-cdp / marvis-cdp）

1. 桥直连探针：xinru2 doubao-cdp → chunk `DB-BRIDGE-77` + `end_turn`；chengsi marvis-cdp → chunk `MV-BRIDGE-88` + `end_turn`。
2. `cdp-doubao-1`（win-xinru2，输出含 `DB-FACET-4711`）与 `cdp-marvis-1`（win-chengsi，输出含 `MV-FACET-5823`）同轮 due 21:46:38Z：两机各自 tick 领取并 `committed`。evidence `facts.harness="doubao-cdp"|"marvis-cdp"`、`evidence.stopReason="end_turn"`；acceptance `output-contains` + `command-succeeds` → verdict `pass` → ledger `tool:"harness" outcome:"pass"`。
3. 4 张并发（due 21:49:52Z）：`cdp-doubao-2/3`（`DB-FACET-6202/6203`）被 win-xinru2 同一 tick 连续吃完，`cdp-marvis-2/3`（`MV-FACET-7302/7303`）被 win-chengsi 吃完，4/4 `committed`；轮询可见 21:50:02Z 时 doubao-2 `committed` / doubao-3 `working`，21:50:13Z 时 marvis-2 `committed` / marvis-3 `working` —— doubao-cdp × marvis-cdp 两机真并发。
4. `cdp-doubao-4..7`（due 21:51:43Z，4 张突发）全部 `predicate_failed`，error `ACP doubao transport failed (rc=1): ... 710022004 rate limited`（上游限流，链路本身正常）。
5. `cdp-doubao-8/9`（due 21:54:27Z）由 win-xinru3 在 21:54:49Z tick 同时领取（日志 `triggers:["cdp-doubao-8","cdp-doubao-9"]`，同轮 `settled`），两张同样 `710022004 rate limited` → `predicate_failed`：win-xinru3 的 Doubao CDP 9225 → 本地电脑 runtime → doubao-cli → 桥 → facet 领取/结算整链已打通到模型，仅被上游限流挡在未 `committed`。
6. **win-xinru3 的 `710022004` 定性：账号/额度层面，不是链路问题。** 同一分钟对照：22:00:47Z xinru2 单发桥探针回「可用」；22:01:28Z xinru3 单发仍 `710022004 rate limited`（xinru3 本轮 3 次尝试 21:54:49Z / 22:00:19Z / 22:01:28Z 全错，其中 22:00:19Z 距上次空闲 5.5 分钟）。账号不同：xinru2 用 `Profile 2 / 用户90433498652`（user_id `780027388771867`，cachedSessions 78），xinru3 只有 `Default / 工作`（账号 `用户909354`，user_id `401736126968904`，cachedSessions 22）。`doubao usage --json`（xinru3）：`标准套餐` `monthly_quota` 2,100/2,100 `exhausted:true`（resetsAt `2026-12-27T12:16:52Z`），活动赠送 3,900 用 3,700；xinru2 的 usage 也显示 exhausted 但调用仍可用（`免费体验` 9,342/9,342），说明 usage 读面与放行口径不完全一致，**以实测为准**。要把「三台同一时刻三机全 committed」补上：给 xinru3 换一个有可用额度的 Doubao 账号（或等额度重置）。

## 10. 排障

- SSH `Permission denied` 频繁出现：连续 scp/ssh 太密，等 20–30s 再试。
- `psql` 报 `invalid URI query parameter: "schema"`：psql 不认 `?schema=`，去掉查询串、表名写 `fleet.<table>`。
- Windows 脚本中文输出乱码：脚本头 `[Console]::OutputEncoding=[Text.Encoding]::UTF8`；bash 侧别对含多字节的串用 `cut -c`（会 Illegal byte sequence）。PS1 文件避免写中文（Windows PowerShell 5.1 无 BOM 按 ANSI 读）。
- `facet work nodes` 输出解析失败：加 `--json`。
- 三台 C 盘空间：chengsi-srv 仅 ~1.2GB free，装包前先清 `C:\facet\node056*`、`C:\facet\stage056` 等废弃目录（`C:\fd` 是别人的微信开发者工具，勿删）。
- Doubao 本地电脑 runtime 查状态：`node C:\facet\cdp-eval.mjs 9225 doubao-chat "<expr>"` 轮询 `window.neotix.taskMode.runtime.queryRuntimeInfo({env:true})`（别写 `.chain.queryRuntimeInfo`，会 `ShellError: No such method!`）；`status:"READY"` 前发的会话会报 `local runtime is not ready`。
- `doubao-cli` 0.23.4 在 Windows 上 `status` 报 `Local State` ENOENT → `DOUBAO_DATA_DIR` 指 `C:\Users\Administrator\AppData\Local\Doubao\User Data`。
- `ACP doubao transport failed (rc=1) ... 710022004 rate limited` → 上游账号侧限流/额度（非桥/CDP）：先用 `doubao usage --json`（`--platform doubao`，`--platform work` 在该端点会报 `CDP endpoint ... does not belong to DoubaoWork`）和 `doubao profiles --json` 看该机账号与额度，再换号或等重置；多卡同时到期时 doubao 节点会一把连领多张，测试时错开 due 或单发。
- `work ledger` 行 `latency:0`、`startedAt==endedAt` 是观察到的现状，勿据此判并发；哪台领了哪张看 `work-node.log` 的 `triggers`/`settled`。
- tick 相位（UTC）：xinru2 ≈ :24/:54，xinru3 ≈ :19/:49，chengsi ≈ :08/:38（每 30s 一拍，重启后变化，由日志最新 `at` 反推）；要让某台先领，把 `cadence.at` 设在该台 tick 前 1–2s。

## 11. 项目维度与手机控制面（多机开发，2026-12-25）

目标：一个用户在多台机器登录豆包/Marvis 后，从手机按「项目」控制不同机器上的不同项目。协议做在 facet work 内核（pack 无关），任何 pack 的卡片都能用。

### 11.1 内核约定（`packages/facet-kernel/src/work.js`、`facet/cli/work-commands.mjs`）

- **节点声明项目**：`FACET_WORK_PROJECTS`（或 `--projects`）= JSON 对象 `{projectId: 本机工作区绝对路径}`，如 `{"facet":"C:\\facet\\ws\\facet"}`；畸形 → `INVALID_PROJECTS` fail-closed。同时 `FACET_WORK_ACP_SPEC.harness` 会随心跳上报，节点表 `fleet.work_nodes.json` 里是 `projects: ["facet"]` 与 `harness: "doubao-cdp"`。
- **卡片路由**：`requires` 新增可选 `project`（非空串）与 `node`（钉死节点 id），和 `capabilities` 同一条 `dispatch()` 过滤：只落声明了该项目（且 `verified:"present"`）的节点；`node` 精确匹配节点 id。
- **按项目 cwd**：命中 `requires.project` 的卡片，harness 会话的 `session/new` cwd = 该节点上该项目的工作区目录；`card.input.cwd`（绝对路径）仍最高优先，无 project 时退回 `--cwd`/本地默认。实测 fake ACP 回传 `{"event":"session/new","cwd":"<项目目录>"}`。
- **兼容性**：同一共享空间（`--space tide`）里的所有节点必须跑支持 `requires.project` 的 bundle；旧 bundle 不认识 `project` 字段，会把别人的项目卡当普通卡抢走（见 11.4 首轮现象）。

### 11.2 三台机器当前声明（2026-12-25 06:47 CST 起生效，bundle 均为含 project 路由的 `0.5.6`）

| 节点 | harness | `FACET_WORK_PROJECTS` | 项目目录 |
|---|---|---|---|
| win-xinru2 | doubao-cdp | `{"facet":"C:\\facet\\ws\\facet"}` | `C:\facet\ws\facet` |
| win-chengsi | marvis-cdp | `{"fd-wire":"C:\\facet\\ws\\fd-wire"}` | `C:\facet\ws\fd-wire` |
| win-xinru3 | doubao-cdp | 未声明（升级新 bundle，避免抢项目卡；账号额度耗尽另见 §9.1） | — |

升级做法（三台同）：Mac `node scripts/build-facet-cli.mjs` 产出 `facet/cli/dist/facet.js`（4,634,059 B，v0.5.6）→ scp 到 `C:/facet/cache/facet-0.5.6-projects/facet.js` → 备份并覆盖 `C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist\facet.js`（旧文件留 `.bak-preprojects`）→ `FACET_WORK_PROJECTS` 写 Machine + User 两级 → 重启 `FacetWorkNode`（`schtasks /end`、杀 `*work up*` 的 node、`schtasks /run`）。

### 11.3 手机控制面（`facet/mobile-work-routes.js`，挂在 `facet/index.js`）

身份：与其它 facet 路由同一个 `resolveUser`（登录态/设备配对），无身份一律 401。手机只访问 facet host，不直连任何机器（各机全程 pull PG）。Host 侧 env：`FACET_WORK_STORE_URL=<PG 共享账本>`、`FACET_WORK_SPACE=tide`（与节点 `work up --space tide` 一致）。

| 方法 | 路径 | 作用 |
|---|---|---|
| GET | `/api/facet/mobile/machines` | 各机 node/状态/capabilities/projects/harness/心跳 + currentTask |
| GET | `/api/facet/mobile/projects` | project → 承载机器（含 online 标志）+ 最近 5 条任务 |
| POST | `/api/facet/mobile/work` | `{project, prompt, node?, harness?, title?, timeoutSec?, goal?, role?, profile?}` → 201 `{taskId, node, harness, task, capabilitySet, verificationCalibrations?, profile?}`；`project_unhosted`/`project_node_offline`/`node_unavailable` → 409；`harness_mismatch`/`INVALID_CATALOG`/`PROFILE_*` → 400 |
| GET | `/api/facet/mobile/work?project=&limit=` | 最近任务（默认 20，最大 100） |
| GET | `/api/facet/mobile/work/:taskId` | 任务详情：状态/裁决/output（ledger 最后一条）/runs/ledger |
| POST | `/api/facet/mobile/work/:taskId/cancel` | 取消（→ abandoned） |

派单细节：选项目所在在线节点（`harness` 缺省取该节点心跳上报的 harness），生成 `run-card/1`：`requires:{kinds:["harness"],capabilities:[],project,(node?)}`、`input:{prompt, harness, requestedBy}`、`allowed_harnesses:[harness]`、`acceptance:[{id:"normal-end",kind:"command-succeeds"}]`、`cadence:{at: now+1.5s}`（一次性立即到期，节点下一拍领取）。声明前由 `assembleCapabilitiesForMobileWork` 自动装配 `card.capabilitySet`（`goal` 缺省取 prompt，可选 `role`/`profile`，权限 fail-closed；目录/档案错误 400 且不声明卡），并消费已应用的 verification-system 校准（`card.verificationCalibrations`，`llm-judged` rubric 追加校准块）。

**执行面能力集上下文**：`facet work tick` 的 harness 会话若看到卡带 `capabilitySet`，会在开会话前由 `openWorkHarnessSession` 调 `buildCapabilityContext` 生成聚焦 system prompt：带 digest/目标/岗位/已选能力清单与“只用已装配能力”的执行约束，内联选中 skill 的正文（去 frontmatter，默认预算 32,000 字），不内联未选中的 skill；缺 packs/技能文件/超预算以明确占位说明降级。`claude`/`acp` 走 ACP `systemPrompt`；`doubao` 等忽略 ACP systemPrompt meta 的 harness 由 `createSessionHarnessExecutor` 把同一 prompt 作为 `promptPrefix` 拼在用户 prompt 前。挂载摘要 `capabilityContext` 写入 evidence/facts（不含正文）；无 `capabilitySet` 或 `FACET_WORK_CAPSET_CONTEXT=0` 时提示词与记录保持旧形状。

- **MCP 真实接线**（`facet/cli/work-mcp.mjs`）：选中的 `kind:"mcp"` 能力不再只是清单——按“pack manifest `resolvedEndpoint` → 操作员 `MCP_CONFIG_PATH` / `<cwd>/mcp.json`（`{url,headers?}` 或绝对路径 `{command,args?,env?}`）→ 本地市场目录快照 `market-catalog.json` 的 `configTemplate.url`”解析真实端点；快照中的 `Bearer <your_token>` 占位不原样复制，只附操作员已存 `wgk-` 调用键（`~/.facet/credentials.json`，`FACET_CREDENTIALS_PATH`/`FACET_MCP_KEY` 可覆盖）。解析结果走共享 `mcpRowsForHarness`（claude/acp/codex 发 http 行；doubao 经 `http-mcp-stdio-bridge.mjs` 转 stdio），`resolved` 行进入 `openAcpSession({mcpServers})`，并在 prompt 追加「MCP 接线状态」；无端点/桥不可用/未知 harness 记入 `skipped` 与原因（不猜 URL、不假装已接入）。`capabilityContext.mcpWiring` 写入 evidence/facts，密钥与 Authorization 头不进入 prompt/evidence。
- **验收校准执行面消费**：卡的 `verificationCalibrations`（含手机派单的 `command-succeeds` 卡）由 `buildCapabilityContext` 内联进「验收校准（验证体系已应用）」段落，`doubao` 同样经 `promptPrefix` 收到；`mounted.calibrations` 与内核 `calibrationRef` 一起留痕，确定性验收断言不变。
- **自动应用持久化与对账**（`lib/capability-applied-store.js`）：每次 `apply`/`autoapply` 改动 `packs/*/manifest.json` 或 `capability-profiles/*.yaml` 后，把改动文件完整内容 + sha256 + 修订 ID 存入 `<root>/capability-applied/`（`FACET_CAPABILITY_APPLIED_DIR` 可覆盖）；运行树被同步覆盖后，定时 `facet capability tick`（包括 disabled/throttled 的 tick）先 `reconcile` 回写漂移文件并重读 loop，再执行 autoapply。可选 `FACET_CAPSET_SOURCE_ROOT` 镜像到已有目标文件的源检出（目标不存在则跳过并记录 `source-target-missing`）。手动入口：`facet capability reconcile [--dry-run] [--packs-dir <dir>] [--profiles-dir <dir>]`（dry-run 只报告 `would-restore`，不写盘）。

手机页：`facet/web/public/mobile-work.html`（自包含 H5，无外部依赖）→ 构建/部署后在 facet host 上开 `/mobile-work.html`：机器卡片、项目列表（点「发任务」弹出输入框 + 机器选择）、最近任务、任务详情（输出、裁决、取消、2.5s 轮询）。

Mac 本地验证起法（登录关闭 + 回环监听 = 本机 owner）：

```bash
set -a; . /Users/chengsishi/finddata/secrets/facet-work-pg.env; set +a
PORT=3399 HOST=127.0.0.1 DATA_ROOT=/tmp/facet-mobile-data FACET_WEB_DIST=<含 mobile-work.html 的静态目录> \
  FACET_WORK_STORE_URL="$FACET_WORK_PG_URL" FACET_WORK_SPACE=tide node facet/index.js
# 手机（部署到带登录的 facet host 后）：GET /mobile-work.html
```

### 11.4 真机实证（2026-12-25 06:48–06:49 CST，共享 PG `facet_work`，space=tide）

1. 06:48:15 手机 API 同时发两单（facet → `m-my25kh55-x7d0`、fd-wire → `m-my25kh6p-lrsj`，均 pending）。当时 **win-xinru3 还是旧 bundle**，它不认识 `requires.project`，22:48:19.982Z 的 tick 把两单一起领走 → doubao 账号限流 / `UNKNOWN_HARNESS`（fd-wire 卡写的是 marvis-cdp）→ 两张 `predicate_failed`。教训：共享空间所有节点都要升级到新 bundle（见 11.1 兼容性）。
2. 06:48:50 给 win-xinru3 换新 bundle（不声明 projects）并重启。06:49:16 重新同时发两单：`facet` → `m-my25lrk0-7lz4`（node win-xinru2 / doubao-cdp），`fd-wire` → `m-my25lrm6-zoxq`（node win-chengsi / marvis-cdp）。
3. 节点日志（`C:\facet\logs\work-node.log`）：
   - win-xinru2 tick 22:49:38.876Z：`triggers:[m-my25lrk0-7lz4]`、`settled:[{state:"committed",verdict:"pass"}]`、`skipped:[{taskId:m-my25lrm6-zoxq,reason:"busy"}]`（不是自己的项目）。
   - win-chengsi tick 22:49:43.626Z：`triggers:[m-my25lrm6-zoxq]`、`settled:[{state:"committed",verdict:"pass"}]`。
   - win-xinru3 tick 22:49:30.599Z：`triggers:[]`、`skipped:[两张均 capability_mismatch]`（未声明 projects → 一张也不抢）。
4. 手机 API 读回：`GET /api/facet/mobile/work/m-my25lrk0-7lz4` → `state=committed, verdict=pass, output="MOBILE-FACET-TWO"`；`m-my25lrm6-zoxq` → `state=committed, verdict=pass, output="MOBILE-FDWIRE-TWO"`。两台机器在同一 ~5 秒窗口各自 committed（doubao-cdp 与 marvis-cdp 真并发），`/api/facet/mobile/machines` 同步显示 win-xinru2=online/facet、win-chengsi=online/fd-wire、win-xinru3=online/[]。
5. 单元/集成：`node --test test/facet-work-engine.test.mjs test/facet-work-dispatch-evidence.test.mjs test/facet-work-projects.test.mjs facet/cli/work-commands.test.mjs` → 49/48 pass/0 fail；`node --test scripts/test-facet-mobile-work.mjs scripts/test-facet-mobile-dispatch.test.mjs` 及 `scripts/test-facet-mobile-dispatch.mjs` 31/31 绿；dist bundle 本地 fake ACP 复跑 `session/new cwd=<项目目录>` 通过；`/mobile-work.html` 由 facet host 返回 200（19,343 B）。

### 11.5 真浏览器验收与终态机器名（2026-12-25 07:00–07:10 CST）

- **页面修复**：390×844 手机视口下 `main{display:grid}` 的隐式 auto 列被 `#tasks` 里 nowrap 长标题撑到 589px（`innerWidth=589`）。改为 `main { grid-template-columns: minmax(0,1fr) }` + `section { min-width:0 }` 后 `innerWidth=390 / scrollWidth=390`。
- **终态可读执行机器**：结算会清 `leaseHolder`，之前详情只能显示「等待机器领取」。内核在领取时同时写 `task.lastHolder = holder`（`packages/facet-kernel/src/work.js` 领取段），`facet/mobile-work-routes.js` 的 `viewTask` 输出 `node = leaseHolder ?? lastHolder`；详情页空字段不再渲染成 `null`（`detailLine` 返回 null 被 `body.append` 当文本）。三台 WinServer 因此再升级一次 bundle（4,638,805 B，`C:\facet\cache\facet.js` → dist，备份 `.bak-prelastholder`，重启 `FacetWorkNode`）。
- **验收脚本**：`scripts/browser-check-mobile-work.mjs`（真 Chrome `channel:"chrome"`，390×844 isMobile hasTouch dpr2；真派单→详情轮询到 committed→输出含令牌→显示实际机器名→终态隐藏取消→关闭→最近任务列表→后端复核→pageerror=0）。
  - `FACET_BASE=http://127.0.0.1:3399 node scripts/browser-check-mobile-work.mjs` → `MOBILE_WORK_BROWSER_OK token=PAGE-FACET-MY26AQAV task=m-my26as52-mwdv`（facet → win-xinru2 / doubao-cdp，20 条 PASS）
  - `FACET_BASE=http://127.0.0.1:3399 MOBILE_WORK_PROJECT=fd-wire node scripts/browser-check-mobile-work.mjs` → `MOBILE_WORK_BROWSER_OK token=PAGE-FDWIRE-MY269UL9 task=m-my269wfr-6yvd`（fd-wire → win-chengsi / marvis-cdp）
  - 截图：`/tmp/mobile-work-browser.png`、`/tmp/mobile-work-browser-fdw.png`（总览 `*-overview.png`）
- **Tide 登记**：`product-blueprints/multi-machine-dev-fleet.yaml` 升 v2（O6 + `us-mm-project-routing-mobile`），change `facet-work-projects-mobile`（proposal/tasks/tasks.yaml/spec delta），`node scripts/check-product-blueprint.mjs --strict …` 与 `openspec validate facet-work-projects-mobile --strict` 通过。

## 12. 节点画像与按画像放置（2026-12-30，story `us-wxr-node-placement` / change `node-profile-placement`）

### 12.1 节点画像（heartbeat → `work_nodes.json`）

fleet 节点（`createWorkEngine({node, profile})` / `facet work --node <id> --node-profile '<json>'` / env `FACET_WORK_NODE_PROFILE`）心跳里上报 `profile`，并派生 `labels` 字符串映射一起落在节点记录里（`work_nodes.json`，无需 DDL 迁移）：

```json
{
  "profile": { "cpu": 8, "mem": 16, "disk": 200, "gpu": 1, "os": "linux" },
  "labels":  { "cpu": "8", "mem": "16", "disk": "200", "gpu": "1", "os": "linux" }
}
```

- 字段：`cpu` 逻辑核数、`mem` GiB、`disk` GiB、`gpu` 数量、`os` 平台字符串（小写，`process.platform` 口径如 `linux`/`darwin`/`win32`，可显式写 `windows` 等自定义值）。显式画像必须是 JSON 对象，未知字段/负值/非数值/空 `os` → `INVALID_PROFILE` fail-closed（CLI 坏 JSON → `USAGE`）。
- 不传 `--node-profile` 时自动探测本机 `cpu`/`mem`/`disk`（`os.cpus()` / `totalmem` / `statfsSync`，未知为 `null`）、`os=process.platform`，**`gpu` 保守默认 0**（不编造容量；有 GPU 的机器必须显式声明 `gpu` 数）。
- `facet work nodes --now <iso>` 返回每节点 `profile` 与 `labels`（旧节点记录回落 `profile:null`、`labels:{}`）。

### 12.2 卡片资源诉求（`requires.resources`）

```json
"requires": { "kinds": ["harness"], "capabilities": [], "resources": { "cpu": 4, "mem": 8, "disk": 50, "gpu": 1, "os": "linux" } }
```

- 数值字段（`cpu`/`mem`/`disk`/`gpu`）按 **节点值 ≥ 请求值** 匹配；`os` 精确匹配（大小写不敏感）。
- 键限定为这五个；未知键、负值、非数值、空 `os`、空对象、非对象 → `INVALID_CARD` fail-closed（拼错字段不会静默放开）。
- 节点未上报（`null`）的字段不满足任何对该字段的请求；未声明 `requires.resources` 的卡片形状与调度行为完全不变。
- 放置判定顺序：既有 `dispatch()`（`capabilities`/`project`/`node`，不满足为 `capability_mismatch`）→ 画像匹配。画像不匹配时任务**保持 `pending`（queued）**，不执行、不落 run/ledger/settlement，tick/`run-now` 返回 `{taskId, reason:"no_matching_node", detail:{node, labels, unmatched:[{resource, required, actual}]}}`，例如 `unmatched: [{ resource: "gpu", required: 1, actual: 0 }]`。
- 匹配节点领取并执行后，`run` 事件记录 `node`（节点 id）与 `labels`（画像派生 labels 快照）；本地引擎（无 `node`）的 run 事件不加这两个字段。
- **升级前提**：与 `requires.project` 相同——共享账本（同一 `--space`）内所有节点都要升级到含本能力的 bundle；旧 bundle 不认识 `requires.resources`，仍会照常抢走卡片。

## 13. 旧节点不得越级领取资源卡（2026-12-31，story `us-wxr-node-placement-gate` / change `node-placement-gate`）

§12.2 末尾那条「升级前提」——共享账本里没升级的旧 bundle 节点不认识 `requires.resources`，仍会照常抢走资源卡——在本章补成两层闸：work 内核判据 + 账本（含 postgres 触发器）硬闸；并记录三台 Windows 节点升级画像 bundle 的真机实证。

### 13.1 两层闸

- **JS 层（work 内核）**：`nodePlacementVerdict` 在卡片声明 `requires.resources` 时以**共享账本里的本节点记录**（`store.getNode(nodeId)` 读到的 `work_nodes` 行）为准：行上没有 `profile` → fail-closed 判 `node_profile_missing`；有画像按 `matchNodeResources` 判（不满足 `no_matching_node`）。导出的纯判据 `placementGateForNodeRecord(task, nodeRecord)` 返回 `{ok:false, reason:"node_profile_missing", detail:{node, reason:"node_profile_missing", message:"节点不支持/无画像：共享账本里该节点没有上报节点画像（profile），不能领取声明 requires.resources 的 work", labels:{}, unmatched}}`（`unmatched` 形如 `[{resource:"gpu",required:1,actual:null}]`）。
  - `executeDue` 领取租约被账本闸拒绝（`NODE_PROFILE_MISSING` / `NO_MATCHING_NODE`）不再算 `busy`，而是按放置跳过处理（`skipped:true`，reason `node_profile_missing` / `no_matching_node`，带 `detail`），任务保持 pending。
  - 账本里还没有本节点行（如 `run-now` 在首次心跳前）回落到内存 profile；本地引擎（无 node）行为不变。
- **账本层（work-store 四个后端 `acquireLease` 同一判据）**：`taskLeasePlacementGate(...)` 只对 `kind==="task"` 且该 task 卡声明了 `requires.resources` 的租约生效（普通卡不查）：
  - holder 在 `work_nodes` 没有记录（本地引擎 `kernel-<pid>`）→ 放行；
  - 有记录但无 `profile` → `{ok:false, code:"NODE_PROFILE_MISSING", message:…含「节点不支持/无画像」…, detail:{node, taskId, reason:"node_profile_missing", message, labels:{}, unmatched}}`；
  - 有画像但不满足诉求 → `{ok:false, code:"NO_MATCHING_NODE", …detail.unmatched}`。
  - 旧 bundle 自己的代码根本不认识 `requires.resources`，但它的任务租约要走同一张 `work_leases`，于是在 `acquireLease` 被拒（memory / sqlite / jsonl / postgres 一致）。
- **postgres 库级硬闸（给旧 bundle 自带 SQL 用）**：`work_leases` 上的 `BEFORE INSERT OR UPDATE … WHEN (NEW.kind='task')` 触发器 `work_task_lease_placement_gate`：按 `NEW.key` 在 `work_tasks` 找卡（`id`，串行槽位则匹配 `card.workbench`），卡声明了 `requires.resources` 且 target 在 `work_nodes` 有行但 `profile` 为空 → `RAISE EXCEPTION 'NODE_PROFILE_MISSING: 节点 % 未上报节点画像（节点不支持/无画像），不能领取 requires.resources 资源卡 %'`（ERRCODE P0001）。无 resource 请求 / 无 task 行 / 无 node 行 → 放行。
  - 触发器**懒安装**：`openPostgres` 先 `SELECT 1 FROM pg_trigger WHERE tgname='work_task_lease_placement_gate' AND tgrelid='work_leases'::regclass`，缺失才 `CREATE OR REPLACE FUNCTION …; DROP TRIGGER IF EXISTS …; CREATE TRIGGER …`（每次开 store 都跑 DDL 会在并发开 store 时撞 `tuple concurrently updated`，所以只在缺失时建一次）。

未匹配原因（含「节点不支持/无画像」）出现位置：`tick` / `run-now` 的 `skipped[].detail.message`；账本闸拒绝返回的 `message`；pg 触发器报错文本。

### 13.2 升级三台 Windows 节点（2026-12-31 真机）

bundle：`facet/cli/dist/facet.js` 4,640,090 B，sha256 `58ccb4b10da469279714b516…`（含画像 + 闸，65 个文件整目录）；旧 bundle `a3f21c0127ad4b2429d37d88…`（4,634,608 B）改名保留为包内 `dist.bak-a3f21c01`。

| 节点 | ssh | dist 路径 | 重启方式 | 升级后 pid |
| --- | --- | --- | --- | --- |
| `win-admin` | `Admin@100.64.0.5`（`-i ~/.ssh/windows-admin-control`） | `C:/facet/app/node_modules/@finddatatechnology/facet/dist` | 计划任务 `facetwork`（conhost --headless `C:/facet/root/node-run.cmd` → `start-node.sh`） | 16572 |
| `win-xinru2-acp` | `xinru2-win` | `C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist` | 计划任务 `facetwork-xinru2`（同机旧 cdp 的 `win-xinru2`/`FacetWorkNode` 不碰） | 2008 |
| `win-xinru3` | `xinru3-win`（`-i ~/.ssh/windows-admin-control`） | 同 xinru2 | 计划任务 `facetwork` | 7860 |

升级步骤（每台）：停任务、杀 `facet.js … work up` 的 node 进程 → 旧 `dist` 改名 `dist.bak-a3f21c01` → 新 dist（tar.gz）解包进 `dist` → 校验 `facet.js` sha256 前 24 位 `58ccb4b10da469279714b516` 与 65 个文件 → `Start-ScheduledTask`（`conhost --headless` 启动后等几秒可能先遇到 bash fork 重试，下一轮拉起即稳定；以台账新 pid + 心跳为准）。升级不写 `FACET_WORK_NODE_PROFILE`，三台均自动探测画像（gpu 保守 0）。

### 13.3 真机实证（2026-12-31 03:17–03:26 CST）

1. **三台节点心跳带画像**（共享账本 `facet_work?schema=fleet`，升级后新 pid）：
   - `win-admin` pid 16572 → `profile {"cpu":8,"mem":15,"disk":79,"gpu":0,"os":"win32"}`、`labels {"cpu":"8","mem":"15","disk":"79","gpu":"0","os":"win32"}`；
   - `win-xinru2-acp` pid 2008 → `{"cpu":4,"mem":3,"disk":39,"gpu":0,"os":"win32"}`；
   - `win-xinru3` pid 7860 → 同上（实验期间**临时**在它的 `start-node.cmd` 里加了一行 `set "FACET_WORK_NODE_PROFILE={"cpu":4,"mem":3,"disk":39,"gpu":1,"os":"win32"}"` 并重启成 `gpu:1`、pid 7428；实验完已还原 `start-node.cmd` 并重启回 `gpu:0`、pid 7860）。
2. **gpu>0 的卡只落到显式声明 gpu 的节点**：在 `tide` 空间声明 `us-wxr-node-placement-gate-gpu-20261231`（`requires.resources {"gpu":1}`、capabilities `doubao-acp`、project `facet`、kinds `harness`）：
   - `win-admin` / `win-xinru2-acp` 的 tick 日志里该卡是 `{"taskId":"us-wxr-node-placement-gate-gpu-20261231","reason":"no_matching_node","detail":{"node":"win-admin","labels":{…"gpu":"0"…},"unmatched":[{"resource":"gpu","required":1,"actual":0}]}}`（xinru2-acp 同形，node 换成自己）；
   - `win-xinru3` 在 19:20:12Z 的 tick：`triggers` 含该卡、`settled` 含 `{taskId:"us-wxr-node-placement-gate-gpu-20261231",state:"committed",verdict:"pass",executor:"harness"}`；`work show`：state committed、lastHolder `win-xinru3`、verdict pass（`ran` + `token: output-contains GPU-NODE-OK`）；ledger run 记录 `node:"win-xinru3"`、`labels:{"cpu":"4","mem":"3","disk":"39","gpu":"1","os":"win32"}`，output 里是主机名 `10_1_0_13` 与 `GPU-NODE-OK`。
3. **旧 bundle 节点（账本无画像）真账本被拒**：同机旧 cdp 节点 `win-xinru2`（`fleet node up` pid 2560，升级前启动的旧 bundle，账本记录无 `profile`）在 gpu 卡 `us-wxr-node-placement-gate-legacy-20261231`（capabilities `doubao-cdp` + `resources:{"gpu":1}`，tide 里只有它能过 dispatch）pending 期间，它的 tick 每 30s 都是 `{"event":"tick","trigger":"interval","ok":false,"error":{"code":"TICK_ERROR",…}}`；卡始终 `pending`（leaseHolder null、runs 0、无 run/ledger 记录），取消该卡后它的 tick 立刻恢复 `ok:true`（因果确认）。PG 侧实测 `fleet.work_leases` 上 `work_task_lease_placement_gate` 触发器存在且 `tgenabled=O`（启用）。
4. 复跑判据：`node scripts/test-wanxing-runtime-stories.mjs --story us-wxr-node-placement-gate --scenario A1|A2` 均 `pass`（真跑 `test/facet-work-node-placement-gate.test.mjs` 的 A1/A2 用例，6/6 通过；含 sqlite 后端与 postgres 触发器裸 SQL 拒绝）。
