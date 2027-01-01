# live-stage · Windows 节点常驻值守（fleet node）

> 目标：Windows laptop（节点 `win-admin`）开机即常驻，不进 ssh 也能自愈 live-stage 五件套；
> 值守状态进 FACET 共享 work 账本（PG `fleet.work_tasks`），不是本机自说自话。

## 组成

| 文件 | 作用 |
| --- | --- |
| `ops/live-stage-watch-tool.mjs` | 本机 JSON-RPC `tools/call` 端点（`127.0.0.1:8791`），工具 `live_stage_watch`：探针五件套 → 缺谁 `schtasks /Run fd-live-*` 拉起谁 → 附 `doctor.mjs` 输出 |
| `work-cards/live-stage-watch.card.json` | 值守卡（`run-card/1`，id `live-stage-watch`，每 10 分钟，`requires.kinds=["tool"]` + `capabilities=["live-stage-watch"]` + `node="win-admin"`） |
| `ops/facet-fleet-node.cmd` | 计划任务 `FacetWorkNode` 的入口：设 `FACET_WORK_TOOL_*` 环境变量 → `facet fleet node up --config C:\facet\fleet.json` |
| `ops/facet-fleet-node.example.json` | `C:\facet\fleet.json` 样例（node 段：space=`live-stage`、capabilities=`windows,live-stage-watch`；**真实 workUrl 带口令，不提交**） |

## Windows 上的落点

- `C:\facet\fleet.json`（node 段，见 example）
- `D:\live-stage\ops\live-stage-watch-tool.mjs`（与仓库 `live-stage/ops/` 同构；`ROOT` 默认取脚本目录的 `..` = `D:\live-stage`）
- `C:\facet\fleet-node.cmd`
- 计划任务（AtLogon，Interactive/chengsi，MultipleInstances=IgnoreNew，无超时）：
  - `FacetLiveStageWatchTool` → `node D:\live-stage\ops\live-stage-watch-tool.mjs`
  - `FacetWorkNode` → `cmd /c C:\facet\fleet-node.cmd`（批处理里 `:loop` 守着 node：进程挂了 5 秒后自动拉起，
    实测 kill 后 ~10s 新 pid 回来、心跳续上。任务设置里的 RestartCount/RestartInterval 也填了 999/1min，
    但实测 Task Scheduler 没在 1 分钟内拉起失败任务，所以自愈以 cmd 循环为准）
- 四个 live-stage 服务必须由计划任务 `fd-live-*` 拉起（交互会话、brain 才有声音）；2027-01-01 把之前 ssh 留在会话 0 的
  server/board/fetcher 清掉换成任务拉起，否则会话 1 的值守探针看不到它们的 CommandLine。
- 日志：`C:\facet\logs\fleet-node.log`、`D:\live-stage\out\watch-tool.log`

## 为什么 space 是 `live-stage` 而不是 `tide`

work 引擎对「placement 通过但没有任何 executor 能匹配」的卡会当场 `settleNotExecuted(no_executor)`；
`tide` 里大批 pending 卡（`kinds:["harness"]`、`capabilities:[]`）会被一个裸节点误杀成 `not_executed`。
所以无 ACP harness 的节点先只服务 `live-stage` 这条独立 lane；以后给节点配好 harness 再决定是否并回 `tide`。

## 防跨会话误判（2027-01-01 踩过的坑）

计划任务跑在会话 1，ssh 跑在会话 0。会话 1 里的 `Get-CimInstance Win32_Process` 看到的会话 0 进程
`CommandLine` 是空串 → 按 cmdline 匹配会「谎报缺失」并乱重启。因此 `live_stage_watch` 的健康判定只用
**同会话无关**的探针：

- server：`GET http://127.0.0.1:8787/stage.html`
- board：`GET http://127.0.0.1:8788/api/state`
- brain / fetcher：计划任务 `fd-live-brain` / `fd-live-fetcher` 的 State=Running（任务带起即交互会话，声音才出得来）
- OBS：进程存在（只记录，不算失败）

拉起一律走 `schtasks /Run /TN fd-live-*`，保证进程都由任务拉起、落在交互会话里。
`doctor.mjs` 的输出只作参考证据（它会因大模型网关 503 判 global 不绿，那不是值守该判失败的条件）。

## 验收口径

值守卡 acceptance：`command-succeeds` + `output-contains: 全部正常`。
工具只在探针（重试 3 次后）确认 server/board/brain/fetcher 全在时才输出「五件套全部正常」这句并 `isError:false`。

## 手工检查

```powershell
# 节点在账本里的心跳（Mac 上）
psql "$FACET_WORK_PG_URL" -c "select node_id, heartbeat_at, json from fleet.work_nodes where node_id='win-admin'"
# 值守卡执行历史
psql "$FACET_WORK_PG_URL" -c "select state, json from fleet.work_tasks where id='live-stage-watch'"
# 节点侧配置自检
node C:\facet\facet-app\node_modules\@finddatatechnology\facet\dist\facet.js fleet doctor --role node --config C:\facet\fleet.json --json
```
