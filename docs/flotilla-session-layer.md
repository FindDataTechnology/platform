# Flotilla 会话层（多设备 / 跨主机 resume）

> 归属 change：`openspec/changes/flotilla-multi-device-session-layer/`
> 代码：`agent-runner/flotilla/`（`store.mjs` / `lease-binding.mjs` / `adapter.mjs` / `lease-events.mjs` / `index.mjs`）
> 状态基准：2026-12-10。本机验证项与真机待验项分开列在第 7 节，**未跑过的真机项不写成已通过**。

## 1. 它解决什么

acpx 把会话存在 `~/.acpx`（机器 + 用户本地）。tide 实施岗的 ACP 对话一旦换了主机就找不回来：租约被接管后，新主机只能重开一段新对话，之前的事件流、偏好、agent 侧 session id 全丢。

flotilla 把会话身份从「机器 + 工作目录」改为「租户 + 任务地址」：

```
(tenant_id, cell_id, task_address)
task_address = driver|source|run_id|turn_id   # lib/turn-claim.js 的四段地址
```

`cwd`、`agent_command` 只作为记录里的元数据，**永远不作为查找键**——按 cwd 猜键就是让一个任务 resume 到另一个任务的对话。

## 2. 三层结构

| 层 | 文件 | 职责 |
|---|---|---|
| 存储 | `store.mjs` | `getSession` / `upsertSession` / `deleteSession` / `listSessions` / `exportSession` / `importSession`。memory（测试）、SQLite（开发 / 单 cell 卷）、PostgreSQL（生产）同一组操作；租约版本栅栏由数据库的条件 upsert 仲裁 |
| 租约绑定 | `lease-binding.mjs` | 把租约事实映射成会话状态：bound→`active`、heartbeat→`active`、expired→`interrupted`、taken_over→`resumed`、closed→`closed`。过期只改状态，保留 `acpSessionId` / `acpxRecordId` / 事件日志指针；接管必须带更大的 leaseVersion，否则返回 `stale_owner` |
| 适配器 | `adapter.mjs` | 唯一接触 acpx 的地方：`createSession` / `sendPrompt` / `cancel` / `setMode` / `setConfig` / `probe` / `subscribeEvents`，外加 `resume`。agent/runtime 不支持 resume 时抛 `SessionResumeRequiredError`，绝不静默新开一段对话 |

`index.mjs` 是对外编排面：`createFlotilla()`、worker 池每回合调用的 `createTurnSessionBinder()`（fail-open：会话层坏了不能弄挂一轮本来能跑完的回合）、`flotillaConfigFromEnv()`、`openFlotillaStore()`、`createSessionJournal()`（把 acp.js 原先写在 cwd 的 `.facet-acp-sessions.json` 映射搬进 store，换主机仍读得到）。

### 2.1 一次回合的写入顺序

1. worker 拿到 claim（`claimId` + `attempt`）→ `createTurnSessionBinder.begin(task)`
2. `openTurn` 用任务卡的四段地址 + 部署身份算 key；写入 `active` 记录（事件日志指针在出生时就定，名字只由 flotilla session id 派生）
3. 回合执行；`settle()` 按结果写 heartbeat / interrupted / closed
4. `flotillaEvidence()` 把 `sessionId`、`acpSessionId`、`leaseId`、`leaseVersion`、`eventLogPointer` 交给回合证据——没有真会话就没有这些字段，不编造

### 2.2 租约事件订阅（任务 3.4）

现有事件面有两个，都不是 EventEmitter：

- `lib/turn-claim-store.js` 的 `sweep()` 通过 `emit({kind:"lease.expired", turn_ref, source, run_id, turn_id, ...})` 发事件；
- `server.js` 把同一对象用 `ctx.broadcast({type:"fleet_claim", ...ev})` 推给前端。

`lease-events.mjs` 同时接受三种接法：

```js
const listener = createLeaseEventListener({ lease, tenantId, cellId });
listener.asEmit()        // 直接作为 createTurnClaimStore({ emit }) 的回调
listener.subscribe(bus)  // bus.on(name, fn) / bus.addListener / bus.onAny；返回退订函数
await listener.handle(ev) // 单条事件，结构化返回，测试与 CLI 用
```

