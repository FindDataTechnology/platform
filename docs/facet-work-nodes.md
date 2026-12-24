# facet work 多节点执行面 runbook（三台 WinServer）

> 归属：`facet-work-multi-node`（facet 层，pack 无关）。共享账本、节点身份/心跳、按租约领取与回收都做在 `packages/facet-kernel/src/work*.js` 与 `facet/cli/work-commands.mjs`；Tide、值守 duty、定时任务与任何 pack 只是消费方。
> 核实时间：2026-12-25。

## 1. 拓扑

| 节点 id | 机器 | 公网 IP | Tailscale（100.64.0.0/10） | 备注 |
|---|---|---|---|---|
| `win-xinru2` | Tencent WinServer 2025（4C/4G） | 134.175.147.84 | `100.64.0.19` 直连 | 有 doubao CLI 2.41.1（**未登录**），设了 `FACET_WORK_ACP_SPEC` |
| `win-xinru3` | Tencent WinServer 2025（4C/4G） | 111.230.147.208 | `100.64.0.7` 直连 | 无 doubao CLI（仅 Doubao 桌面端 + Marvis） |
| `win-chengsi` | Tencent WinServer 2025（4C/4G） | 124.220.7.175 | Tailscale 服务在跑但 **Logged out** | 经 Mac 侧 SSH 反向隧道连 PG；C 盘空间紧（~1.2GB free） |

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
| `FACET_WORK_CAPABILITIES` | `windows` | `windows` | `windows` |
| `FACET_WORK_ACP_SPEC` | `{"command":"C:\\Users\\Administrator\\AppData\\Local\\doubao_cli\\app\\current\\doubao.exe","args":["acp","serve","-y"],"harness":"doubao"}` | — | — |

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

## 8. harness 登录（每机各自）

- `win-xinru2`：`C:\Users\Administrator\AppData\Local\doubao_cli\app\current\doubao.exe`（@bytedance/doubao-cli 2.41.1）。`doubao auth status` → exit 4 `login_required`；`doubao login --qr=png` 在约 20s 后输出 `QR_IMAGE=…\qrcode.png` 并阻塞等待「请使用豆包移动端扫码并确认」——**只能本人手机扫码**，二维码会过期。登录成功前，harness 卡会以 `ACP Authentication required: Run doubao login in a terminal and reconnect.` 结算为 `predicate_failed`（这是真实结果，不是假成功）。doubao CLI 输出是 GBK（PowerShell 读 bytes 后按 codepage 936 解码）。
- `win-xinru3` / `win-chengsi`：没有 doubao CLI；Doubao 桌面端与 Marvis（`%LOCALAPPDATA%\Marvis`、`%APPDATA%\marvis`）无 facet harness adapter。要用 harness 需先装 doubao CLI 并登录。
- 登录后验证：`facet work run-now fleet-smoke-3 --space fleet-smoke`（或声明新卡后 `tick --once`）→ `settled: {state:"committed"|…}`，`work ledger --task <id>` 出 run 行。

## 9. 实证记录（2026-12-25，facet 0.5.6 重打包重装后）

1. `facet work nodes --json`（Mac）→ `count:3`，三节点 `online`，`capabilities:["windows"]`，心跳 5–25s 自续（常驻进程，无手动 tick）。
2. `fleet-smoke-1`（requires harness+windows，cadence at 到期）：三台同秒并行 tick → 只 `win-xinru3` `triggers:1`，`settled: not_executed/no_executor`；其余两台 `triggers:[]`。
3. `fleet-smoke-2` / `fleet-smoke-3`：只 `win-xinru2` tick → `triggers:1` → `settled: predicate_failed / executor:"harness"`；PG `fleet.work_records` 四行：evidence（`facts.harness="doubao"`，error `ACP Authentication required…`）、ledger（`fleet-smoke-3:1`, outcome `fail`）、run（`predicate_failed`）、settlement（`one_shot`）。
   —— 节点领取 → doubao ACP 会话启动 → 认证闸 → 证据/台账/结算整链已真机跑通；**唯一缺口是 doubao CLI 未登录**。

## 10. 排障

- SSH `Permission denied` 频繁出现：连续 scp/ssh 太密，等 20–30s 再试。
- `psql` 报 `invalid URI query parameter: "schema"`：psql 不认 `?schema=`，去掉查询串、表名写 `fleet.<table>`。
- Windows 脚本中文输出乱码：脚本头 `[Console]::OutputEncoding=[Text.Encoding]::UTF8`；bash 侧别对含多字节的串用 `cut -c`（会 Illegal byte sequence）。PS1 文件避免写中文（Windows PowerShell 5.1 无 BOM 按 ANSI 读）。
- `facet work nodes` 输出解析失败：加 `--json`。
- 三台 C 盘空间：chengsi-srv 仅 ~1.2GB free，装包前先清 `C:\facet\node056*`、`C:\facet\stage056` 等废弃目录（`C:\fd` 是别人的微信开发者工具，勿删）。