事件名别名（`lease.expired` / `claim.expired`、`lease.taken_over` / `lease.takeover`、`task.claimed`→bound 等）在 `LEASE_EVENT_NAMES` 里声明；不认识的事件返回 `unsupported_lease_event`，不猜状态。身份推导与 `sessionIdentityFor` 同一优先级（显式 → 环境变量 → `source` 里的 carrier → `local`），所以 turn-claim store 只带 `source` + `turn_ref` 的事件也能落到 worker 打开的那一行。

> 生产接线点：`server.js` 的 `ctx.turnClaims`（`createTurnClaimStore({ emit })`）与 `ctx.broadcast`。默认 `FLOTILLA_ENABLED=0` 时不接，保证旧车道字节不变；接线上线随 9.3 切流一起做。

## 3. acpx 版本 pin 策略

- **精确版本，永不浮动**：`agent-runner/flotilla/flotilla-manifest.json` 的 `acpx.version = "0.23.0"`，`specifier = "acpx@0.23.0"`，`pinPolicy = "exact"`。`validateFlotillaManifest` 拒绝 `^`、`~`、`latest`、`0.23.x`、`*`。
- **两处同值**：同一版本还写在 change 的 `.openspec.yaml`（`x-acpx_version: "0.23.0"`）。contract ㉒ 与 `npm run acpx:upgrade-check` 都断言两处相等；只改一处是红门。
- **runtime 启动校验**：`openAcpxRuntime()` 读已安装的 `acpx/package.json`，与 pin 不等就抛 `FLOTILLA_ACPX_VERSION_MISMATCH`；没装则提示 `add it to package.json + lock`。
- **升级步骤**（顺序不可换）：

```bash
# 1) 真机跑 conformance（需要已安装 acpx@<新 pin> 与真实 agent host）
pnpm --filter acpx run conformance:run
# 2) 跑本仓门：pin 两处相等 + contracts 全绿；conformance 只输出“需真机”提示，绝不代跑
npm run acpx:upgrade-check
# 3) 同一个 commit 改两处 pin + 记录 conformance 版本与产物路径
```

`scripts/acpx-upgrade-check.mjs` 的 JSON 输出里 `conformance` 永远是 `{status:"requires-real-machine", run:false, command, note}`；想让它变绿只能去真机跑 4.3，脚本本身不提供“假装跑过”的开关。

## 4. Doubao profile 注册

doubao 不在 acpx 的 33 个内建 `AGENT_DEFINITIONS` 里，走 `--agent '<argv>'` 逃生口。声明在 manifest 的 `extensions.doubao`：

```json
{
  "argv": ["doubao", "acp", "serve"],
  "credentialEnv": ["ACPX_AUTH_ANTHROPIC"],
  "verified": null
}
```

- 启动时 `resolveProfile(manifest, "doubao")` 得到 argv；`profileArgvString()` 生成 `doubao acp serve`。
- **凭据只走声明的 `ACPX_AUTH_*` 子集**：`credentialEnvFor()` 只把 `ACPX_AUTH_ANTHROPIC` 注入子进程，不透传 runner 的整个环境；manifest 校验拒绝把 `ANTHROPIC_API_KEY` 这类通用键写进 `credentialEnv`。
- doubao CLI 要求 `initialize` 带非空 `clientInfo.name`；acpx 侧由 `-s <name>` 提供。
- `verified` 在真机枪跑通前保持 `null`——这是目录里 `execute` 面仍显示未验证的原因。

## 5. 真机枪（任务 5.2）

真机前置：装了 `@bytedance/doubao-cli`，且持有 `ACPX_AUTH_ANTHROPIC` BYOK key。

```bash
node scripts/flotilla-doubao-real-gun.mjs \
  --agent 'doubao acp serve' -s test-task --timeout 60 \
  "读取 CPI_YOY @ 2024-02-01"
```

四步各自打印一行，任一步失败即非零退出：

1. `1-acpx-runtime`：acpx 启动 doubao 进程（argv 与 manifest 一致）
2. `2-acp-handshake`：initialize → session/new 成功
3. `3-real-turn`：assistant 文本非空，且 CPI 问题按 `direct=` / `turn=` 双读数可对拍
4. `4-exit`：exit 0 + 机器可读证据行

没有真机时用安全模式验证脚本本身：

```bash
node scripts/flotilla-doubao-real-gun.mjs --print-plan -s test-task "读取 CPI_YOY @ 2024-02-01"
```

`--print-plan` 只打印将要启动的 argv 与身份，不接触网络、不声称握手成功。

## 6. 回滚开关 `FLOTILLA_ENABLED`

| 值 | 行为 |
|---|---|
| 未设置 / `0` / `false` / `off` / `no` | 旧车道：`agent-runner/harness/acp.js` 原样跑。默认值，切流前生产就是这个 |
| `1` / `true` / `on` / `yes` | flotilla 车道：回合绑定会话记录，租约事件驱动四态 |
| 其它字符串 | 启动期配置错误：`FLOTILLA_ENABLED_INVALID`。worker 池把它记成 `laneError` 并退回 legacy，**不会**因为一个拼写错误静默选一条执行器 |

开启 flotilla 车道还需要：

```bash
FLOTILLA_ENABLED=1
FLOTILLA_DB=/path/to/flotilla.db      # 或由调用方注入 db handle
FLOTILLA_TENANT_ID=<tenant>           # 可选；缺省从 source 的 carrier 推导
FLOTILLA_CELL_ID=0123456789abcdef     # 可选；缺省从 source 的 cell:<hex> 取 hex
FLOTILLA_HOST=<host-name>             # 可选；写进记录，只作元数据
```

回滚：把 `FLOTILLA_ENABLED` 改回 `0`（或删掉）重启即可，`acp.js` 在 9.3 之前一直保留。切默认值（9.3）必须等 10.2 真机 ego 场景全绿，之后才删回滚代码。

## 7. 验证矩阵：本机能跑 vs 必须真机

本机可复跑（Node ≥ 22.13，无需 acpx / PG / 网络）：

```bash
node --test agent-runner/test/flotilla-manifest.test.mjs
node --test agent-runner/test/flotilla-store.test.mjs
node --test agent-runner/test/flotilla-store-pg.test.mjs      # fake pg client：四态 + 栅栏
node --test agent-runner/test/flotilla-lease.test.mjs
node --test agent-runner/test/flotilla-lease-events.test.mjs  # fake bus：四态 + 接管后旧主拒绝
node --test agent-runner/test/flotilla-adapter.test.mjs
node --test agent-runner/test/flotilla-turn.test.mjs
node --test agent-runner/test/flotilla-acp-lane.test.mjs
node --test agent-runner/test/flotilla-upgrade-check.test.mjs # fake runner：pin 或 contracts 任一红即非零
node --test agent-runner/test/flotilla-cli.test.mjs          # 会话导出/导入 + 事件日志尾巴
node --test lib/wave-ledger-flotilla.test.js                 # task_claims 加列幂等 + linkClaimSession（需 better-sqlite3）
```

> 本机没有 `node_modules` 时，`lib/wave-ledger-flotilla.test.js` 可以用 node:sqlite 假面在**真 SQLite 文件**上跑（驱动换了、被测代码没换）：
> `NODE_OPTIONS="--import <shim-hooks.mjs>" node --test lib/wave-ledger-flotilla.test.js`。
> CI 上是真 `better-sqlite3`，命令不变。

必须真机 / 外部环境（未通过前对应 tasks 不勾）：

| 项 | 命令 / 条件 |
|---|---|
| acpx 安装与 lockfile | 有网机器 `pnpm add -w acpx@0.23.0` 并提交 lockfile（本仓已声明依赖，未 install） |
| acpx conformance（4.3） | `pnpm --filter acpx run conformance:run`，记录版本与产物 |
| contracts 全套（4.4） | `node scripts/dsh-contracts.mjs`，需要 `node_modules`（本机无） |
| 真机枪（5.2） | 第 5 节命令，四步全绿 |
| PG 实库（2.3 环境半） | `FLOTILLA_PG_URL=postgres://… node --test agent-runner/test/flotilla-store.test.mjs` |
| 端到端波次（6.4 / 9.2 / 9.3 / 10.2） | 真 `tide dispatch` + 双车道并行 + 杀 worker resume |

## 8. 数据与运维要点

- **表**：`flotilla_sessions`，主键 `(tenant_id, cell_id, task_address)`；结构化列（`lease_version`、`status`、`heartbeat_ts`、`acp_session_id`、`event_log_ptr`）+ `record_json` 全量记录。读回时结构化列优先。
- **索引**：tenant/cell、lease_id、status+heartbeat_ts。
- **迁移**：SQLite 打开时用 `CREATE TABLE IF NOT EXISTS` + 对旧库补 `close_reason` 列；PG 的 `ensureSchema()` 用同一 DDL（`JSONB`、`BIGINT`）。
- **导入导出**：`exportSession` → `{kind:"flotilla-session-export", version:1, key, record}`；`importSession` 把记录标记 `resumed` 后写入目标 key，仍受目标槽位的租约栅栏约束——导入不能把过期 owner 洗成活会话。
- **清理**：会话记录是任务历史，不随进程退出删除；`deleteSession` 只在显式导出/测试清理时用。`reapStale()` 把心跳超时的 `active` 记录改成 `interrupted`，不删。

## 9. 跨环境迁移（任务 13）

会话记录按 `(tenant, cell, task_address)` 寻址，所以「这条对话换台机器继续」是**显式的导出/导入**，不是拷数据库文件：归档带走 key、`acp_session_id`、回放偏好（mode/model/config）、事件日志指针，导入仍受目标槽位租约版本栅栏约束。

```bash
# 导出（源环境）：dev / 本机 cell
node agent-runner/flotilla/index.mjs session export 'tenant-a/0123456789abcdef/platform|cell:0123456789abcdef|wave:alpha|task#1' \
  --output /tmp/handoff/session.json --db /var/lib/paas/fleets.db

# 导入（目标环境）：staging 的库、目标 key（tenant/cell 可不同，address 通常同一条任务）
node agent-runner/flotilla/index.mjs session import /tmp/handoff/session.json \
  --target-key 'staging/cell-staging-01/platform|cell:0123456789abcdef|wave:alpha|task#1' \
  --db /var/lib/paas/fleets.db
# → {"ok":true,"status":"resumed","acpSessionId":"…","resume":{"resume":true,…}}
```

- `<sessionKey>` 接受三种写法：JSON `{"tenantId","cellId","taskAddress"}`、可读的 `tenant/cell/driver|source|run|turn`、以及内部 NUL 分隔形式（`parseKeyArg`）。
- `--db` 缺省读 `FLOTILLA_DB`；两者都没有时是配置错误（exit 2），**不猜路径**。
- 导入被栅栏拒绝（目标槽位 lease version 更小/相等）时 exit 1 且输出 `{"ok":false,"code":"stale_owner"}`——导入不能把过期 owner 洗成活会话。
- 会话事件日志尾巴（review/verify 工具面用）：`session events <flotillaSessionId> --limit 20 [--root <dir>]`，输出就是 NDJSON 片段（`| jq` 可直接消费）；日志不存在时 exit 1 + `event_log_missing`，不把「没有日志」读成「没有事件」。

**本机已验的圆周**（同一台机器、两个独立库，等价于 dev→staging 的搬运）：

```bash
node --test agent-runner/test/flotilla-cli.test.mjs
# 11 项：导出→另一库导入→resume plan 指回同一 acp session；导入到更高 lease 版本槽位被拒；
#        事件日志尾读/坏行上报/分块边界丢半行/缺日志 exit 1
```

**仍待环境**：真 staging 单元的导入 + resume（`docs` 本节命令原样跑，指向 staging 的 `--db`）——本机没有 staging 集群，13.2 保持未勾。
